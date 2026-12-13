const RECEIPT_WIDTH = 384;
const MAX_IMAGE_HEIGHT = 8192;
const BAND_ROWS = 24;
const BLACK_THRESHOLD = 128;
const BYTES_PER_ROW = RECEIPT_WIDTH / 8;

function loadPng(dataUrl: string): Promise<HTMLImageElement> {
  if (!/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(dataUrl)) {
    return Promise.reject(new Error("Receipt image must be a PNG data URL."));
  }

  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("Receipt PNG could not be decoded."));
    image.src = dataUrl;
  });
}

export async function encodeReceiptPngToEscPos(dataUrl: string): Promise<Uint8Array> {
  const image = await loadPng(dataUrl);
  const height = image.naturalHeight;

  if (
    image.naturalWidth !== RECEIPT_WIDTH ||
    height < 1 ||
    height > MAX_IMAGE_HEIGHT
  ) {
    throw new Error(
      `Receipt image must be ${RECEIPT_WIDTH}px wide and no taller than ${MAX_IMAGE_HEIGHT}px.`,
    );
  }

  const canvas = document.createElement("canvas");
  canvas.width = RECEIPT_WIDTH;
  canvas.height = height;

  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) {
    throw new Error("Could not create a canvas to encode the receipt.");
  }

  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, RECEIPT_WIDTH, height);
  context.drawImage(image, 0, 0);

  let pixels: ImageData;
  try {
    pixels = context.getImageData(0, 0, RECEIPT_WIDTH, height);
  } catch {
    throw new Error("Could not read receipt pixels from the canvas.");
  }

  const bandCount = Math.ceil(height / BAND_ROWS);
  const output = new Uint8Array(2 + height * BYTES_PER_ROW + bandCount * 8 + 6);
  let offset = 0;
  output.set([0x1b, 0x40], offset);
  offset += 2;

  for (let startY = 0; startY < height; startY += BAND_ROWS) {
    const rows = Math.min(BAND_ROWS, height - startY);
    output.set([
      0x1d, 0x76, 0x30, 0x00,
      BYTES_PER_ROW & 0xff, (BYTES_PER_ROW >> 8) & 0xff,
      rows & 0xff, (rows >> 8) & 0xff,
    ], offset);
    offset += 8;

    for (let row = 0; row < rows; row++) {
      const sourceY = startY + row;
      for (let column = 0; column < RECEIPT_WIDTH; column++) {
        const pixelOffset = (sourceY * RECEIPT_WIDTH + column) * 4;
        const grayscale =
          0.299 * pixels.data[pixelOffset] +
          0.587 * pixels.data[pixelOffset + 1] +
          0.114 * pixels.data[pixelOffset + 2];

        if (grayscale < BLACK_THRESHOLD) {
          const outputIndex = offset + row * BYTES_PER_ROW + Math.floor(column / 8);
          output[outputIndex] |= 0x80 >> (column % 8);
        }
      }
    }

    offset += rows * BYTES_PER_ROW;
  }

  output.set([0x1b, 0x64, 0x03, 0x1d, 0x56, 0x01], offset);
  return output;
}
