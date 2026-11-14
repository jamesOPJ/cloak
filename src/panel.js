import * as AI from "./ai.js";
import {
  ruleSpans, groundSpans, parseNameList, repairNearMisses, mask, unmask, droppedPlaceholders,
  suggestions, occursIn, guessType, TYPES,
} from "./redact.js";

const $ = (id) => document.getElementById(id);
const PH = new RegExp(`\\[(${TYPES.join("|")})_(\\d+)\\]`, "g");
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const BY_LABEL = { rule: "a fixed rule", model: "on-device AI", repair: "on-device AI (misread name, fixed)", you: "you" };

// Preview mode (panel.html?preview=consent|downloading|locked) shows the first-run screens on a computer
// that already has the model, e.g. for screenshots. It never downloads or sends anything.
const PREVIEW = { consent: "downloadable", downloading: "downloading", locked: "unavailable" }[
  new URLSearchParams(location.search).get("preview")] || null;

const S = {
  text: "",
  rule: [], model: [], repair: [], user: [],
  revealed: new Set(),
  device: "checking", warm: false, progress: null,
  names: { state: "idle", ms: null, count: 0, fixes: [], error: null },
  seq: 0, masked: "", map: new Map(), byText: new Map(),
  asking: false,
};

// ---------- DOM helpers (never innerHTML: all text is user or model content) ----------
function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") n.className = v;
    else if (k === "dataset") Object.assign(n.dataset, v);
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null) n.setAttribute(k, v);
  }
  for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) n.append(c);
  return n;
}

// ---------- state -> masked text ----------
function allSpans() { return [...S.rule, ...S.model, ...S.repair, ...S.user]; }
function recompute() {
  const spans = allSpans().filter((s) => !S.revealed.has(s.text));
  const { masked, map } = mask(S.text, spans);
  S.masked = masked;
  S.map = map;
  S.byText = new Map();
  for (const s of allSpans()) if (!S.byText.has(s.text) || s.by === "you") S.byText.set(s.text, s.by);
  render();
}

// ---------- rendering ----------
function renderPreview() {
  const box = $("preview");
  box.replaceChildren();
  if (!S.text.trim()) {
    box.classList.add("empty");
    box.textContent = "Paste text above to see the private version.";
    return;
  }
  box.classList.remove("empty");
  const revealed = [...S.revealed].filter((t) => occursIn(S.masked, t));
  const sugg = suggestions(S.masked).filter((t) => !S.revealed.has(t));
  const marks = [...revealed.map((t) => ["rev", t]), ...sugg.map((t) => ["sug", t])].sort((a, b) => b[1].length - a[1].length);
  const markRe = marks.length
    ? new RegExp(marks.map(([, t]) => `(?<![A-Za-z0-9])${escapeRe(t)}(?![A-Za-z0-9])`).join("|"), "g")
    : null;

  const plain = (str) => {
    if (!markRe) return [str];
    const out = [];
    let last = 0;
    for (const m of str.matchAll(markRe)) {
      out.push(str.slice(last, m.index));
      const kind = marks.find(([, t]) => t === m[0])[0];
      if (kind === "rev") {
        out.push(el("span", { class: "revealed", title: "You chose to send this to the cloud. Click to hide it again.",
          onclick: () => { S.revealed.delete(m[0]); recompute(); } }, m[0]));
      } else {
        out.push(el("span", { class: "sug", title: "Looks like a name and is still visible. Click to hide it.",
          onclick: () => { S.user.push({ text: m[0], type: guessType(m[0]), by: "you" }); recompute(); } }, m[0]));
      }
      last = m.index + m[0].length;
    }
    out.push(str.slice(last));
    return out;
  };

  let last = 0;
  for (const m of S.masked.matchAll(PH)) {
    box.append(...plain(S.masked.slice(last, m.index)));
    const original = S.map.get(m[0]);
    const by = S.byText.get(original) || "rule";
    box.append(el("button", {
      class: "ph", dataset: { by },
      title: `Hidden: "${original}" — found by ${BY_LABEL[by]}. Click to show it to the cloud instead.`,
      onclick: () => { S.revealed.add(original); recompute(); },
    }, m[0]));
    last = m.index + m[0].length;
  }
  box.append(...plain(S.masked.slice(last)));
}

function check(cls, ...kids) { return el("li", { class: cls }, el("span", {}, ...kids)); }

function renderChecks() {
  const ul = $("checks");
  ul.replaceChildren();
  if (!S.text.trim()) return;
  const ruleN = new Set(S.rule.filter((s) => !S.revealed.has(s.text)).map((s) => s.text)).size;
  ul.append(check("ok", el("b", {}, "Rules: "), `${ruleN} email, phone, money, account or ID value${ruleN === 1 ? "" : "s"} hidden instantly.`));

  const n = S.names;
  if (n.state === "running" || n.state === "waiting") {
    ul.append(check("busy", el("b", {}, "On-device AI: "), S.warm ? "checking for names…" : "loading into memory (first time can take ~30 s), then checking for names…"));
  } else if (n.state === "done") {
    ul.append(check("ok", el("b", {}, "On-device AI: "), `${n.count} name${n.count === 1 ? "" : "s"}, compan${n.count === 1 ? "y" : "ies"} or address${n.count === 1 ? "" : "es"} hidden in ${(n.ms / 1000).toFixed(1)} s. Your text never left this computer.`));
    for (const f of n.fixes) ul.append(check("warn", el("b", {}, "Fixed: "), `the model misread a name as "${f.from}", so "${f.to}" was hidden too.`));
  } else if (n.state === "skipped") {
    ul.append(check("bad", el("b", {}, "On-device AI: "), deviceText(S.device) + " Names were NOT checked automatically — read the preview and click any name to hide it."));
  } else if (n.state === "error") {
    ul.append(check("bad", el("b", {}, "On-device AI: "), `failed (${n.error}). Names were NOT checked — review the preview before sending.`));
  }

  const sugg = suggestions(S.masked).filter((t) => !S.revealed.has(t));
  if (n.state !== "running" && n.state !== "waiting") {
    if (sugg.length) ul.append(check("warn", el("b", {}, "Review: "), `${sugg.length} possible name${sugg.length === 1 ? " is" : "s are"} still visible (highlighted). Click to hide.`));
    else ul.append(check("ok", el("b", {}, "Review: "), "nothing visible looks like a name."));
  }
  if (S.revealed.size) ul.append(check("warn", el("b", {}, "You chose to send: "), [...S.revealed].join(", ")));
  if (!navigator.onLine) ul.append(check("bad", el("b", {}, "Offline: "), "hiding still works on this computer; asking the cloud needs internet."));
}

function deviceText(d) {
  return {
    available: "ready.",
    downloadable: "not downloaded yet.",
    downloading: "still downloading.",
    unavailable: "not available on this computer.",
    unsupported: "not supported in this browser (needs desktop Chrome 139+).",
  }[d] || "checking…";
}

function renderDevice() {
  const pill = $("device");
  const [cls, label] = {
    checking: ["busy", "Checking on-device AI…"],
    available: S.warm ? ["ok", "On-device AI ready"] : ["busy", "Warming up on-device AI…"],
    downloadable: ["bad", "On-device AI: not downloaded"],
    downloading: ["busy", S.progress != null ? `Downloading on-device AI ${Math.round(S.progress * 100)}%` : "Downloading on-device AI…"],
    unavailable: ["bad", "On-device AI not available"],
    unsupported: ["bad", "On-device AI not supported"],
  }[S.device] || ["bad", S.device];
  pill.className = "pill " + cls;
  pill.querySelector("span").textContent = label;
  pill.title = "Gemini Nano runs inside Chrome on this computer. Cloak uses it to find names without sending your text anywhere.";

}

// ---------- gate: nothing is usable until Gemini Nano is on this computer ----------
// A privacy tool must not offer a "half-protected" mode, so the whole app stays hidden (and inert)
// until the on-device model is downloaded. The download only starts after the user agrees.
function renderGate() {
  const ready = S.device === "available";
  $("gate").hidden = ready;
  $("app").hidden = !ready;
  $("app").inert = !ready;
  if (ready) return;

  const body = $("gbody"), btn = $("gbtn"), bar = $("gbar"), pct = $("gpct"), note = $("gnote");
  body.replaceChildren();
  bar.hidden = true; pct.hidden = true; btn.hidden = true; btn.disabled = false; note.textContent = "";

  if (PREVIEW) { note.textContent = "Preview of this screen only. Nothing is downloaded or sent."; note.className = "fine"; }
  if (S.device === "checking") {
    $("gtitle").textContent = "Checking this computer…";
    return;
  }
  if (S.device === "downloadable" || S.device === "download-error") {
    $("gtitle").textContent = "Cloak needs Chrome's built-in AI";
    body.append(
      el("p", {}, "Cloak finds names, companies and addresses with Gemini Nano, an AI model that runs inside Chrome on this computer. " +
        "That is how your text gets checked without being sent anywhere."),
      el("p", {}, "Before you can use Cloak, Chrome has to download it once:"),
      el("dl", { class: "facts" },
        el("dt", {}, "What"), el("dd", {}, "Gemini Nano (Google), installed by Chrome"),
        el("dt", {}, "Size"), el("dd", {}, "a few GB"),
        el("dt", {}, "Time"), el("dd", {}, "about 10 minutes"),
        el("dt", {}, "Disk space"), el("dd", {}, "at least 22 GB free"),
        el("dt", {}, "Your text"), el("dd", {}, "not used or sent during the download")),
      el("p", { class: "fine" }, "It is downloaded once and shared with other Chrome features that use built-in AI. " +
        "You can remove it later in chrome://on-device-internals."));
    btn.hidden = false;
    btn.textContent = "Download Gemini Nano";
    if (S.device === "download-error") { note.textContent = `The download did not finish: ${S.downloadError}. You can try again.`; note.className = "fine warn"; }
    else if (!PREVIEW) { note.textContent = "Nothing is downloaded until you press the button."; note.className = "fine"; }
    return;
  }
  if (S.device === "downloading") {
    $("gtitle").textContent = "Downloading Gemini Nano…";
    const p = S.progress != null ? Math.round(S.progress * 100) : null;
    body.append(el("p", {}, "Cloak opens as soon as the download finishes. You can keep using Chrome in the meantime."));
    bar.hidden = false;
    $("barfill").style.width = `${p ?? 0}%`;
    pct.hidden = false;
    pct.textContent = p != null ? `${p}% downloaded` : "Waiting for Chrome to report progress…";
    if (!PREVIEW) { note.textContent = "Keep Chrome open until it finishes."; note.className = "fine"; }
    return;
  }
  // unavailable / unsupported
  $("gtitle").textContent = "This computer can't run Chrome's built-in AI";
  body.append(
    el("p", {}, "Cloak only works when names can be found on your own computer, so it will not send anything to the cloud without it."),
    el("p", {}, "Chrome's built-in AI needs:"),
    el("ul", {},
      el("li", {}, "Desktop Chrome 139 or newer on Windows 10/11, macOS 13+, Linux, or a Chromebook Plus"),
      el("li", {}, "At least 22 GB of free disk space"),
      el("li", {}, "A GPU with more than 4 GB of memory, or 16 GB of RAM and 4 CPU cores"),
      el("li", {}, "An unmetered internet connection for the one-time download")),
    el("p", { class: "fine" }, `Chrome reports: ${S.device === "unsupported" ? "built-in AI is not supported in this browser" : "the model is unavailable on this device"}.`));
}

function renderAsk() {
  const btn = $("ask"), note = $("asknote");
  const n = S.names.state;
  const hasText = !!S.text.trim(), hasTask = !!$("task").value.trim();
  const waiting = n === "running" || n === "waiting";
  btn.disabled = S.asking || !hasText || !hasTask || waiting || !navigator.onLine;
  const visible = suggestions(S.masked).filter((t) => !S.revealed.has(t)).length;
  const unchecked = n === "skipped" || n === "error";
  btn.textContent = S.asking ? "Asking cloud Gemini…" : waiting ? "Waiting for the name check…"
    : unchecked && visible ? `Ask cloud Gemini anyway (${visible} possible name${visible === 1 ? "" : "s"} visible)` : "Ask cloud Gemini";
  note.className = "fine center";
  if (!hasText) note.textContent = "";
  else if (!navigator.onLine) note.textContent = "You're offline. Connect to ask the cloud.";
  else if (n === "skipped" || n === "error") { note.textContent = "Names were not checked by on-device AI. Review the preview first."; note.className = "fine center warn"; }
  else note.textContent = `Only the preview above is sent — ${S.map.size} value${S.map.size === 1 ? "" : "s"} replaced. The answer is restored here.`;
}

function render() {
  renderDevice();
  renderGate();
  renderPreview();
  renderChecks();
  renderAsk();
  $("counts").textContent = S.text.trim() ? `${S.map.size} hidden` : "";
}

// ---------- on-device name check ----------
let debounce;
function onTextChange() {
  S.text = $("text").value;
  S.seq++;
  S.rule = ruleSpans(S.text);
  S.model = [];
  S.repair = [];
  S.user = S.user.filter((s) => occursIn(S.text, s.text));
  S.revealed = new Set([...S.revealed].filter((t) => occursIn(S.text, t)));
  $("result").hidden = true;
  clearTimeout(debounce);
  if (!S.text.trim()) S.names = { state: "idle", ms: null, count: 0, fixes: [], error: null };
  else if (S.device === "available") { S.names = { ...S.names, state: "waiting" }; debounce = setTimeout(runNames, 600); }
  else S.names = { state: "skipped", ms: null, count: 0, fixes: [], error: null };
  recompute();
}

async function runNames() {
  const seq = S.seq, text = S.text;
  S.names = { ...S.names, state: "running" };
  render();
  try {
    const r = await AI.findNames(text);
    if (seq !== S.seq) return; // text changed meanwhile; a newer check is queued
    const g = groundSpans(text, parseNameList(r.raw));
    const fixes = [];
    const repaired = [];
    for (const inv of g.invented) {
      const add = repairNearMisses(text, [inv]).filter((s) => !g.ok.some((o) => o.text === s.text));
      for (const a of add) { repaired.push(a); fixes.push({ from: inv.text, to: a.text }); }
    }
    S.model = g.ok.map((s) => ({ ...s, by: "model" }));
    S.repair = repaired;
    S.names = { state: "done", ms: r.ms, count: new Set([...S.model, ...S.repair].map((s) => s.text)).size, fixes, error: null };
    S.warm = true;
  } catch (e) {
    if (seq !== S.seq) return;
    S.names = { state: "error", ms: null, count: 0, fixes: [], error: e?.code || e?.message || "unknown error" };
  }
  recompute();
}

// ---------- cloud ----------
async function ask() {
  const masked = S.masked, map = new Map(S.map), task = $("task").value.trim();
  S.asking = true;
  renderAsk();
  try {
    const r = await AI.askCloud(task, masked);
    const answer = $("answer");
    answer.replaceChildren();
    let last = 0;
    const tolerant = new RegExp(`\\[\\s*(${TYPES.join("|")})_(\\d+)\\s*\\]|\\b(${TYPES.join("|")})_(\\d+)\\b`, "gi");
    for (const m of r.text.matchAll(tolerant)) {
      answer.append(r.text.slice(last, m.index));
      const key = `[${(m[1] || m[3]).toUpperCase()}_${m[2] || m[4]}]`;
      const orig = map.get(key);
      answer.append(orig ? el("mark", { title: `Restored on this computer from ${key}` }, orig) : m[0]);
      last = m.index + m[0].length;
    }
    answer.append(r.text.slice(last));
    $("raw").textContent = r.text;
    const where = r.source === "in_cloud" ? "cloud Gemini" : r.source || "cloud";
    const dropped = droppedPlaceholders(r.text, map);
    $("resultmeta").textContent = `Hidden on this computer · answered by ${where} in ${(r.ms / 1000).toFixed(1)} s` +
      (dropped.length ? ` · not mentioned: ${dropped.join(" ")}` : "");
    $("result").hidden = false;
    $("copy").onclick = async () => {
      await navigator.clipboard.writeText(unmask(r.text, map));
      $("copy").textContent = "Copied";
      setTimeout(() => { $("copy").textContent = "Copy"; }, 1500);
    };
    $("asknote").textContent = "";
  } catch (e) {
    $("asknote").textContent = `Cloud request failed: ${e?.code || ""} ${String(e?.message || e).slice(0, 160)}`;
    $("asknote").className = "fine center warn";
  } finally {
    S.asking = false;
    renderAsk();
  }
}

// ---------- device setup ----------
async function refreshDevice() {
  const d = await AI.deviceStatus();
  if (S.device === "download-error" && d === "downloadable") return;
  S.device = d;
  render();
  if (S.device === "available" && !S.warm) {
    try { await AI.warmUp(); } catch { /* the real check will report errors */ }
    S.warm = true;
    render();
  }
  if (S.device === "available" && S.text.trim() && S.names.state === "skipped") onTextChange();
  if (S.device === "downloading") setTimeout(refreshDevice, 3000);
}

$("gbtn").addEventListener("click", async () => {
  if (PREVIEW) return;
  if (!["downloadable", "download-error"].includes(S.device)) return;
  S.device = "downloading";
  S.progress = null;
  render();
  try {
    await AI.enableDevice((p) => { S.progress = p; renderGate(); });
  } catch (e) {
    S.device = "download-error";
    S.downloadError = e?.message || String(e);
    render();
    return;
  }
  S.progress = null;
  refreshDevice();
});

// ---------- wiring ----------
$("text").addEventListener("input", onTextChange);
$("task").addEventListener("input", renderAsk);
$("presets").addEventListener("click", (e) => {
  const t = e.target.closest("button")?.dataset.task;
  if (t) { $("task").value = t; renderAsk(); }
});
$("ask").addEventListener("click", ask);
document.addEventListener("selectionchange", () => {
  const sel = document.getSelection();
  const t = sel && !sel.isCollapsed && $("preview").contains(sel.anchorNode) ? sel.toString().trim() : "";
  $("hidesel").disabled = !(t.length >= 2 && !/\[[A-Z]+_\d+\]/.test(t) && occursIn(S.text, t));
  $("hidesel").dataset.sel = t;
});
$("hidesel").addEventListener("mousedown", (e) => e.preventDefault()); // keep the selection
$("hidesel").addEventListener("click", () => {
  const t = $("hidesel").dataset.sel;
  if (!t) return;
  S.user.push({ text: t, type: guessType(t), by: "you" });
  document.getSelection()?.removeAllRanges();
  recompute();
});
const net = () => { $("net").textContent = navigator.onLine ? "" : "Offline"; render(); };
addEventListener("online", net);
addEventListener("offline", net);

AI.init();
if (PREVIEW) {
  S.device = PREVIEW;
  S.progress = PREVIEW === "downloading" ? 0.42 : null;
  render();
} else {
  render();
  refreshDevice();
}
