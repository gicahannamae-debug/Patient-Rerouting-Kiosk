"use client";

import { useEffect, useState, type ChangeEvent } from "react";
import {
  createPrinterTestTicket,
  DEFAULT_PRINTER_SETTINGS,
  launchRawBtTicket,
  loadPrinterSettings,
  prepareRawBtTicket,
  rawBtPrintResult,
  RAWBT_COOLDOWN_MS,
  savePrinterSettings,
  sendTicketToPrinter,
  type PrinterMode,
  type PrinterSettings,
} from "@/lib/printTicket";

const BAUD_RATES = [9600, 19200, 38400, 57600, 115200];

export default function PrinterSettingsControl() {
  const [open, setOpen] = useState(false);
  const [settings, setSettings] = useState<PrinterSettings>(DEFAULT_PRINTER_SETTINGS);
  const [baudRateInput, setBaudRateInput] = useState(String(DEFAULT_PRINTER_SETTINGS.baudRate));
  const [testStatus, setTestStatus] = useState<"idle" | "sending" | "done" | "error">("idle");
  const [testMessage, setTestMessage] = useState("");
  const [testPreparationAttempt, setTestPreparationAttempt] = useState(0);
  const [preparedTest, setPreparedTest] = useState<{
    mode: PrinterMode;
    attempt: number;
    imageDataUrl: string;
    intentUrl: string;
  } | null>(null);
  const [testPreparationError, setTestPreparationError] = useState<{
    mode: PrinterMode;
    attempt: number;
    message: string;
  } | null>(null);

  useEffect(() => {
    if (!open || settings.mode !== "rawbt") return;
    let active = true;
    const mode = settings.mode;
    const attempt = testPreparationAttempt;

    void Promise.resolve()
      .then(() => {
        if (!active) return null;
        const imageDataUrl = createPrinterTestTicket();
        return prepareRawBtTicket(imageDataUrl).then((intentUrl) => ({ imageDataUrl, intentUrl }));
      })
      .then((prepared) => {
        if (active && prepared) {
          setPreparedTest({ mode, attempt, ...prepared });
        }
      })
      .catch((error: unknown) => {
        console.error("Could not prepare the RawBT test ticket.", error);
        if (active) {
          setTestPreparationError({
            mode,
            attempt,
            message: error instanceof Error ? error.message : "Could not prepare the RawBT test ticket.",
          });
        }
      });

    return () => {
      active = false;
    };
  }, [open, settings.mode, testPreparationAttempt]);

  const readyRawBtTest = preparedTest?.mode === settings.mode &&
    preparedTest.attempt === testPreparationAttempt
    ? preparedTest
    : null;
  const currentPreparationError = testPreparationError?.mode === settings.mode &&
    testPreparationError.attempt === testPreparationAttempt
    ? testPreparationError.message
    : "";

  function showSettings() {
    try {
      const saved = loadPrinterSettings();
      setSettings(saved);
      setBaudRateInput(String(saved.baudRate));
      setTestStatus("idle");
      setTestMessage("");
      setTestPreparationAttempt((attempt) => attempt + 1);
      setOpen(true);
    } catch (error) {
      setTestStatus("error");
      setTestMessage(error instanceof Error ? error.message : "Could not load printer settings.");
      setOpen(true);
    }
  }

  function updateMode(mode: PrinterMode) {
    const next = { ...settings, mode };
    try {
      savePrinterSettings(next);
      setSettings(next);
      setTestStatus("idle");
      setTestMessage("");
      setTestPreparationAttempt((attempt) => attempt + 1);
    } catch (error) {
      setTestStatus("error");
      setTestMessage(error instanceof Error ? error.message : "Could not save printer settings.");
    }
  }

  function updateBaudRate(event: ChangeEvent<HTMLInputElement>) {
    const value = event.currentTarget.value;
    setBaudRateInput(value);
    const baudRate = Number(value);
    if (!Number.isInteger(baudRate) || baudRate < 300 || baudRate > 115200) {
      setTestStatus("error");
      setTestMessage("Enter a whole-number baud rate from 300 to 115200.");
      return;
    }

    const next = { ...settings, baudRate };
    try {
      savePrinterSettings(next);
      setSettings(next);
      setTestStatus("idle");
      setTestMessage("");
    } catch (error) {
      setTestStatus("error");
      setTestMessage(error instanceof Error ? error.message : "Could not save printer settings.");
    }
  }

  async function handleTestPrint() {
    const baudRate = Number(baudRateInput);
    if (!Number.isInteger(baudRate) || baudRate < 300 || baudRate > 115200) {
      setTestStatus("error");
      setTestMessage("Enter a whole-number baud rate from 300 to 115200.");
      return;
    }

    const selectedSettings = { ...settings, baudRate };
    setTestStatus("sending");
    setTestMessage("");
    try {
      savePrinterSettings(selectedSettings);
      setSettings(selectedSettings);
      if (selectedSettings.mode === "rawbt") {
        if (!readyRawBtTest) {
          throw new Error(currentPreparationError || "RawBT test ticket is still preparing.");
        }
        launchRawBtTicket(readyRawBtTest.intentUrl);
        setTestMessage(rawBtPrintResult().message);
        await new Promise<void>((resolve) => window.setTimeout(resolve, RAWBT_COOLDOWN_MS));
        setTestStatus("done");
        return;
      }

      const result = await sendTicketToPrinter(createPrinterTestTicket(), selectedSettings);
      setTestStatus("done");
      setTestMessage(result.message);
    } catch (error) {
      setTestStatus("error");
      setTestMessage(error instanceof Error ? error.message : "Printer test failed. Check the connection and try again.");
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={showSettings}
        className="rounded-xl border border-slate-600 bg-slate-800 px-3 py-2 text-sm font-semibold text-white transition hover:bg-slate-700"
      >
        Printer settings
      </button>

      {open && (
        <div
          className="fixed inset-0 z-[120] flex items-center justify-center bg-slate-950/75 p-4"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setOpen(false);
          }}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="printer-settings-title"
            className="w-full max-w-xl rounded-2xl border border-slate-600 bg-slate-900 p-6 text-slate-100 shadow-2xl"
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 id="printer-settings-title" className="text-xl font-bold text-white">Printer settings</h2>
                <p className="mt-1 text-sm text-slate-300">Saved in this browser on this device.</p>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Close printer settings"
                className="rounded-lg px-3 py-1 text-xl text-slate-300 hover:bg-slate-800 hover:text-white"
              >
                Close
              </button>
            </div>

            <label htmlFor="bica-printer-mode" className="mt-5 block text-sm font-semibold text-slate-200">
              Print mode
            </label>
            <select
              id="bica-printer-mode"
              value={settings.mode}
              onChange={(event) => updateMode(event.currentTarget.value as PrinterMode)}
              className="mt-2 w-full rounded-lg border border-slate-600 bg-slate-800 px-3 py-3 text-white"
            >
              <option value="browser">Laptop testing - USB printer and browser dialog</option>
              <option value="web-serial">Tablet - USB-to-TTL with Web Serial</option>
              <option value="rawbt">Tablet fallback - USB printer through RawBT</option>
              <option value="local-windows">Local Windows - existing printer API</option>
            </select>

            {settings.mode === "web-serial" && (
              <div className="mt-4">
                <label htmlFor="bica-printer-baud" className="block text-sm font-semibold text-slate-200">
                  Serial baud rate
                </label>
                <input
                  id="bica-printer-baud"
                  type="number"
                  min={300}
                  max={115200}
                  step={1}
                  list="bica-printer-baud-options"
                  value={baudRateInput}
                  onChange={updateBaudRate}
                  className="mt-2 w-full rounded-lg border border-slate-600 bg-slate-800 px-3 py-3 text-white"
                />
                <datalist id="bica-printer-baud-options">
                  {BAUD_RATES.map((rate) => <option key={rate} value={rate} />)}
                </datalist>
                <p className="mt-2 text-sm text-slate-400">
                  Default: 9600. Choose the printer&apos;s configured baud rate. The first print/test button tap requests the serial port.
                </p>
              </div>
            )}

            {settings.mode === "browser" && (
              <p className="mt-4 text-sm text-slate-300">
                Opens the device print dialog with a 58 mm ticket-only page. The printer driver must be configured for 58 mm paper.
              </p>
            )}
            {settings.mode === "rawbt" && (
              <p className="mt-4 text-sm text-slate-300">
                Prepares the ESC/POS ticket before the button is tapped, then opens RawBT directly. RawBT must be installed; paper output is not confirmed.
              </p>
            )}
            {settings.mode === "local-windows" && (
              <p className="mt-4 text-sm text-slate-300">
                This mode requires the Next.js server to run on the Windows computer connected to the printer; it does not work through Vercel.
              </p>
            )}

            {testStatus === "done" && settings.mode === "rawbt" ? (
              <button
                type="button"
                onClick={() => void handleTestPrint()}
                className="mt-3 w-full rounded-lg px-4 py-2 text-sm font-semibold text-emerald-200 underline hover:text-white disabled:cursor-wait disabled:opacity-60"
              >
                Print again
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handleTestPrint()}
                disabled={testStatus === "sending" || (settings.mode === "rawbt" && !readyRawBtTest)}
                className="mt-5 w-full rounded-xl bg-cyan-700 px-4 py-3 font-bold text-white hover:bg-cyan-600 disabled:cursor-wait disabled:opacity-60"
              >
                {testStatus === "sending"
                  ? "Sending test ticket..."
                  : settings.mode === "rawbt" && !readyRawBtTest
                    ? "Preparing test ticket..."
                    : testStatus === "error"
                      ? "Retry test print"
                      : "Test print"}
              </button>
            )}

            {settings.mode === "rawbt" && !readyRawBtTest && currentPreparationError && (
              <div className="mt-3 text-center text-sm text-red-200">
                <p role="alert">{currentPreparationError}</p>
                <button
                  type="button"
                  onClick={() => setTestPreparationAttempt((attempt) => attempt + 1)}
                  className="mt-2 text-emerald-200 underline hover:text-white"
                >
                  Prepare test ticket again
                </button>
              </div>
            )}
            {testMessage && (
              <p
                role={testStatus === "error" ? "alert" : "status"}
                className={`mt-4 rounded-lg px-3 py-3 text-sm ${
                  testStatus === "error" ? "bg-red-950 text-red-200" : "bg-slate-800 text-cyan-100"
                }`}
              >
                {testMessage}
              </p>
            )}
          </section>
        </div>
      )}
    </>
  );
}
