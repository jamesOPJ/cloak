// Pure helpers for turning PDFs and pictures into text (no browser APIs, so they run under node --test).

/** pdf.js text items -> visual lines: { y, x0, x1, size, text }. PDF y grows upwards. */
export function linesFromItems(items) {
  const lines = [];
  let cur = null;
  for (const it of items) {
    if (typeof it?.str !== "string") continue;
    const [a, b, c, d, x, y] = it.transform || [1, 0, 0, 1, 0, 0];
    const size = Math.hypot(c, d) || Math.hypot(a, b) || 10;
    const w = Number(it.width) || 0;
    if (cur && it.str.trim() && cur.text.trim() && Math.abs(y - cur.y) > size * 0.6) cur = null; // a new line without an EOL mark
    if (!cur) { cur = { y, x0: x, x1: x + w, size, text: "" }; lines.push(cur); }
    if (it.str.trim()) { cur.x0 = Math.min(cur.x0, x); cur.x1 = Math.max(cur.x1, x + w); }
    cur.text += it.str;
    if (it.hasEOL) cur = null;
  }
  return lines.map((l) => ({ ...l, text: l.text.replace(/\s+/g, " ").trim() }));
}

/** Lines of one page -> text. Lines that run to the right margin are wrapped prose and are joined;
 *  short lines (addresses, signatures, list items) keep their line break; a bigger gap starts a paragraph. */
export function reflow(lines) {
  const ls = lines.filter((l) => l.text);
  if (!ls.length) return "";
  const widths = ls.map((l) => l.x1 - l.x0).sort((p, q) => p - q);
  const full = widths[Math.floor(widths.length * 0.9)] || 0;
  const steps = [];
  for (let i = 1; i < ls.length; i++) {
    const g = ls[i - 1].y - ls[i].y;
    if (g > 0 && g < ls[i].size * 3) steps.push(g);
  }
  // normal line spacing = a low quantile of the gaps (on a short page most gaps can be paragraph gaps)
  const sorted = [...steps].sort((p, q) => p - q);
  const step = sorted[Math.floor(sorted.length * 0.25)] || ls[0].size * 1.2;
  let out = ls[0].text;
  for (let i = 1; i < ls.length; i++) {
    const prev = ls[i - 1], l = ls[i];
    const gap = prev.y - l.y;
    const newPara = gap <= 0 || gap > step * 1.45 || gap > l.size * 3;
    const wrapped = full > 0 && prev.x1 - prev.x0 >= full * 0.8 && !/[:;]$/.test(prev.text);
    if (newPara) out += "\n\n";
    else if (!wrapped) out += "\n";
    else if (/[a-z]-$/.test(out) && /^[a-z]/.test(l.text)) out = out.slice(0, -1); // re-join a hyphenated word
    else if (/\d-$/.test(out) && /^\d/.test(l.text)) { /* a number wrapped at its dash: 4417-|2290 */ }
    else out += " ";
    out += l.text;
  }
  return out;
}

/** Where to cut a picture into strips for the on-device model.
 *  ink[y] = how many dark pixels row y has; the cut goes on the emptiest row near each target,
 *  so a line of text is never cut in half. ratio = strip height / width ("whole" or <= 0: one strip). */
export function stripRows(ink, width, ratio) {
  const h = ink.length;
  const r = Number(ratio);
  if (!(r > 0) || h <= width * r * 1.25) return [[0, h]];
  const target = Math.max(32, Math.round(width * r));
  const out = [];
  let start = 0;
  while (h - start > target * 1.25) {
    const lo = start + Math.round(target * 0.7), hi = Math.min(h - 1, start + Math.round(target * 1.15));
    let best = start + target, bestInk = Infinity;
    for (let y = lo; y <= hi; y++) {
      const v = ink[y] + Math.abs(y - (start + target)) * 1e-6; // ties: nearest the target
      if (v < bestInk) { bestInk = v; best = y; }
    }
    out.push([start, best]);
    start = best;
  }
  out.push([start, h]);
  // empty strips (margins, blank space) are not worth a model call; blank space above and below the text is cut off,
  // so the text fills more of the picture the model sees
  const pad = Math.max(8, Math.round(width * 0.015));
  return out.filter(([a, b]) => ink.slice(a, b).some((v) => v > 0)).map(([a, b]) => {
    let top = a, bottom = b - 1;
    while (!ink[top]) top++;
    while (!ink[bottom]) bottom--;
    return [Math.max(a, top - pad), Math.min(b, bottom + 1 + pad)];
  });
}

/** What Nano wrote -> just the text: no code fences, no "Here is the text:" line, NONE -> "". */
export function cleanOcr(raw) {
  let t = String(raw || "").replace(/\r\n?/g, "\n").trim();
  t = t.replace(/^```[a-z]*\n?/i, "").replace(/\n?```$/, "").trim();
  t = t.replace(/^(here is|here's|sure[,!.]?|the text (in|from) (the|this) image)[^\n]*:\s*\n/i, "").trim();
  if (/^none\.?$/i.test(t)) return "";
  return t.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n");
}

/** Joins text read from strips of one page. A strip boundary is a line break, never a paragraph break. */
export function joinStrips(parts) {
  return parts.map((p) => p.trim()).filter(Boolean).join("\n");
}

/** Adds new text after what is already in step 1 (a blank line between), never replacing it. */
export function appendText(current, added) {
  const a = String(added || "").trim();
  if (!a) return current;
  const c = String(current || "").replace(/\s+$/, "");
  return c ? `${c}\n\n${a}` : a;
}

export const PICTURE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif", "image/bmp", "image/avif"];
/** "pdf" | "picture" | null, from the MIME type, falling back to the file name. */
export function fileKind(name, type) {
  if (type === "application/pdf" || /\.pdf$/i.test(name || "")) return "pdf";
  if (PICTURE_TYPES.includes(type) || /\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(name || "")) return "picture";
  return null;
}
