import { encodeReceiptPngToEscPos } from "@/lib/print/escpos";

export type PrinterMode = "browser" | "web-serial" | "rawbt" | "local-windows";

export interface PrinterSettings {
  mode: PrinterMode;
  baudRate: number;
}

export interface PrintResult {
  message: string;
  messageCeb: string;
  handoffUrl?: string;
}

export const DEFAULT_PRINTER_SETTINGS: PrinterSettings = {
  mode: "browser",
  baudRate: 9600,
};

const MODE_STORAGE_KEY = "bica-printer-mode-v1";
const BAUD_STORAGE_KEY = "bica-printer-baud-v1";
const MIN_BAUD_RATE = 300;
const MAX_BAUD_RATE = 115200;
export const RAWBT_COOLDOWN_MS = 3000;

interface SerialPortLike {
  writable: WritableStream<Uint8Array> | null;
  open(options: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
}

interface SerialApiLike {
  getPorts(): Promise<SerialPortLike[]>;
  requestPort(): Promise<SerialPortLike>;
}

type NavigatorWithSerial = Navigator & { serial?: SerialApiLike };

let permittedSerialPort: SerialPortLike | null = null;
let openedSerialPort: SerialPortLike | null = null;
let openedSerialBaudRate: number | null = null;

if (typeof navigator !== "undefined") {
  const serial = (navigator as NavigatorWithSerial).serial;
  if (serial) {
    void serial.getPorts().then((ports) => {
      if (!permittedSerialPort) permittedSerialPort = ports[0] ?? null;
    }).catch((error: unknown) => {
      console.error("Could not restore a previously permitted serial printer.", error);
    });
  }
}

function isPrinterMode(value: string | null): value is PrinterMode {
  return value === "browser" ||
    value === "web-serial" ||
    value === "rawbt" ||
    value === "local-windows";
}

function isValidBaudRate(value: number): boolean {
  return Number.isInteger(value) && value >= MIN_BAUD_RATE && value <= MAX_BAUD_RATE;
}

export function loadPrinterSettings(): PrinterSettings {
  if (typeof window === "undefined") return { ...DEFAULT_PRINTER_SETTINGS };

  const storedMode = window.localStorage.getItem(MODE_STORAGE_KEY);
  const storedBaudRate = Number(window.localStorage.getItem(BAUD_STORAGE_KEY));

  return {
    mode: isPrinterMode(storedMode) ? storedMode : DEFAULT_PRINTER_SETTINGS.mode,
    baudRate: isValidBaudRate(storedBaudRate) ? storedBaudRate : DEFAULT_PRINTER_SETTINGS.baudRate,
  };
}

export function savePrinterSettings(settings: PrinterSettings): void {
  if (!isPrinterMode(settings.mode)) {
    throw new Error("Choose a supported printer mode.");
  }
  if (!isValidBaudRate(settings.baudRate)) {
    throw new Error(`Baud rate must be a whole number from ${MIN_BAUD_RATE} to ${MAX_BAUD_RATE}.`);
  }
  if (typeof window === "undefined") {
    throw new Error("Printer settings can only be saved in a browser.");
  }

  window.localStorage.setItem(MODE_STORAGE_KEY, settings.mode);
  window.localStorage.setItem(BAUD_STORAGE_KEY, String(settings.baudRate));
}

function getSerialApi(): SerialApiLike {
  if (typeof navigator === "undefined") {
    throw new Error("Web Serial is only available in a browser. Use RawBT as the tablet fallback.");
  }

  const serial = (navigator as NavigatorWithSerial).serial;
  if (!serial) {
    throw new Error("Web Serial is not supported in this browser. Select Tablet fallback (RawBT) in Printer settings.");
  }
  return serial;
}

function requestSerialPortFromUserGesture(): Promise<SerialPortLike> {
  if (permittedSerialPort) return Promise.resolve(permittedSerialPort);

  const serial = getSerialApi();
  return serial.requestPort().then((port) => {
    permittedSerialPort = port;
    return port;
  });
}

async function writeSerial(bytes: Uint8Array, baudRate: number, port: SerialPortLike): Promise<void> {
  if (openedSerialPort && (openedSerialPort !== port || openedSerialBaudRate !== baudRate)) {
    await openedSerialPort.close();
    openedSerialPort = null;
    openedSerialBaudRate = null;
  }

  if (!openedSerialPort) {
    await port.open({ baudRate });
    openedSerialPort = port;
    openedSerialBaudRate = baudRate;
  }

  const writable = port.writable;
  if (!writable) {
    throw new Error("The serial printer connection is not writable. Check the adapter and try again.");
  }

  const writer = writable.getWriter();
  try {
    await writer.write(bytes);
  } finally {
    writer.releaseLock();
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

export async function prepareRawBtTicket(imageDataUrl: string): Promise<string> {
  const bytes = await encodeReceiptPngToEscPos(imageDataUrl);
  return `intent:base64,${bytesToBase64(bytes)}#Intent;scheme=rawbt;package=ru.a402d.rawbtprinter;end;`;
}

export function launchRawBtTicket(intentUrl: string): void {
  if (typeof window === "undefined") {
    throw new Error("RawBT can only be opened in a browser.");
  }
  window.location.href = intentUrl;
}

export function rawBtPrintResult(): PrintResult {
  return {
    message: "RawBT launch requested with ticket data. Paper output is not confirmed.",
    messageCeb: "Gipadala ang hangyo sa RawBT uban sa datos sa tiket. Wala makumpirma kung nigawas ang papel.",
  };
}

async function printPngInDialog(imageDataUrl: string): Promise<void> {
  if (typeof document === "undefined") {
    throw new Error("Browser printing is only available in a browser.");
  }

  const frame = document.createElement("iframe");
  frame.title = "Ticket print preview";
  frame.style.position = "fixed";
  frame.style.right = "0";
  frame.style.bottom = "0";
  frame.style.width = "58mm";
  frame.style.height = "1px";
  frame.style.border = "0";
  frame.srcdoc = `<!doctype html>
    <html>
      <head>
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <style>
          @page { size: 58mm auto; margin: 0; }
          html, body { width: 58mm; margin: 0; padding: 0; }
          img { display: block; width: 48mm; height: auto; margin: 0 auto; }
        </style>
      </head>
      <body><img id="ticket" alt="Ticket"></body>
    </html>`;

  const loaded = new Promise<void>((resolve, reject) => {
    frame.addEventListener("load", () => resolve(), { once: true });
    frame.addEventListener("error", () => reject(new Error("Could not prepare the ticket print dialog.")), { once: true });
  });
  document.body.appendChild(frame);

  try {
    await loaded;
    const printWindow = frame.contentWindow;
    const image = frame.contentDocument?.getElementById("ticket") as HTMLImageElement | null;
    if (!printWindow || !image) {
      throw new Error("Could not prepare the ticket print dialog.");
    }

    image.src = imageDataUrl;
    await image.decode();

    let cleaned = false;
    const cleanupTimer = window.setTimeout(() => {
      if (cleaned) return;
      cleaned = true;
      frame.remove();
    }, 5 * 60 * 1000);
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      window.clearTimeout(cleanupTimer);
      frame.remove();
    };
    printWindow.addEventListener("afterprint", cleanup, { once: true });
    printWindow.focus();
    printWindow.print();
  } catch (error) {
    frame.remove();
    throw error instanceof Error ? error : new Error("Could not open the ticket print dialog.");
  }
}

export function createPrinterTestTicket(): string {
  if (typeof document === "undefined") {
    throw new Error("A printer test ticket can only be created in a browser.");
  }

  const canvas = document.createElement("canvas");
  canvas.width = 384;
  canvas.height = 240;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Could not create the printer test ticket.");

  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = "#000";
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.font = "bold 28px Arial";
  context.fillText("BICA PRINTER TEST", canvas.width / 2, 65);
  context.font = "20px Arial";
  context.fillText("58 mm thermal ticket", canvas.width / 2, 115);
  context.fillText(new Date().toLocaleString(), canvas.width / 2, 160);
  context.fillRect(32, 195, canvas.width - 64, 3);
  return canvas.toDataURL("image/png");
}

export async function sendTicketToPrinter(
  imageDataUrl: string,
  settings: PrinterSettings = loadPrinterSettings(),
): Promise<PrintResult> {
  switch (settings.mode) {
    case "browser":
      await printPngInDialog(imageDataUrl);
      return {
        message: "Print dialog opened. Paper output is not confirmed; complete the print in the dialog.",
        messageCeb: "Naabli ang print dialog. Wala makumpirma kung nigawas ang papel; kompletoha ang pag-print sa dialog.",
      };

    case "web-serial": {
      if (!isValidBaudRate(settings.baudRate)) {
        throw new Error(`Baud rate must be a whole number from ${MIN_BAUD_RATE} to ${MAX_BAUD_RATE}.`);
      }

      const portPromise = requestSerialPortFromUserGesture();
      const bytesPromise = encodeReceiptPngToEscPos(imageDataUrl);
      const [port, bytes] = await Promise.all([portPromise, bytesPromise]);
      await writeSerial(bytes, settings.baudRate, port);
      return {
        message: "Ticket data sent over USB serial. Paper output is not confirmed.",
        messageCeb: "Naipadala ang datos sa tiket pinaagi sa USB serial. Wala makumpirma kung nigawas ang papel.",
      };
    }

    case "rawbt": {
      const handoffUrl = await prepareRawBtTicket(imageDataUrl);
      return {
        message: "Ticket data is prepared for RawBT. Paper output is not confirmed.",
        messageCeb: "Andam na ang datos sa tiket para sa RawBT. Wala makumpirma kung nigawas ang papel.",
        handoffUrl,
      };
    }

    case "local-windows": {
      const bytes = await encodeReceiptPngToEscPos(imageDataUrl);
      const response = await fetch("/api/print-ticket", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ escposDataBase64: bytesToBase64(bytes) }),
      });
      const result: unknown = await response.json();

      if (!response.ok) {
        const message =
          typeof result === "object" &&
          result !== null &&
          "error" in result &&
          typeof result.error === "string"
            ? result.error
            : "The thermal printer rejected the ticket.";
        throw new Error(message);
      }
      return {
        message: "Ticket data accepted by the local Windows spooler. Paper output is not confirmed.",
        messageCeb: "Gidawat sa local Windows spooler ang datos sa tiket. Wala makumpirma kung nigawas ang papel.",
      };
    }
  }
}
