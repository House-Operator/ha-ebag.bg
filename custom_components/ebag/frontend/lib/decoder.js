/* Finds barcodes in camera frames and photos (the browser's detector, then ZXing). */

export const ZXING_URL = "/ebag_static/zxing.min.js";
export const FORMATS = ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39", "itf", "qr_code"];
// Barcodes are read best when each bar is a few pixels wide: small regions are enlarged
// to about TARGET_WIDTH pixels (at most 3x), very large ones reduced to MAX_WIDTH.
export const TARGET_WIDTH = 1400;
export const MAX_WIDTH = 1600;
export const MAX_UPSCALE = 3;

// The region of the picture that is searched, as fractions of its size. The camera view
// draws the same region as its guide frame.
export const BAND = { x: 0.03, y: 0.3, w: 0.94, h: 0.4 };
export const FULL = { x: 0, y: 0, w: 1, h: 1 };
// Live camera: one attempt per frame, cycling through these.
export const LIVE_PLANS = [
  { ...BAND, angle: 0 },
  { ...FULL, angle: 0 },
  { ...BAND, angle: -3 },
  { ...BAND, angle: 3 },
];
// A photo is read once, so try everything: the whole picture, three bands and small tilts.
export const PHOTO_PLANS = [0, -3, 3, -6, 6].flatMap((angle) =>
  [FULL, { x: 0, y: 0.1, w: 1, h: 0.45 }, { x: 0, y: 0.3, w: 1, h: 0.4 }, { x: 0, y: 0.5, w: 1, h: 0.45 }].map(
    (region) => ({ ...region, angle })
  )
);


export function sizeOf(source) {
  return source instanceof HTMLVideoElement
    ? [source.videoWidth, source.videoHeight]
    : [source.naturalWidth || source.width, source.naturalHeight || source.height];
}

export function loadScript(url) {
  if (window.ZXing) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = url;
    script.onload = resolve;
    script.onerror = () => reject(new Error(`Could not load the barcode decoder (${url})`));
    document.head.appendChild(script);
  });
}

/* Finds a barcode in a video frame or an image: crops the region of a plan, scales it to
 * a size the decoder reads well, tilts it a little if the plan says so, and decodes it with
 * the browser's own detector when there is one, then with ZXing. */
export class Decoder {
  constructor(zxing, native) {
    this._z = zxing;
    this._native = native;
    this._canvas = document.createElement("canvas");
    this._ctx = this._canvas.getContext("2d", { willReadFrequently: true });
    if (zxing) {
      this._reader = new zxing.MultiFormatReader();
      const hints = new Map();
      hints.set(zxing.DecodeHintType.POSSIBLE_FORMATS, [
        zxing.BarcodeFormat.EAN_13,
        zxing.BarcodeFormat.EAN_8,
        zxing.BarcodeFormat.UPC_A,
        zxing.BarcodeFormat.UPC_E,
        zxing.BarcodeFormat.CODE_128,
        zxing.BarcodeFormat.CODE_39,
        zxing.BarcodeFormat.ITF,
        zxing.BarcodeFormat.QR_CODE,
      ]);
      hints.set(zxing.DecodeHintType.TRY_HARDER, true);
      this._reader.setHints(hints);
    }
  }

  static async create() {
    let native = null;
    if (window.BarcodeDetector) {
      try {
        const supported = await window.BarcodeDetector.getSupportedFormats();
        const formats = FORMATS.filter((format) => supported.includes(format));
        if (formats.length) native = new window.BarcodeDetector({ formats });
      } catch (_) {
        native = null;
      }
    }
    let zxing = null;
    let failure = null;
    try {
      await loadScript(ZXING_URL);
      zxing = window.ZXing;
    } catch (err) {
      failure = err;
    }
    if (!native && !zxing) throw failure;
    return new Decoder(zxing, native);
  }

  get name() {
    return [this._native && "browser", this._z && "ZXing"].filter(Boolean).join(" + ");
  }

  _draw(source, plan) {
    const [sw, sh] = sizeOf(source);
    const cx = Math.round(plan.x * sw);
    const cy = Math.round(plan.y * sh);
    const cw = Math.max(1, Math.round(plan.w * sw));
    const ch = Math.max(1, Math.round(plan.h * sh));
    let scale = 1;
    if (cw < TARGET_WIDTH) scale = Math.min(MAX_UPSCALE, TARGET_WIDTH / cw);
    else if (cw > MAX_WIDTH) scale = MAX_WIDTH / cw;
    const width = Math.round(cw * scale);
    const height = Math.round(ch * scale);
    const canvas = this._canvas;
    canvas.width = width;
    canvas.height = height;
    const ctx = this._ctx;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.rotate((plan.angle * Math.PI) / 180);
    ctx.drawImage(source, cx, cy, cw, ch, -width / 2, -height / 2, width, height);
    ctx.restore();
    return canvas;
  }

  /* Average brightness (0-255) of a picture, from a tiny copy of it. */
  brightness(source) {
    const probe = (this._probe ??= document.createElement("canvas"));
    probe.width = 24;
    probe.height = 24;
    const ctx = probe.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(source, 0, 0, 24, 24);
    const data = ctx.getImageData(0, 0, 24, 24).data;
    let sum = 0;
    for (let i = 0; i < data.length; i += 4) sum += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    return sum / (data.length / 4);
  }

  /* Returns {text, format, via} or null when this plan finds nothing. */
  async decode(source, plan) {
    const canvas = this._draw(source, plan);
    if (this._native) {
      const found = (await this._native.detect(canvas))[0];
      if (found?.rawValue) return { text: found.rawValue, format: found.format, via: "browser" };
    }
    if (!this._z) return null;
    const Z = this._z;
    const bitmap = new Z.BinaryBitmap(new Z.HybridBinarizer(new Z.HTMLCanvasElementLuminanceSource(canvas)));
    try {
      const result = this._reader.decode(bitmap);
      const format = Z.BarcodeFormat[result.getBarcodeFormat()]?.toLowerCase() ?? "unknown";
      return { text: result.getText(), format, via: "ZXing" };
    } catch (err) {
      // "Nothing found" comes as one of three exception types.
      if (err instanceof Z.NotFoundException || err instanceof Z.ChecksumException || err instanceof Z.FormatException) {
        return null;
      }
      throw err;
    }
  }
}

