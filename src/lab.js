// Picture test (test builds only): how fast and how well Gemini Nano reads pictures on this computer,
// for 3 fictional documents x 3 ways of cutting the picture. Scores against the known text.
import * as AI from "./ai.js";
import { readCanvas } from "./fileread.js";
import { FILES } from "../test/files.js";

const $ = (id) => document.getElementById(id);
const MODES = [["0.75", "strips (height = 3/4 of width)"], ["whole", "whole picture at once"], ["0.5", "thin strips (height = 1/2 of width)"]];
const results = [];
let abort = null;

const words = (t) => t.toLowerCase().replace(/[^a-z0-9$@.,:()'-]+/g, " ").split(" ").map((w) => w.replace(/^[.,:()'-]+|[.,:()'-]+$/g, "")).filter(Boolean);
function score(f, got) {
  const norm = (s) => s.replace(/\s+/g, " ");
  const g = norm(got);
  const found = f.keys.filter((k) => g.includes(k));
  const truth = words(f.pages[0]), out = words(got);
  const pool = new Map();
  for (const w of truth) pool.set(w, (pool.get(w) || 0) + 1);
  let hit = 0;
  const made = [];
  for (const w of out) {
    if (pool.get(w) > 0) { pool.set(w, pool.get(w) - 1); hit++; } else if (!truth.includes(w)) made.push(w);
  }
  return { found, missed: f.keys.filter((k) => !g.includes(k)), recall: hit / truth.length, made };
}

async function canvasOf(f) {
  const url = `lab/${f.file}`;
  if (f.file.endsWith(".png")) {
    const bmp = await createImageBitmap(await (await fetch(url)).blob());
    const c = document.createElement("canvas"); c.width = bmp.width; c.height = bmp.height;
    c.getContext("2d").drawImage(bmp, 0, 0);
    return c;
  }
  // PDFs: render page 1 like Cloak does for a scanned page (1600 px wide), even the one that has text,
  // so a dense printed page is tested too
  const pdfjs = await import(new URL("pdfjs/pdf.min.mjs", location.href).href);
  pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs/pdf.worker.min.mjs", location.href).href;
  const task = pdfjs.getDocument({ data: new Uint8Array(await (await fetch(url)).arrayBuffer()), wasmUrl: new URL("pdfjs/wasm/", location.href).href });
  const doc = await task.promise;
  const page = await doc.getPage(1);
  const vp = page.getViewport({ scale: 1600 / page.getViewport({ scale: 1 }).width });
  const c = document.createElement("canvas"); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
  await page.render({ canvas: c, viewport: vp, intent: "print" }).promise;
  task.destroy();
  return c;
}

function addRow(r) {
  const tr = document.createElement("tr");
  const cells = [r.n, r.doc, r.mode, r.strips, (r.ms / 1000).toFixed(1), `${r.found.length}/${r.found.length + r.missed.length}`,
    `${Math.round(r.recall * 100)}%`, r.made.length ? `${r.made.length}: ${r.made.slice(0, 6).join(" ")}` : "0"];
  cells.forEach((v, i) => { const td = document.createElement("td"); td.textContent = v; if ([0, 3, 4, 6].includes(i)) td.className = "n"; tr.append(td); });
  $("rows").append(tr);
  const d = document.createElement("details");
  d.innerHTML = `<summary>#${r.n} what Nano wrote${r.missed.length ? ` · missed: ${r.missed.join(", ")}` : ""}</summary>`;
  const pre = document.createElement("pre"); pre.textContent = r.text || "(nothing)"; d.append(pre);
  $("outs").append(d);
}

function report() {
  const lines = [`Cloak picture test · ${navigator.userAgent.match(/Chrome\/[\d.]+/)?.[0]} · ${navigator.platform} · ${new Date().toISOString()}`];
  for (const r of results) {
    lines.push(`#${r.n} ${r.file} | ${r.mode} | ${r.strips} parts | ${(r.ms / 1000).toFixed(1)} s | keys ${r.found.length}/${r.found.length + r.missed.length}` +
      ` | words ${Math.round(r.recall * 100)}% | made-up ${r.made.length}${r.made.length ? " (" + r.made.slice(0, 10).join(" ") + ")" : ""}` +
      `${r.missed.length ? " | missed: " + r.missed.join("; ") : ""}${r.error ? " | ERROR " + r.error : ""}`);
  }
  for (const r of results) lines.push(`\n--- #${r.n} ${r.file} ${r.mode}\n${r.text || r.error || ""}`);
  return lines.join("\n");
}

async function status() {
  const st = await AI.pictureStatus();
  $("enable").hidden = !(st === "downloadable" || st === "downloading");
  $("run").disabled = st !== "available";
  $("status").textContent = st === "available" ? "Ready: Gemini Nano can read pictures on this computer."
    : st === "downloadable" || st === "downloading" ? "Chrome needs one more download to read pictures. Press 'Turn on picture reading'."
    : `This Chrome can't read pictures on this computer (reports "${st}").`;
  return st;
}

$("enable").addEventListener("click", async () => {
  $("enable").disabled = true;
  try { await AI.enablePictures((p) => { $("status").textContent = `Downloading picture support… ${Math.round(p * 100)}%`; }); }
  catch (e) { $("status").textContent = `Download failed: ${e?.message || e}`; }
  $("enable").disabled = false;
  status();
});
$("stop").addEventListener("click", () => abort?.abort());
$("copy").addEventListener("click", async () => {
  await navigator.clipboard.writeText(report());
  $("status").textContent = "Copied. Paste it into the chat.";
});
$("run").addEventListener("click", async () => {
  $("run").disabled = true; $("stop").disabled = false;
  abort = new AbortController();
  results.length = 0; $("rows").replaceChildren(); $("outs").replaceChildren();
  try {
    $("status").textContent = "Loading Gemini Nano (the first time can take half a minute)…";
    await AI.warmUp();
    // the picture model is loaded separately: one small untimed read first, so #1 is not slowed by loading
    const w = document.createElement("canvas"); w.width = 360; w.height = 80;
    const g = w.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, 360, 80); g.fillStyle = "#000"; g.font = "28px sans-serif"; g.fillText("Hello there", 20, 50);
    await readCanvas(w, { ratio: "whole" });
    const canvases = new Map();
    for (const f of FILES) canvases.set(f.file, await canvasOf(f));
    let n = 0;
    for (const [mode, label] of MODES) {
      for (const f of FILES) {
        if (abort.signal.aborted) break;
        n++;
        $("status").textContent = `Running #${n} of ${MODES.length * FILES.length}: ${f.title}, ${label}…`;
        const r = { n, file: f.file, doc: f.title, mode: label, strips: 0, ms: 0, text: "", found: [], missed: f.keys, recall: 0, made: [] };
        try {
          const got = await readCanvas(canvases.get(f.file), { ratio: mode, signal: abort.signal,
            onStrip: (i, k) => { $("status").textContent = `Running #${n}: ${f.title}, ${label} · part ${i + 1} of ${k}…`; } });
          Object.assign(r, { strips: got.strips, ms: got.ms, text: got.text }, score(f, got.text));
        } catch (e) { r.error = e?.message || String(e); }
        results.push(r);
        addRow(r);
        $("copy").disabled = false;
      }
    }
    $("status").textContent = abort.signal.aborted ? "Stopped. Press 'Copy results' and paste them into the chat." : "Done. Press 'Copy results' and paste them into the chat.";
  } catch (e) {
    $("status").textContent = `Error: ${e?.message || e}`;
  }
  $("run").disabled = false; $("stop").disabled = true;
});
status();
