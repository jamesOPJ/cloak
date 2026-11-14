import * as AI from "./ai.js";
import {
  ruleSpans, groundSpans, parseNameList, repairNearMisses, mask, unmask, droppedPlaceholders,
  suggestions, occursIn, guessType, TYPES,
} from "./redact.js";

const $ = (id) => document.getElementById(id);
const PH = new RegExp(`\\[(${TYPES.join("|")})_(\\d+)\\]`, "g");
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const BY_LABEL = { rule: "a fixed rule", model: "on-device AI", repair: "on-device AI (misread name, fixed)", you: "you" };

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

  const setup = $("setup");
  setup.hidden = !["downloadable", "downloading"].includes(S.device);
  const bar = setup.querySelector(".bar");
  bar.hidden = S.device !== "downloading";
  $("barfill").style.width = `${Math.round((S.progress || 0) * 100)}%`;
  $("enable").disabled = S.device === "downloading";
  $("enable").textContent = S.device === "downloading" ? "Downloading…" : "Turn on";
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
  S.device = await AI.deviceStatus();
  render();
  if (S.device === "available" && !S.warm) {
    try { await AI.warmUp(); } catch { /* the real check will report errors */ }
    S.warm = true;
    render();
  }
  if (S.device === "available" && S.text.trim() && S.names.state === "skipped") onTextChange();
  if (S.device === "downloading") setTimeout(refreshDevice, 5000);
}

$("enable").addEventListener("click", async () => {
  S.device = "downloading";
  S.progress = 0;
  render();
  try {
    await AI.enableDevice((p) => { S.progress = p; renderDevice(); });
  } catch (e) {
    $("setupnote").textContent = `Could not turn on on-device AI: ${e?.message || e}`;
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
render();
refreshDevice();
