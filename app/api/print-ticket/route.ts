import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PRINTER_NAME = "KPOS_58 Printer";
const RECEIPT_WIDTH = 384;
const MAX_IMAGE_HEIGHT = 8192;
const MAX_REQUEST_BYTES = 5 * 1024 * 1024;
const BAND_ROWS = 24;
const BAND_DELAY_MS = 30;
const BLACK_THRESHOLD = 128;
const MAX_SPOOLER_OUTPUT = 8192;
const SPOOLER_TIMEOUT_MS = 45_000;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

class PrintRequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

async function readJsonBody(request: Request): Promise<unknown> {
  const declaredLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_REQUEST_BYTES) {
    throw new PrintRequestError("Ticket image request is too large.", 413);
  }

  const reader = request.body?.getReader();
  if (!reader) throw new PrintRequestError("A ticket image is required.", 400);

  const chunks: Buffer[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_REQUEST_BYTES) {
        await reader.cancel();
        throw new PrintRequestError("Ticket image request is too large.", 413);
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

function decodePngDataUrl(value: unknown): Buffer {
  if (typeof value !== "string") {
    throw new PrintRequestError("Ticket image must be a PNG data URL.", 400);
  }

  const match = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match) throw new PrintRequestError("Ticket image must be a PNG data URL.", 400);

  const png = Buffer.from(match[1], "base64");
  if (png.length > MAX_REQUEST_BYTES || !png.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
    throw new PrintRequestError("Ticket image is not a valid PNG.", 400);
  }
  return png;
}

async function thresholdPng(png: Buffer): Promise<{ pixels: Buffer; height: number }> {
  let metadata: sharp.Metadata;
  try {
    metadata = await sharp(png, {
      limitInputPixels: RECEIPT_WIDTH * MAX_IMAGE_HEIGHT,
    }).metadata();
  } catch {
    throw new PrintRequestError("Ticket PNG could not be decoded.", 400);
  }

  if (
    metadata.format !== "png" ||
    metadata.width !== RECEIPT_WIDTH ||
    !metadata.height ||
    metadata.height > MAX_IMAGE_HEIGHT
  ) {
    throw new PrintRequestError(
      `Ticket image must be ${RECEIPT_WIDTH}px wide and no taller than ${MAX_IMAGE_HEIGHT}px.`,
      400,
    );
  }

  try {
    const { data, info } = await sharp(png, {
      limitInputPixels: RECEIPT_WIDTH * MAX_IMAGE_HEIGHT,
    })
      .flatten({ background: "#ffffff" })
      .greyscale()
      .raw()
      .toBuffer({ resolveWithObject: true });

    if (info.width !== RECEIPT_WIDTH || info.height !== metadata.height || info.channels !== 1) {
      throw new PrintRequestError("Ticket image has an unsupported pixel format.", 400);
    }

    return { pixels: data, height: info.height };
  } catch (error) {
    if (error instanceof PrintRequestError) throw error;
    throw new PrintRequestError("Ticket PNG could not be converted to monochrome.", 400);
  }
}

function makeEscPosBands(pixels: Buffer, height: number): Buffer[] {
  const bytesPerRow = RECEIPT_WIDTH / 8;
  const bands: Buffer[] = [Buffer.from([0x1b, 0x40])];

  for (let startY = 0; startY < height; startY += BAND_ROWS) {
    const rows = Math.min(BAND_ROWS, height - startY);
    const raster = Buffer.alloc(8 + bytesPerRow * rows);
    raster.set([
      0x1d, 0x76, 0x30, 0x00,
      bytesPerRow & 0xff, (bytesPerRow >> 8) & 0xff,
      rows & 0xff, (rows >> 8) & 0xff,
    ]);

    for (let row = 0; row < rows; row++) {
      const sourceRow = startY + row;
      for (let column = 0; column < RECEIPT_WIDTH; column++) {
        if (pixels[sourceRow * RECEIPT_WIDTH + column] < BLACK_THRESHOLD) {
          const outputIndex = 8 + row * bytesPerRow + Math.floor(column / 8);
          raster[outputIndex] |= 0x80 >> (column % 8);
        }
      }
    }
    bands.push(raster);
  }

  bands.push(Buffer.from([0x1b, 0x64, 0x03, 0x1d, 0x56, 0x01]));
  return bands;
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
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (error) reject(error);
      else resolve();
    };

    const timeout = setTimeout(() => {
      child.kill();
      finish(new Error("The Windows printer did not finish accepting the ticket within 45 seconds."));
    }, SPOOLER_TIMEOUT_MS);

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout = (stdout + chunk).slice(-MAX_SPOOLER_OUTPUT);
    });
    child.stderr.on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-MAX_SPOOLER_OUTPUT);
    });
    child.once("error", (error) => {
      finish(new Error(`Could not start the Windows printer helper: ${error.message}`));
    });
    child.once("close", (code, signal) => {
      if (code === 0) {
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
    if (typeof body !== "object" || body === null || !("imageDataUrl" in body)) {
      throw new PrintRequestError("Request must include imageDataUrl.", 400);
    }

    const png = decodePngDataUrl(body.imageDataUrl);
    const { pixels, height } = await thresholdPng(png);
    await sendRawBands(makeEscPosBands(pixels, height));
    return Response.json({ ok: true, printer: PRINTER_NAME });
  } catch (error) {
    const status = error instanceof PrintRequestError ? error.status : 500;
    const message = error instanceof Error ? error.message : "Unknown thermal printer error.";
    if (status >= 500) console.error("Thermal ticket print failed:", message);
    return Response.json({ error: message }, { status });
  }
}
