// Turns a PDF or a picture into text, on this computer only.
//  - PDF pages that contain text: pdf.js (shipped inside the extension) takes the text out. No AI, no network.
//  - Pictures and scanned PDF pages: Gemini Nano reads them (ai.readPicture, ONLY_ON_DEVICE: never the cloud).
// The file itself is never sent anywhere; only the text it becomes goes through Cloak's normal hiding.
import * as AI from "./ai.js";
import { linesFromItems, reflow, stripRows, cleanOcr, joinStrips, fileKind } from "./filetext.js";

export class FileReadError extends Error {
  constructor(message, code = "error") { super(message); this.code = code; }
}

const LIMITS = { pdfBytes: 60e6, pictureBytes: 30e6, pdfPages: 300, scannedPages: 20 };
const PDFJS = new URL("pdfjs/", location.href).href;
let pdfjs;
async function loadPdfjs() {
  if (!pdfjs) {
    pdfjs = await import(PDFJS + "pdf.min.mjs");
    pdfjs.GlobalWorkerOptions.workerSrc = PDFJS + "pdf.worker.min.mjs";
  }
  return pdfjs;
}

/** Whether Nano can read pictures here. Throws a FileReadError the panel can act on if not. */
async function needPictures() {
  const st = await AI.pictureStatus();
  if (st === "available") return;
  if (st === "downloadable" || st === "downloading") {
    throw new FileReadError("Reading pictures needs one more download from Chrome (picture support for Gemini Nano).", "download");
  }
  throw new FileReadError(`This Chrome can't read pictures on this computer (on-device AI reports "${st}"). ` +
    "PDFs that contain text still work, or copy the text and paste it.", "unavailable");
}

const asBase64 = (canvas) => new Promise((res, rej) => canvas.toBlob((b) => {
  if (!b) return rej(new FileReadError("Cloak could not prepare the picture."));
  const fr = new FileReader();
  fr.onload = () => res(String(fr.result).split(",")[1]);
  fr.onerror = () => rej(new FileReadError("Cloak could not prepare the picture."));
  fr.readAsDataURL(b);
}, "image/png"));

// dark pixels per row, against the page's own background (sampled from the border)
function inkRows(canvas) {
  const { width: w, height: h } = canvas;
  const d = canvas.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, w, h).data;
  const lum = (i) => (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000;
  const border = [];
  for (let x = 0; x < w; x += Math.max(1, w >> 6)) { border.push(lum(x * 4), lum(((h - 1) * w + x) * 4)); }
  for (let y = 0; y < h; y += Math.max(1, h >> 6)) { border.push(lum(y * w * 4), lum((y * w + w - 1) * 4)); }
  border.sort((a, b) => a - b);
  const bg = border[border.length >> 1];
  const ink = new Array(h).fill(0);
  const floor = Math.ceil(w / 2 * 0.01); // scanner noise and dust: a few dark specks are not a line of text
  for (let y = 0; y < h; y++) {
    let n = 0;
    for (let x = 0; x < w; x += 2) if (Math.abs(lum((y * w + x) * 4) - bg) > 48) n++;
    ink[y] = n > floor ? n : 0;
  }
  return ink;
}

// Gemini Nano takes square pictures; anything else is stretched to a square (Chrome logs "Image input will be stretched
// from 3.52:1 to a square aspect ratio. This may adversely affect AI model comprehension."), which turns a strip of
// two lines into tall, squashed letters. With square = true the strip is centred on white instead: never stretched.
function crop(src, y0, y1, maxW, square = false) {
  const s = Math.min(1, maxW / (square ? Math.max(src.width, y1 - y0) : src.width));
  const w = Math.max(1, Math.round(src.width * s)), h = Math.max(1, Math.round((y1 - y0) * s));
  const side = Math.max(w, h);
  const c = document.createElement("canvas");
  c.width = square ? side : w;
  c.height = square ? side : h;
  const g = c.getContext("2d");
  g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
  g.drawImage(src, 0, y0, src.width, y1 - y0, square ? Math.round((side - w) / 2) : 0, square ? Math.round((side - h) / 2) : 0, w, h);
  return c;
}

/** Reads one picture (a canvas) with Nano, strip by strip. ratio: strip height / width, or "whole".
 *  onStrip(i, n, [top, bottom] as shares of the height) before each strip; onText(text so far, strip i) while Nano writes. */
export async function readCanvas(canvas, { ratio = AI.ocrStrip(), signal, onStrip, onText, prompt } = {}) {
  const whole = !(Number(ratio) > 0);
  const strips = whole ? [[0, canvas.height]] : stripRows(inkRows(canvas), canvas.width, ratio);
  const parts = [];
  let ms = 0;
  for (let i = 0; i < strips.length; i++) {
    if (signal?.aborted) break;
    const [y0, y1] = strips[i];
    onStrip?.(i, strips.length, [y0 / canvas.height, y1 / canvas.height]);
    const img = crop(canvas, y0, y1, whole ? 2048 : 1536, AI.ocrPad() === "square");
    const before = joinStrips(parts);
    const r = await AI.readPicture(await asBase64(img), prompt,
      onText && ((t) => onText(joinStrips([before, cleanOcr(t)]), i)));
    parts.push(cleanOcr(r.text));
    ms += r.ms;
  }
  return { text: joinStrips(parts), strips: strips.length, ms };
}

async function pictureCanvas(file) {
  let bmp;
  try { bmp = await createImageBitmap(file); } catch {
    throw new FileReadError(`Cloak can't open "${file.name}". Save it as PNG or JPEG (or take a screenshot) and try again.`);
  }
  const c = document.createElement("canvas");
  c.width = bmp.width; c.height = bmp.height;
  const g = c.getContext("2d");
  g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
  g.drawImage(bmp, 0, 0);
  bmp.close?.();
  return c;
}

/** A small copy of a page or picture for the reading card (the panel draws it; nothing is stored). */
function thumbOf(src, w = 240) {
  const c = document.createElement("canvas");
  const s = w / src.width;
  c.width = w; c.height = Math.max(1, Math.round(src.height * s));
  const g = c.getContext("2d");
  g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
  g.drawImage(src, 0, 0, c.width, c.height);
  return c;
}

/**
 * file -> { text, kind, pages, textPages, scannedPages, skippedPages, strips, ms, stopped }
 * onProgress({ step: "pdf" | "picture", page, pages, strip, strips, band, thumb, text }) is called before each slow step
 * and while Nano writes: thumb = a small canvas of the page or picture, band = [top, bottom] share being read now,
 * text = the text read so far from this page or picture.
 */
export async function readFile(file, { onProgress, signal } = {}) {
  const kind = fileKind(file.name, file.type);
  const t0 = performance.now();
  const out = { text: "", kind, pages: 0, textPages: 0, scannedPages: 0, skippedPages: [], strips: 0, ms: 0, stopped: false };
  if (!kind) throw new FileReadError(`Cloak reads PDFs and pictures (PNG, JPEG, WebP). "${file.name}" is neither.`);

  if (kind === "picture") {
    if (file.size > LIMITS.pictureBytes) throw new FileReadError("That picture is too big (30 MB at most).");
    await needPictures();
    const canvas = await pictureCanvas(file);
    const thumb = thumbOf(canvas);
    let at = { step: "picture", strip: 0, strips: 1, thumb };
    onProgress?.(at);
    const r = await readCanvas(canvas, { signal,
      onStrip: (strip, strips, band) => onProgress?.(at = { ...at, strip, strips, band, text: at.text }),
      onText: (text) => onProgress?.(at = { ...at, text }) });
    Object.assign(out, { text: r.text, pages: 1, scannedPages: 1, strips: r.strips, stopped: !!signal?.aborted });
    out.ms = Math.round(performance.now() - t0);
    return out;
  }

  if (file.size > LIMITS.pdfBytes) throw new FileReadError("That PDF is too big (60 MB at most).");
  const lib = await loadPdfjs();
  let doc, task;
  try {
    task = lib.getDocument({
      data: new Uint8Array(await file.arrayBuffer()),
      cMapUrl: PDFJS + "cmaps/", cMapPacked: true, standardFontDataUrl: PDFJS + "standard_fonts/",
      wasmUrl: PDFJS + "wasm/", iccUrl: PDFJS + "iccs/", enableXfa: false, stopAtErrors: false,
    });
    doc = await task.promise;
  } catch (e) {
    task?.destroy();
    if (e?.name === "PasswordException") throw new FileReadError("This PDF is locked with a password. Open it, copy the text and paste it here.");
    throw new FileReadError(`Cloak could not open "${file.name}" as a PDF.`);
  }
  try {
    out.pages = doc.numPages;
    const texts = [];
    let thumb = null;
    const last = Math.min(doc.numPages, LIMITS.pdfPages);
    for (let i = 1; i <= last; i++) {
      if (signal?.aborted) { out.stopped = true; break; }
      const page = await doc.getPage(i);
      // the first page gets a small picture on the reading card (cheap at this size); later pages keep it
      if (i === 1) {
        const v = page.getViewport({ scale: 240 / page.getViewport({ scale: 1 }).width });
        const c = document.createElement("canvas"); c.width = Math.round(v.width); c.height = Math.round(v.height);
        try { await page.render({ canvas: c, viewport: v, intent: "print" }).promise; thumb = c; } catch { /* no picture, still readable */ }
      }
      onProgress?.({ step: "pdf", page: i, pages: doc.numPages, thumb });
      let t = reflow(linesFromItems((await page.getTextContent()).items));
      if (t.replace(/\s/g, "").length >= 20) { out.textPages++; texts.push(t); onProgress?.({ step: "pdf", page: i, pages: doc.numPages, thumb, text: t }); continue; }
      // no text layer: a scanned page (or a blank one). Read it as a picture.
      if (out.scannedPages >= LIMITS.scannedPages) { out.skippedPages.push(i); continue; }
      await needPictures();
      const vp1 = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: Math.min(4, 1600 / vp1.width) });
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(viewport.width); canvas.height = Math.round(viewport.height);
      // "print": render without waiting for screen repaints, which never come while the Cloak tab is in the background
      await page.render({ canvas, viewport, intent: "print" }).promise;
      let at = { step: "picture", page: i, pages: doc.numPages, strip: 0, strips: 1, thumb: thumbOf(canvas) };
      const r = await readCanvas(canvas, { signal,
        onStrip: (strip, strips, band) => onProgress?.(at = { ...at, strip, strips, band, text: at.text }),
        onText: (text) => onProgress?.(at = { ...at, text }) });
      out.scannedPages++;
      out.strips += r.strips;
      if (r.text) texts.push(r.text);
      page.cleanup();
    }
    for (let i = last + 1; i <= doc.numPages; i++) out.skippedPages.push(i);
    out.text = texts.join("\n\n");
    if (signal?.aborted) out.stopped = true;
  } finally {
    task.destroy(); // frees the worker's copy of the file
  }
  out.ms = Math.round(performance.now() - t0);
  return out;
}
