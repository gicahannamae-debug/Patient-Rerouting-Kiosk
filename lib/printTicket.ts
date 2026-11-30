export async function sendTicketToPrinter(imageDataUrl: string): Promise<void> {
  const response = await fetch("/api/print-ticket", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ imageDataUrl }),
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
}
