import * as AI from "./ai.js";
import {
  ruleSpans, groundSpans, parseNameList, repairNearMisses, mask, unmask, droppedPlaceholders,
  suggestions, occursIn, guessType, TYPES, customSpans, validGroups, unsupportedRuns,
} from "./redact.js";

const $ = (id) => document.getElementById(id);
const PH = new RegExp(`\\[(${TYPES.join("|")})_(\\d+)\\]`, "g");
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const BY_LABEL = { rule: "a fixed rule", model: "on-device AI", repair: "on-device AI (misread name, fixed)", you: "you", custom: "your rule" };
const isTypePh = (k) => /^\[[A-Z]+_\d+\]$/.test(k);

// Preview mode (panel.html?preview=consent|downloading|locked) shows the first-run screens on a computer
// that already has the model, e.g. for screenshots. It never downloads or sends anything.
const PREVIEW = { consent: "downloadable", downloading: "downloading", locked: "unavailable" }[
  new URLSearchParams(location.search).get("preview")] || null;

// The custom instruction is protected together with the text so both share one set of placeholders.
// SEP joins them into one document for masking; spans can never contain it.
const SEP = "\n\n\u2042\u2042\u2042\n\n";
const nameCache = new Map(); // part of the document -> on-device result, so editing one part never re-exposes the other

const S = {
  text: "", task: "", taskMode: "preset", verb: "Rewrite politely", doc: SEP, maskedTask: "",
  rule: [], model: [], repair: [], user: [],
  groups: [], custom: [], noRestore: new Set(),
  revealed: new Set(),
  device: "checking", warm: false, progress: null,
  names: { state: "idle", ms: null, count: 0, fixes: [], error: null },
  seq: 0, masked: "", map: new Map(), byText: new Map(),
  asking: false,
  confirmed: false, // the user's explicit "I hid it myself" when Cloak could not check everything
};

// Text the on-device check could not read (non-English letters) that is still visible to the cloud.
function visibleForeign() {
  return unsupportedRuns(S.masked + "\n" + (S.taskMode === "custom" ? S.maskedTask : ""));
}
// Sending needs an explicit confirmation whenever Cloak could not check everything itself.
function needsConfirm() {
  if (visibleForeign().length) return "foreign";
  if (S.names.state === "error") return "error";
  return null;
}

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
function allSpans() { return [...S.custom, ...S.rule, ...S.model, ...S.repair, ...S.user]; }
function recompute() {
  const spans = allSpans().filter((s) => !S.revealed.has(s.text) && !s.text.includes("\u2042"));
  const { masked, map, noRestore } = mask(S.doc, spans);
  S.noRestore = noRestore;
  const i = masked.indexOf(SEP);
  S.splitError = i < 0; // cannot happen unless a span crossed the separator; then nothing may be sent
  S.masked = i < 0 ? "" : masked.slice(0, i);
  S.maskedTask = i < 0 ? "" : masked.slice(i + SEP.length);
  S.map = map;
  S.byText = new Map();
  for (const s of allSpans()) if (!S.byText.has(s.text) || s.by === "you") S.byText.set(s.text, s.by);
  render();
}

// ---------- rendering ----------
function renderPreview() {
  const box = $("preview");
  if (!S.text.trim()) {
    box.replaceChildren();
    box.classList.add("empty");
    box.textContent = "Paste text above to see the private version.";
  } else {
    box.classList.remove("empty");
    renderMasked(box, S.masked);
  }
  renderMasked($("taskpreview"), S.taskMode === "custom" ? S.maskedTask : "");
}

// Placeholders plus the user's replacement words currently in use (longest first, whole words).
function tokenRe() {
  const labels = [...S.map.keys()].filter((k) => !isTypePh(k)).sort((a, b) => b.length - a.length);
  const lab = labels.map((l) => `${/^[A-Za-z0-9]/.test(l) ? "(?<![A-Za-z0-9])" : ""}${escapeRe(l)}${/[A-Za-z0-9]$/.test(l) ? "(?![A-Za-z0-9])" : ""}`);
  return new RegExp([PH.source, ...lab].join("|"), "g");
}

function visibleSuggestions() {
  return [...new Set([...suggestions(S.masked), ...(S.taskMode === "custom" ? suggestions(S.maskedTask) : [])])]
    .filter((t) => !S.revealed.has(t));
}

function renderMasked(box, maskedPart) {
  box.replaceChildren();
  const revealed = [...S.revealed].filter((t) => occursIn(maskedPart, t));
  const sugg = suggestions(maskedPart).filter((t) => !S.revealed.has(t));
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
  for (const m of maskedPart.matchAll(tokenRe())) {
    box.append(...plain(maskedPart.slice(last, m.index)));
    const original = S.map.get(m[0]);
    if (isTypePh(m[0])) {
      const by = S.byText.get(original) || "rule";
      box.append(el("button", {
        class: "ph", dataset: { by },
        title: `Hidden: "${original}" — found by ${BY_LABEL[by]}. Click to show it to the cloud instead.`,
        onclick: () => { S.revealed.add(original); recompute(); },
      }, m[0]));
    } else {
      const variants = [...new Set(S.custom.filter((c) => c.label === m[0]).map((c) => c.text))];
      box.append(el("button", {
        class: "ph custom", dataset: { by: "custom" },
        title: `Your rule: "${variants.join('", "')}" → "${m[0]}". Click to send the real word instead.`,
        onclick: () => { for (const v of variants) S.revealed.add(v); recompute(); },
      }, m[0]));
    }
    last = m.index + m[0].length;
  }
  box.append(...plain(maskedPart.slice(last)));
}

function check(cls, ...kids) { return el("li", { class: cls }, el("span", {}, ...kids)); }

function renderChecks() {
  const ul = $("checks");
  ul.replaceChildren();
  if (!S.text.trim()) return;
  const ruleN = new Set(S.rule.filter((s) => !S.revealed.has(s.text)).map((s) => s.text)).size;
  const taskHidden = S.taskMode === "custom" ? (S.maskedTask.match(PH) || []).length : 0;
  ul.append(check("ok", el("b", {}, "Rules: "), `${ruleN} email, phone, money, account or ID value${ruleN === 1 ? "" : "s"} hidden instantly.`));

  const n = S.names;
  if (n.state === "running" || n.state === "waiting") {
    ul.append(check("busy", el("b", {}, "On-device AI: "), S.warm ? "checking for names…" : "loading into memory (first time can take ~30 s), then checking for names…"));
  } else if (n.state === "done") {
    const scope = visibleForeign().length ? " (English parts only)" : "";
    ul.append(check(scope ? "warn" : "ok", el("b", {}, "On-device AI: "), `${n.count} name${n.count === 1 ? "" : "s"}, compan${n.count === 1 ? "y" : "ies"} or address${n.count === 1 ? "" : "es"} hidden in ${(n.ms / 1000).toFixed(1)} s${scope}. Your text never left this computer.`));
    for (const f of n.fixes) ul.append(check("warn", el("b", {}, "Fixed: "), `the model misread a name as "${f.from}", so "${f.to}" was hidden too.`));
  } else if (n.state === "skipped") {
    ul.append(check("bad", el("b", {}, "On-device AI: "), deviceText(S.device) + " Names were NOT checked automatically — read the preview and click any name to hide it."));
  } else if (n.state === "error") {
    ul.append(check("bad", el("b", {}, "On-device AI: "), `failed (${n.error}). Names were NOT checked — review the preview before sending.`));
  }

  const ruleHits = S.custom.filter((c) => !S.revealed.has(c.text));
  if (ruleHits.length) {
    const labels = [...new Set(ruleHits.map((c) => c.label))];
    ul.append(check("ok", el("b", {}, "Your rules: "), `${new Set(ruleHits.map((c) => c.text.toLowerCase())).size} word${ruleHits.length === 1 ? "" : "s"} replaced with ${labels.map((l) => `"${l}"`).join(", ")}.`));
    const clash = labels.filter((l) => occursIn(S.doc, l));
    if (clash.length) ul.append(check("warn", el("b", {}, "Rule warning: "), `${clash.map((l) => `"${l}"`).join(", ")} already appear${clash.length === 1 ? "s" : ""} in your text, so the answer can't tell them apart. Pick a more unusual replacement word.`));
  }
  const foreign = visibleForeign();
  if (foreign.length) {
    const shown = foreign.slice(0, 4).map((f) => `“${f}”`).join(", ") + (foreign.length > 4 ? ` and ${foreign.length - 4} more` : "");
    ul.append(check("bad", el("b", {}, "Not English: "),
      `Cloak can only find names in English, so it can't check ${shown}. Add every private word there to Your rules (or select it and press Hide selected text).`,
      el("button", { class: "ghost", onclick: openRulesWith }, "Open Your rules")));
  }
  if (taskHidden) ul.append(check("ok", el("b", {}, "Your instruction: "), `${taskHidden} private value${taskHidden === 1 ? "" : "s"} hidden there too.`));
  const sugg = visibleSuggestions();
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
  const hasText = !!S.text.trim(), hasTask = !!S.task.trim();
  const waiting = n === "running" || n === "waiting";
  const confirm = hasText && !waiting ? needsConfirm() : null;
  $("confirmwrap").hidden = !confirm;
  $("confirm").checked = S.confirmed;
  $("confirmtext").textContent = confirm === "foreign"
    ? "Cloak could not check the non-English text. I have hidden every private word in it myself."
    : "The on-device check failed. I have checked the preview myself and hidden every private word.";
  btn.disabled = S.asking || !hasText || !hasTask || waiting || !navigator.onLine || S.splitError || (confirm && !S.confirmed);
  const visible = visibleSuggestions().length;
  const unchecked = n === "skipped" || n === "error";
  const action = S.taskMode === "custom" ? "Ask cloud Gemini" : `${S.verb} with cloud Gemini`;
  btn.textContent = S.asking ? "Asking cloud Gemini…" : waiting ? "Waiting for the name check…"
    : !hasTask ? "Type an instruction above"
    : unchecked && visible ? `${action} anyway (${visible} possible name${visible === 1 ? "" : "s"} visible)` : action;
  note.className = "fine center";
  if (!hasText) note.textContent = "";
  else if (!navigator.onLine) note.textContent = "You're offline. Connect to ask the cloud.";
  else if (n === "skipped" || n === "error" || confirm === "foreign") { note.textContent = "Cloak could not check everything. Review the preview before sending."; note.className = "fine center warn"; }
  else note.textContent = `Only step 2 and the instruction are sent — ${S.map.size} value${S.map.size === 1 ? "" : "s"} replaced. The answer is restored here.`;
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
function docParts() {
  return [S.text, S.taskMode === "custom" ? S.task : ""].filter((p) => p.trim());
}

function applyCache() {
  S.model = [];
  S.repair = [];
  let pending = 0, ms = 0;
  const fixes = [];
  for (const part of docParts()) {
    const c = nameCache.get(part);
    if (!c) { pending++; continue; }
    S.model.push(...c.ok);
    S.repair.push(...c.repaired);
    fixes.push(...c.fixes);
    ms += c.ms;
  }
  return { pending, fixes, ms };
}

function namesDone(fixes, ms) {
  return { state: "done", ms, count: new Set([...S.model, ...S.repair].map((s) => s.text)).size, fixes, error: null };
}

let debounce;
function onInputChange() {
  S.text = $("text").value;
  if (S.taskMode === "custom") S.task = $("task").value;
  S.seq++;
  S.confirmed = false;
  S.doc = S.text + SEP + (S.taskMode === "custom" ? S.task : ""); // text first, so placeholders number in reading order
  S.custom = customSpans(S.doc, S.groups);
  S.rule = ruleSpans(S.doc);
  S.user = S.user.filter((s) => occursIn(S.doc, s.text));
  S.revealed = new Set([...S.revealed].filter((t) => occursIn(S.doc, t)));
  $("result").hidden = true;
  clearTimeout(debounce);
  const { pending, fixes, ms } = applyCache();
  if (!S.text.trim()) S.names = { state: "idle", ms: null, count: 0, fixes: [], error: null };
  else if (S.device !== "available") S.names = { state: "skipped", ms: null, count: 0, fixes: [], error: null };
  else if (pending) { S.names = { ...S.names, state: "waiting" }; debounce = setTimeout(runNames, 600); }
  else S.names = namesDone(fixes, ms);
  recompute();
}

async function runNames() {
  const seq = S.seq;
  S.names = { ...S.names, state: "running" };
  render();
  try {
    for (const part of docParts()) {
      if (nameCache.has(part)) continue;
      const r = await AI.findNames(part);
      const g = groundSpans(part, parseNameList(r.raw));
      const repaired = [], fixes = [];
      for (const inv of g.invented) {
        for (const a of repairNearMisses(part, [inv]).filter((x) => !g.ok.some((o) => o.text === x.text))) {
          repaired.push(a);
          fixes.push({ from: inv.text, to: a.text });
        }
      }
      nameCache.set(part, { ok: g.ok.map((x) => ({ ...x, by: "model" })), repaired, fixes, ms: r.ms });
      if (nameCache.size > 30) nameCache.delete(nameCache.keys().next().value);
      S.warm = true;
      if (seq !== S.seq) return; // input changed; the newer check reuses this cached result
    }
  } catch (e) {
    if (seq !== S.seq) return;
    S.names = { state: "error", ms: null, count: 0, fixes: [], error: e?.code || e?.message || "unknown error" };
    recompute();
    return;
  }
  if (seq !== S.seq) return;
  const { fixes, ms } = applyCache();
  S.names = namesDone(fixes, ms);
  recompute();
}

// ---------- cloud ----------
async function ask() {
  if (S.splitError) return;
  const masked = S.masked, map = new Map(S.map), noRestore = new Set(S.noRestore);
  const task = (S.taskMode === "custom" ? S.maskedTask : S.task).trim();
  S.asking = true;
  renderAsk();
  try {
    const r = await AI.askCloud(task, masked);
    const answer = $("answer");
    answer.replaceChildren();
    let last = 0;
    const labels = [...map.keys()].filter((k) => !isTypePh(k) && !noRestore.has(k)).sort((a, b) => b.length - a.length);
    const tolerant = new RegExp([`\\[\\s*(${TYPES.join("|")})_(\\d+)\\s*\\]|\\b(${TYPES.join("|")})_(\\d+)\\b`,
      ...labels.map((l) => `(?<![A-Za-z0-9])${escapeRe(l)}(?![A-Za-z0-9])`)].join("|"), "gi");
    for (const m of r.text.matchAll(tolerant)) {
      answer.append(r.text.slice(last, m.index));
      let key = null;
      if (m[1] || m[3]) key = `[${(m[1] || m[3]).toUpperCase()}_${m[2] || m[4]}]`;
      else if (labels.includes(m[0])) key = m[0]; // user words restore only on an exact match, same as Copy (unmask)
      const orig = key ? map.get(key) : null;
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
      await navigator.clipboard.writeText(unmask(r.text, map, noRestore));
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
  if (S.device === "available" && S.text.trim() && S.names.state === "skipped") onInputChange();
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

// ---------- user rules (saved in chrome.storage.local, never sent anywhere) ----------
const store = globalThis.chrome?.storage?.local;
let saveTimer;
function saveRules() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => store?.set({ rules: S.groups }), 300);
}
function splitWords(v) { return v.split(/[,\n]/).map((w) => w.trim()).filter(Boolean); }
function ruleProblem(g) {
  if (!g.replace.trim() && !g.words.length) return "";
  if (!g.replace.trim()) return "Type the word the cloud should see instead.";
  if (/\[\s*[A-Za-z]+_\d+\s*\]/.test(g.replace)) return "Pick a replacement that doesn't look like [PERSON_1].";
  if (!g.words.filter((w) => w.length >= 2).length) return "Add at least one word (2+ characters) to replace.";
  if (g.words.some((w) => w.toLowerCase() === g.replace.trim().toLowerCase())) return "The replacement can't be one of the words it replaces.";
  return "";
}
function renderRules() {
  const valid = validGroups(S.groups).length;
  $("rulesbtn").textContent = valid ? `Your rules (${valid})` : "Your rules";
  const list = $("rulelist");
  list.replaceChildren();
  S.groups.forEach((g, i) => {
    const err = el("p", { class: "fine warn r-err" }, ruleProblem(g));
    const update = () => { err.textContent = ruleProblem(g); $("rulesbtn").textContent = validGroups(S.groups).length ? `Your rules (${validGroups(S.groups).length})` : "Your rules"; saveRules(); onInputChange(); };
    list.append(el("div", { class: "rule" },
      el("label", {}, "Replace with",
        el("input", { type: "text", class: "r-replace", value: g.replace, placeholder: "e.g. Client A", "aria-label": "Replacement word",
          oninput: (e) => { g.replace = e.target.value; update(); } })),
      el("label", {}, "These words (comma or one per line)",
        el("textarea", { class: "r-words", rows: "2", placeholder: "e.g. Acme Corp, Acme, ACME Inc.", "aria-label": "Words to replace",
          oninput: (e) => { g.words = splitWords(e.target.value); update(); } }, g.words.join(", "))),
      el("div", { class: "row" },
        el("label", { class: "r-restore" },
          el("input", { type: "checkbox", ...(g.restore !== false ? { checked: "" } : {}),
            onchange: (e) => { g.restore = e.target.checked; update(); } }),
          "Put the real word back in the answer"),
        el("button", { class: "ghost small r-del", onclick: () => { S.groups.splice(i, 1); saveRules(); renderRules(); onInputChange(); } }, "Delete")),
      err));
  });
  if (!S.groups.length) list.append(el("p", { class: "fine" }, "No rules yet. Example: replace “Acme Corp, Acme” with “Client A”."));
}
function openRulesWith() {
  $("rules").hidden = false;
  $("rulesbtn").setAttribute("aria-expanded", "true");
  const word = visibleForeign()[0] || "";
  S.groups.push({ replace: "", words: word ? [word] : [], restore: true });
  renderRules();
  saveRules();
  $("rulelist").querySelectorAll(".r-replace")[S.groups.length - 1]?.focus();
}
$("rulesbtn").addEventListener("click", () => {
  const open = $("rules").hidden;
  $("rules").hidden = !open;
  $("rulesbtn").setAttribute("aria-expanded", String(open));
});
$("addrule").addEventListener("click", () => {
  S.groups.push({ replace: "", words: [], restore: true });
  renderRules();
  $("rulelist").querySelectorAll(".r-replace")[S.groups.length - 1]?.focus();
});
async function loadRules() {
  try { S.groups = (await store?.get("rules"))?.rules || []; } catch { S.groups = []; }
  renderRules();
  onInputChange();
}

// ---------- wiring ----------
$("text").addEventListener("input", onInputChange);
$("task").addEventListener("input", onInputChange);
function choose(btn) {
  for (const b of $("presets").querySelectorAll("button")) b.setAttribute("aria-checked", String(b === btn));
  S.verb = btn.dataset.verb;
  const custom = btn.dataset.task === "custom";
  S.taskMode = custom ? "custom" : "preset";
  S.task = custom ? $("task").value : btn.dataset.task;
  $("customwrap").hidden = !custom;
  if (custom) $("task").focus();
  onInputChange();
}
$("presets").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) choose(b); });
$("ask").addEventListener("click", ask);
$("confirm").addEventListener("change", (e) => { S.confirmed = e.target.checked; renderAsk(); });
document.addEventListener("selectionchange", () => {
  const sel = document.getSelection();
  const inPreview = sel && !sel.isCollapsed && ($("preview").contains(sel.anchorNode) || $("taskpreview").contains(sel.anchorNode));
  const t = inPreview ? sel.toString().trim() : "";
  $("hidesel").disabled = !(t.length >= 2 && !/\[[A-Z]+_\d+\]/.test(t) && occursIn(S.doc, t));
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
choose($("presets").querySelector("button"));
if (PREVIEW) {
  S.device = PREVIEW;
  S.progress = PREVIEW === "downloading" ? 0.42 : null;
  render();
} else {
  render();
  refreshDevice();
}
loadRules();
