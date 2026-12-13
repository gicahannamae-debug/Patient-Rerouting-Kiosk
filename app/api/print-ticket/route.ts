import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PRINTER_NAME = "KPOS_58 Printer";
const MAX_REQUEST_BYTES = 5 * 1024 * 1024;
const MAX_SPOOLER_BAND_BYTES = 65536;
const BAND_DELAY_MS = 30;
const MAX_SPOOLER_OUTPUT = 8192;
const SPOOLER_TIMEOUT_MS = 45_000;
const SPOOLER_ACCEPTED_MARKER = "RAW_PRINT_DATA_ACCEPTED";

class PrintRequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

async function readJsonBody(request: Request): Promise<unknown> {
  const declaredLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_REQUEST_BYTES) {
    throw new PrintRequestError("Ticket print request is too large.", 413);
  }

  const reader = request.body?.getReader();
  if (!reader) throw new PrintRequestError("Ticket print data is required.", 400);

  const chunks: Buffer[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_REQUEST_BYTES) {
        await reader.cancel();
        throw new PrintRequestError("Ticket print request is too large.", 413);
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }

  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new PrintRequestError("Request body must be valid JSON.", 400);
    }
    throw error;
  }
}

function isLoopbackHost(host: string): boolean {
  try {
    const hostname = new URL(`http://${host}`).hostname.toLowerCase();
    return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
  } catch {
    return false;
  }
}

function validateSameOrigin(request: Request): void {
  const origin = request.headers.get("origin");
  const host = request.headers.get("host");
  if (!origin || !host || !isLoopbackHost(host)) {
    throw new PrintRequestError("Printing is available only from the local kiosk.", 403);
  }

  try {
    const originUrl = new URL(origin);
    if (
      !["http:", "https:"].includes(originUrl.protocol) ||
      originUrl.host.toLowerCase() !== host.toLowerCase() ||
      !isLoopbackHost(originUrl.host)
    ) {
      throw new PrintRequestError("Cross-origin print requests are not allowed.", 403);
    }
  } catch (error) {
    if (error instanceof PrintRequestError) throw error;
    throw new PrintRequestError("Invalid request origin.", 403);
  }
}

function decodeEscPosData(value: unknown): Buffer {
  if (typeof value !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    throw new PrintRequestError("Request must include valid base64 ESC/POS ticket data.", 400);
  }

  const data = Buffer.from(value, "base64");
  if (
    data.length < 8 ||
    data.length > MAX_REQUEST_BYTES ||
    data.toString("base64") !== value ||
    !data.subarray(0, 2).equals(Buffer.from([0x1b, 0x40])) ||
    !data.subarray(-6).equals(Buffer.from([0x1b, 0x64, 0x03, 0x1d, 0x56, 0x01]))
  ) {
    throw new PrintRequestError("Ticket data is invalid or exceeds the allowed size.", 400);
  }
  return data;
}

function splitForSpooler(data: Buffer): Buffer[] {
  const chunks: Buffer[] = [];
  for (let offset = 0; offset < data.length; offset += MAX_SPOOLER_BAND_BYTES) {
    chunks.push(data.subarray(offset, offset + MAX_SPOOLER_BAND_BYTES));
  }
  return chunks;
}

function sendRawBands(bands: Buffer[]): Promise<void> {
  if (process.platform !== "win32") {
    return Promise.reject(new Error("The local ESC/POS spooler requires Windows."));
  }

  const spoolerScript = join(process.cwd(), "scripts", "spool-raw-escpos.ps1");
  if (!existsSync(spoolerScript)) {
    return Promise.reject(new Error("The Windows RAW printer helper script is missing."));
  }

  const powershell = join(
    process.env.SystemRoot ?? "C:\\Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );

  return new Promise((resolve, reject) => {
    const child = spawn(
      powershell,
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        spoolerScript,
        "-PrinterName",
        PRINTER_NAME,
        "-BandDelayMs",
        String(BAND_DELAY_MS),
      ],
      { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] },
    );

    let stdout = "";
    let stderr = "";
    let settled = false;
    let dataAccepted = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (error) reject(error);
      else resolve();
    };

    const timeout = setTimeout(() => {
      child.kill();
      if (!dataAccepted) {
        finish(new Error("The Windows printer did not finish accepting the ticket within 45 seconds."));
      }
    }, SPOOLER_TIMEOUT_MS);

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout = (stdout + chunk).slice(-MAX_SPOOLER_OUTPUT);
      if (!dataAccepted && stdout.includes(SPOOLER_ACCEPTED_MARKER)) {
        dataAccepted = true;
        if (!settled) {
          settled = true;
          resolve();
        }
      }
    });
    child.stderr.on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-MAX_SPOOLER_OUTPUT);
    });
    child.once("error", (error) => {
      finish(new Error(`Could not start the Windows printer helper: ${error.message}`));
    });
    child.once("close", (code, signal) => {
      clearTimeout(timeout);
      if (code === 0 || dataAccepted) {
        finish();
      } else {
        finish(new Error(
          stderr.trim() ||
          stdout.trim() ||
          `Windows printer helper exited with code ${code ?? "unknown"}${signal ? ` (${signal})` : ""}.`,
        ));
      }
    });
    child.stdin.once("error", (error) => {
      finish(new Error(`Could not send ticket data to the Windows printer helper: ${error.message}`));
    });
    child.stdin.end(`${bands.map((band) => band.toString("base64")).join("\n")}\n`, "ascii");
  });
}

export async function POST(request: Request): Promise<Response> {
  try {
    if (process.platform !== "win32") {
      throw new PrintRequestError("Direct thermal printing is available only on the local Windows kiosk.", 501);
    }
    validateSameOrigin(request);
    if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
      throw new PrintRequestError("Content-Type must be application/json.", 415);
    }

    const body = await readJsonBody(request);
    if (typeof body !== "object" || body === null || !("escposDataBase64" in body)) {
      throw new PrintRequestError("Request must include escposDataBase64.", 400);
    }

    const data = decodeEscPosData(body.escposDataBase64);
    await sendRawBands(splitForSpooler(data));
    return Response.json({ ok: true, printer: PRINTER_NAME });
  } catch (error) {
    const status = error instanceof PrintRequestError ? error.status : 500;
    const message = error instanceof Error ? error.message : "Unknown thermal printer error.";
    if (status >= 500) console.error("Thermal ticket print failed:", message);
    return Response.json({ error: message }, { status });
  }
}
