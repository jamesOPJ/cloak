import * as AI from "./ai.js";
import * as H from "./history.js";
import { readFile, FileReadError } from "./fileread.js";
import { appendText, fileKind } from "./filetext.js";
import { buildRecord, disclosure, recordHtml } from "./record.js";
import {
  ruleSpans, groundSpans, parseNameList, repairNearMisses, mask, unmask, droppedPlaceholders,
  suggestions, occursIn, guessType, TYPES, customSpans, validGroups, unsupportedRuns, userType,
  unreadableNameAnswer, caseVariants, sensitiveRestored, parseClueList, clueCandidates, unreadableClueAnswer, cleanInput,
  alignedRows, nameParts, isGeneric, wordDiff, describeDropped, alignRows,
  parseTopicList, groundTopics, topicRuleSpans, uncoveredIn, describeTypes, TOPIC_TYPES,
  listSpans, validLists, parseTable, looksLikeHeader, nameColumn, cleanEntries, codeName, nameClusters, LIST_KINDS, inlineDiff, mergeTopics,
} from "./redact.js";

const $ = (id) => document.getElementById(id);
const PH = new RegExp(`\\[(${TYPES.join("|")})_(\\d+)\\]`, "g");
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const BY_LABEL = { rule: "a fixed rule", model: "on-device AI", repair: "on-device AI (misread name, fixed)", you: "you", custom: "your rule",
  topic: "you (sensitive topic found on this computer)", list: "your list", check: "you (from To check)" };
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
  text: "", task: "", revise: "", taskMode: "custom", doc: SEP + SEP, maskedTask: "", maskedRevise: "", saved: [],
  conv: null, // { key, original, masked, versions: [{ raw, map, noRestore, sent, ms, source }], cur } // no built-in instructions: the user writes (and can save) their own
  rule: [], model: [], repair: [], user: [],
  instrOk: new Set(), instrFailAck: null, instrErr: null, // messages sent as written after their check failed (author read them)
  clues: [], clueState: "idle", clueFor: null, clueMs: 0, clueError: null, // indirect clues, checked on this computer on request (clueFor = the hidden text checked)
  groups: [], custom: [], noRestore: new Set(),
  revealed: new Set(),
  device: "checking", warm: false, progress: null,
  names: { state: "idle", ms: null, count: 0, fixes: [], error: null },
  seq: 0, masked: "", map: new Map(), byText: new Map(),
  asking: false,
  confirmed: false, // the user's explicit "I hid it myself" when Cloak could not check everything
  // sensitive topics (health, legal, unannounced deals, personal beliefs): offered for hiding, the user decides
  topicRule: [], topicModel: [], topicError: null, topicsKept: new Set(),
  lists: [], list: [], // imported lists (saved) and the spans they produce in the current text
  editing: null,   // { start, end } of the row being edited in place, or null
  checked: new Map(), // "To check" decisions for this text: text -> { kind, type, why, decision: "hidden" | "kept" }
  checkFolded: false,
  fresh: null,     // { from, at }: text from this position just came from a file (its rows light up for a moment)
  textOpen: true,  // step 1's big text box is shown (always when empty; folds away once there is text)
};

// Text the on-device check could not read (non-English letters) that is still visible to the cloud.
function visibleForeign() {
  return unsupportedRuns([S.masked, S.maskedTask, S.maskedRevise].join("\n"));
}
// Sending needs an explicit confirmation whenever Cloak could not check everything itself.
function needsConfirm() {
  if (visibleForeign().length) return "foreign";
  if (S.names.state === "error") return "error";
  return null;
}

// Sensitive-topic phrases that are still (partly) visible to the cloud and that the user has not chosen to keep.
function allTopics() {
  return mergeTopics([...S.topicModel, ...S.topicRule].filter((t) => occursIn(S.doc, t.text)));
}
function visibleTopics() {
  return allTopics().filter((t) => !S.topicsKept.has(t.text) && !S.revealed.has(t.text) && uncoveredIn(S.doc, t.text, S.pieces || []));
}
function hideTopics() {
  for (const t of visibleTopics()) S.user.push({ text: t.text, type: t.type, by: "topic" });
  recompute();
}
function keepTopics() {
  for (const t of visibleTopics()) S.topicsKept.add(t.text);
  render();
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
function allSpans() { return [...S.custom, ...S.list, ...S.rule, ...S.model, ...S.repair, ...S.user]; }
function recompute() {
  const spans0 = allSpans().filter((s) => !S.revealed.has(s.text) && !s.text.includes("\u2042"));
  // "Mark" in a reply and "Mark Ellison" in the text are one person: the same placeholder, so the cloud does not take
  // them for two people (Mac recording 11-25: "a reply from Daniel to Mark" got two new placeholders). Only when the
  // word belongs to a single full name ("Lin" in Sarah Lin and Tom Lin keeps its own).
  const full = [...new Set(spans0.filter((x) => x.type === "PERSON" && !x.sameAs && !x.label && /\s/.test(x.text.trim())).map((x) => x.text))];
  const spans = spans0.map((x) => {
    if (x.type !== "PERSON" || x.sameAs || x.label || /\s/.test(x.text.trim())) return x;
    const owners = full.filter((f) => f.split(/\s+/).includes(x.text));
    return owners.length === 1 ? { ...x, sameAs: owners[0] } : x;
  });
  // inside a conversation, values keep the placeholder they were sent with (new ones get the next number)
  const { masked, map, noRestore, pieces, assign } = mask(S.doc, spans, S.conv && convFresh() ? S.conv.assign : null);
  S.assign = assign;
  S.noRestore = noRestore;
  S.pieces = pieces;
  const parts = masked.split(SEP);
  S.splitError = parts.length !== 3 + histParts().length; // cannot happen unless a span crossed a separator; then nothing may be sent
  [S.masked, S.maskedTask, S.maskedRevise] = S.splitError ? ["", "", ""] : [parts[0], parts[1], parts[parts.length - 1]];
  S.map = map;
  S.byText = new Map();
  for (const s of allSpans()) if (!S.byText.has(s.text) || s.by === "you") S.byText.set(s.text, s.by);
  render();
}

// ---------- step 1 folds away; the text is edited in place in the comparison ----------
// Chat layout (Mac test 11-24: "everyday AI is one box"): the text box is the first message, with its instruction in
// it; once the conversation starts, the same place holds the reply box. The old four steps' logic is unchanged.
const chatting = () => !!S.conv && convFresh();
function renderTextStep() {
  $("text").hidden = chatting();
  $("textbar").hidden = true;
}
function renderChat() {
  const chat = chatting(), has = !!S.text.trim();
  document.body.classList.toggle("chatting", chat);
  $("intro").hidden = chat;
  $("result").hidden = !chat;
  for (const id of ["revise", "revisebtn", "revisenote"]) $(id).hidden = !chat;
  for (const id of ["ask", "filehint", "asknote"]) $(id).hidden = chat; // the file button stays: during a chat a file goes into the reply
  $("firstbox").hidden = chat || !has;
  if (chat || !has) $("cmpwrap").hidden = true;
  $("textpreview").hidden = !$("cmpwrap").hidden; // the table takes the preview's place, inside the same box
  $("cmptoggle").textContent = $("cmpwrap").hidden ? "Compare sentence by sentence" : "Back to the preview";
  $("cmptoggle").setAttribute("aria-expanded", String(!$("cmpwrap").hidden));
  const n = S.names.state, cb = $("cluebtn");
  cb.hidden = !has || S.device !== "available";
  cb.disabled = S.clueState === "running" || n === "running" || n === "waiting" || !S.masked.trim();
  cb.textContent = S.clueState === "running" ? "Checking for indirect clues…"
    : S.clueState === "done" && S.clueFor === S.masked ? "Check for indirect clues again" : "Check for indirect clues";
}
// The status line of "What the cloud will see" for the first message: still checking (the preview is not final),
// could not be checked, or checked, with what was hidden and what is still visible.
function textStatus() {
  const line = $("textstatus"), box = $("firstbox"), n = S.names;
  if (!S.text.trim()) { line.textContent = ""; return; }
  const m = S.masked;
  const hidden = [...new Set([...(m.match(PH) || []), ...[...S.map.keys()].filter((k) => !isTypePh(k) && occursIn(m, k))])];
  const hid = hidden.length ? `${hidden.length} hidden (${describeDropped(hidden)})` : "nothing to hide";
  const many = (k, one, more) => `${k} ${k === 1 ? one : more}`;
  const names = suggestions(m).filter((t) => !S.revealed.has(t)).length, topics = visibleTopics().filter((t) => occursIn(m, t.text)).length;
  const clues = S.clueFor === m ? visibleClues().length : 0, foreign = visibleForeign().length;
  const visible = [names && `${many(names, "possible name", "possible names")} still visible (yellow)`,
    topics && `${many(topics, "sensitive detail", "sensitive details")} still visible (purple, click to hide)`,
    clues && `${many(clues, "indirect clue", "indirect clues")} still visible (dotted)`,
    foreign && `${many(foreign, "part", "parts")} not in English (red): hide or confirm`].filter(Boolean);
  const busy = n.state === "running" || n.state === "waiting";
  const part = n.total > 1 ? ` part ${Math.min((n.done || 0) + 1, n.total)} of ${n.total} ·` : "";
  let [cls, text] = busy ? ["busy", `Checking for names on this computer…${part} ${hid} so far, not final yet`]
    : n.state === "error" ? ["bad", `⚠ Could not be checked for names. Read it yourself and tick the box below before sending${answered(n.said)}`]
    : n.state !== "done" ? ["bad", "⚠ Not checked: Gemini Nano is not ready"]
    : [visible.length ? "warn" : "ok", `✓ Checked on this computer · ${[hid, ...visible].join(" · ")}`];
  if (S.clueState === "running") text += " · checking for indirect clues…";
  else if (S.clueState === "error" && S.clueFor === m) text += ` · indirect clues: check failed${answered(S.clueSaid)}`;
  else if (S.clueState === "done" && S.clueFor === m && !clues) text += " · no indirect clues left";
  line.className = `outstatus ${cls}`;
  line.textContent = text;
  box.classList.toggle("pending", busy);
  box.classList.toggle("bad", n.state === "error");
}
function setText(value) {
  $("text").value = value;
  autosize();
  onInputChange();
}
// One row at a time becomes a small text box. Enter or clicking elsewhere saves, Esc cancels,
// Shift+Enter adds a line break. Saving rewrites just that part of the text and runs every check again.
function startRowEdit(cell, r) {
  if (S.editing || S.instrBusy) return;
  S.editing = { start: r.start, end: r.end };
  const box = el("textarea", { class: "rowedit", rows: "1", "aria-label": "Edit this sentence" });
  box.value = r.orig;
  const fit = () => { box.style.height = "auto"; box.style.height = `${box.scrollHeight + 4}px`; };
  let done = false;
  const finish = (save) => {
    if (done) return;
    done = true;
    const { start, end } = S.editing;
    S.editing = null;
    if (save && box.value !== r.orig) setText(S.text.slice(0, start) + box.value + S.text.slice(end));
    else render();
  };
  box.addEventListener("input", fit);
  box.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); finish(true); }
    else if (e.key === "Escape") { e.preventDefault(); finish(false); }
  });
  box.addEventListener("blur", () => finish(true));
  cell.classList.add("editing");
  cell.replaceChildren(box, el("span", { class: "rowhint" }, "Enter to save · Esc to cancel · Shift+Enter for a new line"));
  fit();
  box.focus();
  box.setSelectionRange(box.value.length, box.value.length);
}

// ---------- the side panel: what is left to check, then everything hidden, by kind ----------
const GROUPS = [["PERSON", "People"], ["ORG", "Companies"], ["PROJECT", "Projects"], ["ADDRESS", "Addresses"], ["EMAIL", "Emails"],
  ["PHONE", "Phone numbers"], ["MONEY", "Money"], ["ACCOUNT", "Accounts and cards"], ["ID", "ID numbers"], ["DOB", "Dates of birth"],
  ["SECRET", "Passwords and keys"], ["USER", "Usernames"], ["HOST", "Servers"], ["HEALTH", "Health"], ["LEGAL", "Legal"],
  ["DEAL", "Business deals"], ["PRIVATE", "Personal"], ["HIDDEN", "Other"], ["CUSTOM", "Your words"]];
const SOURCE = { rule: "rule", model: "on-device AI", repair: "on-device AI", you: "you", custom: "your rule", list: "your list", topic: "you", check: "you" };
function toCheck() {
  const out = [];
  for (const t of visibleTopics()) out.push({ text: t.text, kind: "topic", type: t.type, why: `sensitive: ${describeTypes([t.type]).replace(/^1 /, "")}` });
  for (const t of visibleSuggestions()) if (!out.some((o) => o.text === t)) out.push({ text: t, kind: "sug", why: "looks like a name" });
  for (const t of visibleForeign()) out.push({ text: t, kind: "for", why: "not English, so not checked" });
  for (const t of visibleClues()) if (!out.some((o) => o.text === t)) out.push({ text: t, kind: "clue", why: "could still identify someone" });
  const q = $("sidefind").value.trim().toLowerCase();
  return q ? out.filter((x) => x.text.toLowerCase().includes(q)) : out;
}
// Decisions stay listed under To check (marked, with Undo), so the list doubles as a record of what you
// reviewed; they do not move into the kinds below.
function hideChecked(items) {
  for (const it of items) {
    if (it.kind === "topic") S.user.push({ text: it.text, type: it.type, by: "topic" });
    else S.user.push({ text: it.text, type: it.kind === "for" || it.kind === "clue" ? "HIDDEN" : userType(it.text), by: "check" });
    S.checked.set(it.text, { ...it, decision: "hidden" });
  }
  recompute();
}
function keepChecked(items) {
  for (const it of items) {
    if (it.kind === "for") continue; // text Cloak could not read can't be "kept" here (the send step asks for a confirmation)
    if (it.kind === "topic") S.topicsKept.add(it.text);
    else S.revealed.add(it.text); // "you chose to show it": listed under Sent as-is, never flagged again
    S.checked.set(it.text, { ...it, decision: "kept" });
  }
  recompute();
}
function undoChecked(it) {
  if (it.decision === "hidden") S.user = S.user.filter((s) => !(s.text === it.text && (s.by === "check" || s.by === "topic")));
  else { S.topicsKept.delete(it.text); S.revealed.delete(it.text); }
  S.checked.delete(it.text);
  recompute();
}
let jump = { key: "", i: -1 };
// Scroll the comparison to the next place this placeholder (or visible word) appears and outline every copy.
function goTo(key, isPh) {
  document.querySelectorAll(".hl").forEach((n) => n.classList.remove("hl"));
  document.querySelectorAll(".crow.flash").forEach((n) => n.classList.remove("flash")); // only the current jump is lit
  const hits = [];
  // chat layout: only places you can see (the table when it is open, the preview, the conversation, a reply)
  for (const box of [$("rows"), $("textpreview"), $("thread"), $("taskpreview"), $("revisepreview")].filter((x) => x.checkVisibility())) {
    for (const n of box.querySelectorAll(isPh ? ".pv .ph, .ph" : ".sug, .topic, .foreign, .revealed")) {
      if (n.textContent !== key) continue;
      n.classList.add("hl");
      const row = n.closest(".crow") || box;
      if (!hits.includes(row)) hits.push(row);
    }
  }
  if (isPh) for (const m of $("rows").querySelectorAll("mark.was")) if (m.title === `Hidden as ${key}`) m.classList.add("hl");
  if (!hits.length) return 0;
  jump = { key, i: jump.key === key ? (jump.i + 1) % hits.length : 0 };
  const row = hits[jump.i];
  row.scrollIntoView({ block: "center", behavior: "smooth" });
  row.classList.remove("flash");
  void row.offsetWidth; // restart the animation
  row.classList.add("flash");
  return hits.length;
}
function renderSide() {
  const side = $("side");
  side.hidden = false; // always there: Your rules and Lists can be set up before any text
  requestAnimationFrame(placeSide); // the table may have changed height
  if (!S.text.trim()) {
    $("sidesum").textContent = "nothing yet: what Cloak hides appears here as you type";
    $("sidecheck").replaceChildren();
    $("sidegroups").replaceChildren();
    return;
  }
  const n = S.names.state;
  const busy = n === "running" || n === "waiting";
  const items = busy ? [] : toCheck();
  // hidden values: one row per placeholder, with every spelling it covers and how often it appears
  const byPh = new Map();
  for (const [a, b, ph] of S.pieces || []) {
    const g = byPh.get(ph) || { ph, values: new Set(), count: 0, at: a };
    g.values.add(S.doc.slice(a, b));
    g.count++;
    byPh.set(ph, g);
  }
  $("sidesum").replaceChildren(busy ? "checking…" : items.length ? `${byPh.size} hidden · ${items.length} to check`
    : instrFailed() ? el("span", { class: "warn" }, `${byPh.size} hidden · your ${instrWhat()} could not be checked`)
    : el("span", { class: "done" }, `${byPh.size} hidden · nothing left to check`));
  const ck = $("sidecheck");
  ck.replaceChildren();
  const q0 = $("sidefind").value.trim().toLowerCase(), mode0 = $("sidesort").value;
  const done = busy ? [] : [...S.checked.values()].filter((d) => occursIn(S.doc, d.text) && (!q0 || d.text.toLowerCase().includes(q0)));
  const phOf = (t) => [...byPh.values()].find((g) => g.values.has(t))?.ph || "";
  if (items.length || done.length) {
    const d = el("details", { class: "sidesec checksec", ...(S.checkFolded ? {} : { open: "" }),
      ontoggle: (e) => { S.checkFolded = !e.target.open; } },
      el("summary", {}, el("span", {}, `To check (${items.length})${done.length ? ` · ${done.length} done` : ""}`),
        items.length ? el("span", { class: "allbtns" },
          el("button", { class: "ghost small", id: "keepallcheck", onclick: (e) => { e.preventDefault(); e.stopPropagation(); keepChecked(items); } }, "Keep all"),
          el("button", { class: "ghost small", id: "hideallcheck", onclick: (e) => { e.preventDefault(); e.stopPropagation(); hideChecked(items); } }, "Hide all")) : null));
    // One list, open and decided together, in a stable order (the panel's sort), so an item never jumps away
    // when you decide on it (it used to drop to the bottom).
    const KIND_ORDER = { topic: 0, sug: 1, for: 2 };
    const posOf = (t) => { const i = S.doc.indexOf(t); return i < 0 ? Infinity : i; };
    const countOf = (t) => S.doc.split(t).length - 1;
    const list = [...items.filter((it) => !S.checked.has(it.text)), ...done];
    const by = { kind: (a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || posOf(a.text) - posOf(b.text),
      order: (a, b) => posOf(a.text) - posOf(b.text), count: (a, b) => countOf(b.text) - countOf(a.text) || posOf(a.text) - posOf(b.text),
      az: (a, b) => a.text.localeCompare(b.text) }[mode0] || ((a, b) => posOf(a.text) - posOf(b.text));
    for (const it of list.sort(by)) {
      if (!it.decision) {
        d.append(el("div", { class: `ckrow k-${it.kind}`, title: "Show where it is", onclick: () => goTo(it.text, false) },
          el("span", { class: "ckt" }, it.text), el("span", { class: "ckwhy" }, it.why),
          el("span", { class: "ckbtns" },
            el("button", { class: "ghost", onclick: (e) => { e.stopPropagation(); hideChecked([it]); } }, "Hide"),
            it.kind === "for" ? null : el("button", { class: "ghost", onclick: (e) => { e.stopPropagation(); keepChecked([it]); } }, "Keep"))));
        continue;
      }
      const ph = it.decision === "hidden" ? phOf(it.text) : "";
      d.append(el("div", { class: `ckrow done ${it.decision}`, title: "Show where it is", onclick: () => (ph ? goTo(ph, true) : goTo(it.text, false)) },
        el("span", { class: "ckt" }, it.text),
        el("span", { class: "ckwhy" }, it.decision === "hidden" ? ["hidden as ", ph ? el("span", { class: "ph" }, ph) : "a placeholder"] : "kept: sent as written"),
        el("span", { class: "ckbtns" }, el("button", { class: "ghost undo", onclick: (e) => { e.stopPropagation(); undoChecked(it); } }, "Undo"))));
    }
    ck.append(d);
  }
  const groups = $("sidegroups");
  const folded = new Set([...groups.querySelectorAll("details:not([open])")].map((d) => d.dataset.type)); // remember what the user folded
  groups.replaceChildren();
  const q = $("sidefind").value.trim().toLowerCase(), mode = $("sidesort").value;
  const fromCheck = (g) => [...g.values].every((v) => S.checked.get(v)?.decision === "hidden"); // listed under To check instead
  const all = [...byPh.values()].filter((g) => !fromCheck(g) && (!q || g.ph.toLowerCase().includes(q) || [...g.values].some((v) => v.toLowerCase().includes(q))));
  const kindOf = (g) => (isTypePh(g.ph) ? g.ph.match(/^\[([A-Z]+)_/)[1] : "CUSTOM");
  const realOf = (g) => S.map.get(g.ph) || [...g.values][0];
  // "By kind": one folding section per kind; the other orders: one flat list
  const sections = mode === "kind"
    ? GROUPS.map(([type, label]) => [type, label, all.filter((g) => kindOf(g) === type).sort((x, y) => x.at - y.at)])
    : [["ALL", `All (${all.length})`, [...all].sort(mode === "count" ? (x, y) => y.count - x.count || x.at - y.at
      : mode === "az" ? (x, y) => realOf(x).localeCompare(realOf(y)) : (x, y) => x.at - y.at)]];
  if (q && !all.length) groups.append(el("p", { class: "fine" }, "Nothing hidden matches."));
  for (const [type, label0, list] of sections) {
    if (!list.length) continue;
    const label = mode === "kind" ? `${label0} (${list.length})` : label0;
    const d = el("details", { class: "sidesec", dataset: { type }, ...(folded.has(type) ? {} : { open: "" }) },
      el("summary", {}, el("span", {}, label)));
    for (const g of list) {
      const real = S.map.get(g.ph) || [...g.values][0];
      const others = [...g.values].filter((v) => v !== real);
      const by = S.byText.get(real) || S.byText.get([...g.values][0]) || "rule";
      d.append(el("div", { class: "srow", title: `Show where ${g.ph} is (${g.count}×)`, onclick: () => goTo(g.ph, true) },
        el("button", { class: `ph${isTypePh(g.ph) ? "" : " custom"}`, dataset: { by }, title: "See what it hides",
          onclick: (e) => { e.stopPropagation(); openReveal([...g.values], g.ph, by, e.target.getBoundingClientRect()); } }, g.ph),
        el("span", { class: "sval" }, real),
        el("span", { class: "smeta" }, `×${g.count} · ${SOURCE[by] || by}`),
        others.length ? el("span", { class: "svar" }, `also: ${others.join(", ")}`) : null));
    }
    groups.append(d);
  }
}

// ---------- side panel: docked on the right, or a floating window you drag anywhere (remembered) ----------
const prefs = (() => { try { return JSON.parse(localStorage.getItem("cloak.ui") || "{}"); } catch { return {}; } })();
const savePrefs = () => { try { localStorage.setItem("cloak.ui", JSON.stringify(prefs)); } catch { /* private window */ } };
function placeSide() {
  const side = $("side"), p = prefs.side || {};
  side.classList.toggle("floating", !!p.floating);
  side.classList.toggle("min", !!p.min);
  side.closest(".cmpgrid")?.classList.toggle("free", !!p.floating);
  $("sidedock").hidden = !p.floating;
  $("sidemin").textContent = p.min ? "+" : "–";
  $("sidemin").title = p.min ? "Open the panel" : "Fold the panel";
  side.classList.remove("pinned", "away");
  // Docked on a wide window: a column on the right of the whole page, steps 1 to 4, so a name hidden in a reply
  // shows up in the panel while you write it (Mac test 11-24: it used to stay beside the step 2 table only).
  const docked = !p.floating && !side.hidden && !matchMedia("(max-width: 900px)").matches;
  const sw = Math.round(Math.min(320, Math.max(250, innerWidth * 0.24)));
  document.body.style.setProperty("--sidew", `${sw}px`);
  document.body.classList.toggle("sidedock", docked);
  if (p.floating) {
    const w = Math.min(p.w || 320, innerWidth - 16);
    const top = Math.max(0, Math.min(p.y ?? 70, innerHeight - 40));
    // never taller than what is left below its top edge, or its lower part could not be reached
    const h = Math.max(120, Math.min(p.h || 520, innerHeight - top - 8));
    side.style.cssText = "";
    side.style.width = `${w}px`;
    if (!p.min) side.style.height = `${h}px`;
    side.style.left = `${Math.max(0, Math.min(p.x ?? innerWidth - w - 24, innerWidth - 80))}px`;
    side.style.top = `${top}px`;
  } else if (side.hidden || matchMedia("(max-width: 900px)").matches) {
    side.style.cssText = ""; // narrow window: the panel sits under the table
  } else {
    const m = document.querySelector("main").getBoundingClientRect();
    const top = Math.max(8, document.querySelector("header.top").getBoundingClientRect().bottom + 4);
    side.classList.add("pinned");
    side.style.left = `${m.right + 16}px`;
    side.style.width = `${sw}px`;
    side.style.top = `${top}px`;
    side.style.height = p.min ? "" : `${Math.max(140, innerHeight - top - 12)}px`;
  }
}
let placing = false;
addEventListener("scroll", () => { if (!placing) { placing = true; requestAnimationFrame(() => { placing = false; placeSide(); }); } }, { passive: true });
{
  // Only the "⠿ Move" button drags the panel (asked for after dragging from anywhere still selected text on a
  // real Mac). The button takes the pointer at once, so the drag cannot turn into a text selection.
  let drag = null;
  const side0 = $("side"), grip = $("sidegrip");
  const moveTo = (x, y) => { prefs.side.x = x; prefs.side.y = y; placeSide(); };
  const undock = () => {
    const r = side0.getBoundingClientRect();
    prefs.side = { ...(prefs.side || {}), floating: true, x: r.left, y: r.top, w: (prefs.side?.floating && prefs.side.w) || r.width,
      h: (prefs.side?.floating && prefs.side.h) || Math.min(r.height, innerHeight - 100) };
    return r;
  };
  grip.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const r = undock();
    drag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
    grip.setPointerCapture(e.pointerId);
    document.getSelection()?.removeAllRanges();
    side0.classList.add("dragging");
    placeSide();
  });
  grip.addEventListener("pointermove", (e) => { if (drag) moveTo(e.clientX - drag.dx, e.clientY - drag.dy); });
  const stop = () => { if (!drag) return; drag = null; side0.classList.remove("dragging"); savePrefs(); };
  grip.addEventListener("pointerup", stop);
  grip.addEventListener("pointercancel", stop);
  grip.addEventListener("lostpointercapture", stop);
  // keyboard: arrow keys move it 20 px (Shift: 80 px)
  grip.addEventListener("keydown", (e) => {
    const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!d) return;
    e.preventDefault();
    if (!prefs.side?.floating) undock();
    const step = e.shiftKey ? 80 : 20;
    moveTo(prefs.side.x + d[0] * step, prefs.side.y + d[1] * step);
    savePrefs();
  });
  // resizing from the corner (CSS resize) is remembered too
  new ResizeObserver(() => {
    const side = $("side");
    if (!prefs.side?.floating || prefs.side.min || drag || side.hidden) return;
    const w = Math.round(side.offsetWidth), h = Math.round(side.offsetHeight);
    if (w && h && (w !== prefs.side.w || h !== prefs.side.h)) { prefs.side.w = w; prefs.side.h = h; savePrefs(); }
  }).observe($("side"));
  $("sidemin").addEventListener("click", () => { prefs.side = { ...(prefs.side || {}), min: !prefs.side?.min }; savePrefs(); placeSide(); });
  $("sidedock").addEventListener("click", () => { prefs.side = { ...(prefs.side || {}), floating: false }; savePrefs(); placeSide(); });
  addEventListener("resize", placeSide);
  $("sidefind").addEventListener("input", () => renderSide());
  $("sidesort").value = prefs.sideSort || "kind";
  $("sidesort").addEventListener("change", () => { prefs.sideSort = $("sidesort").value; savePrefs(); renderSide(); });
  placeSide();
}

// ---------- rendering ----------
// Diff-style: one sentence per row, original left, cloud version right, so long texts never drift apart.
function renderPreview() {
  const rows = $("rows");
  if (S.editing) {
    // a row is being edited: leave the table alone so the edit box keeps its text, caret and focus
  } else if (!S.text.trim()) {
    rows.replaceChildren(el("p", { class: "fine empty" }, "Paste your text to see the private version."));
  } else {
    rows.replaceChildren();
    const textPieces = S.pieces.filter(([a]) => a < S.text.length);
    alignedRows(S.text, textPieces).forEach((r, i) => {
      const left = el("div", { class: "orig", tabindex: "0", title: "Click to edit this sentence", dataset: { start: String(r.start), end: String(r.end) },
        onclick: (e) => { if (document.getSelection()?.isCollapsed !== false && !e.target.closest(".rowedit")) startRowEdit(left, r); },
        onkeydown: (e) => { if (e.key === "Enter" && e.target === left) { e.preventDefault(); startRowEdit(left, r); } } },
        ...r.segs.map((g) => (g.ph ? el("mark", { class: "was", title: `Hidden as ${g.ph}` }, g.t) : g.t)));
      const right = el("div", { class: "pv" });
      renderMasked(right, r.masked);
      // rows that just came from a file light up; the delay keeps the fade going when the table is redrawn
      const fresh = S.fresh && r.start >= S.fresh.from && performance.now() - S.fresh.at < 2600;
      rows.append(el("div", { class: `crow${r.para && i ? " para" : ""}${r.orig.trim() ? "" : " blank"}${fresh ? " fresh" : ""}`,
        style: fresh ? `--fd:${-Math.round(performance.now() - S.fresh.at)}ms` : "" },
        el("span", { class: "ln" }, String(i + 1)), left, right));
    });
  }
  renderMasked($("textpreview"), S.masked);
  textStatus();
  renderMasked($("taskpreview"), S.taskMode === "custom" ? S.maskedTask : "");
  $("sentas").hidden = !S.task.trim();
  outStatus($("sentas"), $("taskstatus"), S.task, S.maskedTask, "instruction");
  renderMasked($("revisepreview"), S.maskedRevise);
  $("revsentas").hidden = !S.revise.trim();
  outStatus($("revsentas"), $("revstatus"), S.revise, S.maskedRevise, "message");
  $("savetask").disabled = !S.task.trim() || S.saved.includes(S.task.trim());
}

// The status line of "What the cloud will see" under an instruction or a reply: still checking (the preview is not
// final), could not be checked, or checked, with what was hidden and what is still visible.
function outStatus(box, line, part, masked, what) {
  if (!part.trim()) { line.textContent = ""; return; }
  const failed = instrFailed() && instrUnchecked().includes(part);
  const pending = !failed && !nameCache.has(part) && !S.instrOk.has(part);
  const hidden = [...new Set([...(masked.match(PH) || []), ...[...S.map.keys()].filter((k) => !isTypePh(k) && occursIn(masked, k))])];
  const names = suggestions(masked).filter((t) => !S.revealed.has(t)).length;
  const topics = visibleTopics().filter((t) => occursIn(masked, t.text)).length;
  const visible = [names && `${names} possible name${names === 1 ? "" : "s"} still visible (yellow)`,
    topics && `${topics} sensitive detail${topics === 1 ? "" : "s"} still visible (purple, click to hide)`].filter(Boolean);
  const hid = hidden.length ? `${hidden.length} hidden (${describeDropped(hidden)})` : "nothing to hide";
  const [cls, text] = failed ? ["bad", `⚠ Your ${what} could not be checked for names. Read it yourself before sending${answered(S.instrErr?.said)}`]
    : pending ? ["busy", `Checking your ${what} for names on this computer… ${hid} so far, not final yet`]
    : S.instrOk.has(part) ? ["bad", `Sent as written: the check could not read it. ${hid}`]
    : [visible.length ? "warn" : "ok", `✓ Checked on this computer · ${[hid, ...visible].join(" · ")}`];
  line.className = `outstatus ${cls}`;
  line.textContent = text;
  box.classList.toggle("pending", pending);
  box.classList.toggle("bad", failed);
}

// Placeholders plus the user's replacement words currently in use (longest first, whole words).
function tokenRe() {
  const labels = [...S.map.keys()].filter((k) => !isTypePh(k)).sort((a, b) => b.length - a.length);
  const lab = labels.map((l) => `${/^[A-Za-z0-9]/.test(l) ? "(?<![A-Za-z0-9])" : ""}${escapeRe(l)}${/[A-Za-z0-9]$/.test(l) ? "(?![A-Za-z0-9])" : ""}`);
  return new RegExp([PH.source, ...lab].join("|"), "g");
}

// Indirect clues still visible in what the cloud would get (not hidden, not kept).
function visibleClues() {
  return S.clues.filter((t) => occursIn(S.masked, t) && !S.revealed.has(t));
}
// Gemini Nano reads the hidden version ON THIS COMPUTER and points out details that could still identify someone.
// Deliberately not the cloud: asking the cloud would send the very clues it finds.
async function checkClues() {
  if (S.device !== "available" || S.clueState === "running" || !S.masked.trim()) return;
  const masked = S.masked, t0 = performance.now();
  S.clueState = "running";
  render();
  try {
    const r = await AI.findClues(masked);
    if (S.masked !== masked) { S.clueState = "idle"; render(); return; } // what the cloud would get changed meanwhile: check again
    // every piece of a long text on its own: one refused piece must not hide behind a clue found in another
    // (round-4 audit F047: the merged answer showed "1 found" in green and the refused piece was never checked)
    const pieces = r.answers?.length ? r.answers : [{ raw: r.raw, text: masked }];
    const bad = pieces.find((x) => unreadableClueAnswer(x.raw, x.text));
    if (bad) throw Object.assign(new Error("the on-device AI answered in a way Cloak could not read"), { code: "unreadable answer", said: saidOf(bad.raw) });
    S.clues = clueCandidates(masked, parseClueList(r.raw));
    S.clueMs = Math.round(performance.now() - t0);
    S.clueFor = masked;
    S.clueState = "done";
  } catch (e) {
    S.clueState = "error";
    S.clueError = e?.code || e?.message || "unknown error";
    S.clueSaid = e?.said;
    S.clueFor = masked;
  }
  render();
}

function visibleSuggestions() {
  return [...new Set([...suggestions(S.masked), ...suggestions(S.maskedTask), ...suggestions(S.maskedRevise)])]
    .filter((t) => !S.revealed.has(t));
}

function renderMasked(box, maskedPart) {
  box.replaceChildren();
  const revealed = [...S.revealed].filter((t) => occursIn(maskedPart, t));
  const sugg = suggestions(maskedPart).filter((t) => !S.revealed.has(t));
  const foreign = unsupportedRuns(maskedPart);
  const topics = visibleTopics().filter((t) => occursIn(maskedPart, t.text));
  const topicOf = new Map(topics.map((t) => [t.text, t.type]));
  const clues = visibleClues().filter((t) => occursIn(maskedPart, t));
  const marks = [...revealed.map((t) => ["rev", t]), ...topics.map((t) => ["topic", t.text]), ...sugg.map((t) => ["sug", t]), ...foreign.map((t) => ["for", t]),
    ...clues.map((t) => ["clue", t])]
    .sort((a, b) => b[1].length - a[1].length);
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
      } else if (kind === "topic") {
        const type = topicOf.get(m[0]);
        out.push(el("span", { class: "topic", dataset: { type }, title: `Sensitive (${describeTypes([type]).replace(/^1 /, "")}), still visible. Click to hide it.`,
          onclick: (e) => { if (document.getSelection()?.isCollapsed !== false) openMenu(m[0], e.target.getBoundingClientRect(), rangeOf(e.target), type); } }, m[0]));
      } else if (kind === "clue") {
        out.push(el("span", { class: "clue", title: "Could still identify someone (found on this computer). Click to hide it.",
          onclick: (e) => { if (document.getSelection()?.isCollapsed !== false) openMenu(m[0], e.target.getBoundingClientRect(), rangeOf(e.target)); } }, m[0]));
      } else if (kind === "sug") {
        out.push(el("span", { class: "sug", title: "Looks like a name and is still visible. Click to hide it.",
          onclick: (e) => { if (document.getSelection()?.isCollapsed !== false) openMenu(m[0], e.target.getBoundingClientRect(), rangeOf(e.target)); } }, m[0]));
      } else {
        out.push(el("span", { class: "foreign", title: "Not English, so Cloak couldn't check it. Click to hide it.",
          onclick: (e) => { if (document.getSelection()?.isCollapsed !== false) openMenu(m[0], e.target.getBoundingClientRect(), rangeOf(e.target)); } }, m[0]));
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
        title: `Hidden — found by ${BY_LABEL[by]}. Click to see what it hides.`,
        onclick: (e) => openReveal([original], m[0], by, e.target.getBoundingClientRect()),
      }, m[0]));
    } else {
      const variants = [...new Set(allSpans().filter((c) => c.label === m[0]).map((c) => c.text))];
      const by = S.custom.some((c) => c.label === m[0]) ? "custom" : S.list.some((c) => c.label === m[0]) ? "list" : "you";
      box.append(el("button", {
        class: "ph custom", dataset: { by },
        title: `${{ custom: "Your rule", list: "Your list (same code name every time)", you: "This text only" }[by]}. Click to see what it hides.`,
        onclick: (e) => openReveal(variants, m[0], by, e.target.getBoundingClientRect()),
      }, m[0]));
    }
    last = m.index + m[0].length;
  }
  box.append(...plain(maskedPart.slice(last)));
}

function check(cls, ...kids) { return el("li", { class: cls }, el("span", {}, ...kids)); }

function plural(n, one, many) { return `${n} ${n === 1 ? one : many}`; }

// One short line per check. Counts only; the hidden words themselves are never listed (hover for details).
// The first words of an answer Cloak could not read, shown with "check failed": what Gemini Nano really said.
const saidOf = (raw) => String(raw || "").replace(/\s+/g, " ").trim().slice(0, 120);
const answered = (said) => (said ? ` — Gemini Nano answered: “${said}${said.length >= 120 ? "…" : ""}”` : said === "" ? " — Gemini Nano gave an empty answer" : "");
function renderChecks() {
  const ul = $("checks");
  ul.replaceChildren();
  if (!S.text.trim()) { ul.append(check("idle", "Write or paste a message: Cloak lists here what it found and hid, before anything is sent.")); return; }
  const add = (cls, head, text, title, ...extra) => {
    const li = check(cls, el("b", {}, head + " "), text, ...extra);
    if (title) li.title = title;
    ul.append(li);
  };
  const ruleN = new Set(S.rule.filter((s) => !S.revealed.has(s.text)).map((s) => s.text)).size;
  add("ok", "Rules:", `${ruleN} hidden`, "Emails, phone numbers, money, account and ID numbers, found instantly by fixed rules.");

  const n = S.names, foreign = visibleForeign();
  if (n.state === "running" || n.state === "waiting") {
    if (!S.warm) add("busy", "On-device AI:", "loading into memory — about 30 s the first time after Chrome starts…");
    else {
      const what = n.phase === "topics" ? "checking sensitive topics…" : "checking names…";
      let msg = n.total > 1 ? `${what} part ${Math.min((n.done || 0) + 1, n.total)} of ${n.total}` : what;
      if (n.all > n.total && n.total > 0) msg += ` (${n.all - n.total} unchanged part${n.all - n.total === 1 ? "" : "s"} reused)`;
      const avg = n.phase === "topics" ? S.avgTopicMs : S.avgChunkMs;
      if (avg && n.total > 1) msg += ` · about ${Math.round(avg / 1000)} s each`;
      add("busy", "On-device AI:", msg);
    }
  } else if (n.state === "done") {
    add(foreign.length ? "warn" : "ok", "On-device AI:", `${n.count} hidden · ${(n.ms / 1000).toFixed(1)} s${foreign.length ? " · English parts only" : ""}`,
      "Names, companies and addresses found by Gemini Nano inside Chrome. Your text never left this computer.");
    if (n.fixes.length) add("warn", "Fixed:", plural(n.fixes.length, "misread name", "misread names"),
      n.fixes.map((f) => `"${f.from}" → hid "${f.to}"`).join("\n"));
  } else if (n.state === "error") {
    add("bad", "On-device AI:", `check failed${answered(n.said)} — confirm below before sending`, String(n.error));
  }
  if (instrFailed()) add("bad", `Your ${instrWhat()}:`, `could not be checked for names${answered(S.instrErr?.said)} — read it yourself before sending`,
    String(S.instrErr?.code || S.instrErr?.message || ""));

  const ruleHits = S.custom.filter((c) => !S.revealed.has(c.text));
  if (ruleHits.length) add("ok", "Your rules:", `${new Set(ruleHits.map((c) => c.text.toLowerCase())).size} replaced`);
  // count what really became a placeholder ("Chen" inside "Yi-Wen Chen" is not a separate one)
  const listValues = new Set(S.list.map((c) => c.restoreTo || c.text));
  const listHidden = [...S.map.values()].filter((v) => listValues.has(v)).length;
  if (listHidden) add("ok", "Your lists:", `${listHidden} hidden, each with its own placeholder`);
  for (const g of validGroups(S.groups)) {
    const k = mixedNames(g);
    if (k && g.words.some((w) => occursIn(S.doc, w)))
      add("warn", "Rule warning:", `“${g.replace}” stands for ${k} different ${mixedKind(g)}`, MIXED_HELP,
        el("button", { class: "ghost", onclick: () => ruleToList(S.groups.findIndex((x) => String(x.replace || "").trim() === g.replace)) }, "Make it a list"));
  }
  {
    const inUse = [...new Set(allSpans().filter((c) => c.label && !S.revealed.has(c.text)).map((c) => c.label))];
    const clash = inUse.filter((l) => occursIn(S.doc, l));
    if (clash.length) add("warn", "Rule warning:", "a replacement word already appears in your text",
      `${clash.join(", ")}: the answer can't tell the original and the replacement apart. Pick a more unusual word.`);
  }
  const taskHidden = S.taskMode === "custom" ? (S.maskedTask.match(PH) || []).length : 0;
  if (taskHidden) add("ok", "Your instruction:", `${taskHidden} hidden`);
  if (foreign.length) add("bad", "Not English:", `${plural(foreign.length, "part", "parts")} can't be checked (red)`,
    "Cloak can only find names in English. Click a red part to hide it or add it to your rules.",
    el("button", { class: "ghost", onclick: openRulesWith }, "Open Your rules"));
  if (n.state !== "running" && n.state !== "waiting") {
    const vt = visibleTopics(), all = allTopics();
    const kept = all.filter((t) => S.topicsKept.has(t.text) && uncoveredIn(S.doc, t.text, S.pieces || []) && !S.revealed.has(t.text));
    const list = (ts) => ts.map((t) => `${t.type}: ${t.text}`).join("\n");
    const about = "Health, legal matters, unannounced deals and personal beliefs, found by Gemini Nano on this computer. Nothing is hidden unless you choose.";
    const secs = n.state === "done" && n.topicMs ? ` · ${(n.topicMs / 1000).toFixed(1)} s` : "";
    if (vt.length) add("warn", "Sensitive:", `${describeTypes(vt.map((t) => t.type))} visible (purple)${secs}`, `${list(vt)}\n\n${about}`,
      el("button", { class: "ghost accent", id: "hidetopics", onclick: hideTopics }, "Hide them"),
      el("button", { class: "ghost", id: "keeptopics", onclick: keepTopics }, "Keep"));
    else if (kept.length) add("warn", "Sensitive:", `${kept.length} kept visible (your choice)`, list(kept),
      el("button", { class: "ghost", id: "hidetopics", onclick: () => { kept.forEach((t) => S.topicsKept.delete(t.text)); hideTopics(); } }, "Hide them"));
    else if (S.topicError) add("warn", "Sensitive topics:", "check failed (names were still checked)", String(S.topicError));
    else if (n.state === "done") add("ok", "Sensitive topics:", `${all.length ? `${all.length} hidden` : "none found"}${secs}`, about);
    const sugg = visibleSuggestions();
    add(sugg.length ? "warn" : "ok", "Review:", sugg.length ? `${plural(sugg.length, "possible name", "possible names")} highlighted` : "nothing looks like a name");
    if (n.state === "done" && S.device === "available") {
      const about = "Gemini Nano reads the hidden version on this computer and points out details that could still identify someone: " +
        "a role at a place, a rare event, a small group. Nothing is sent. You decide what to hide under To check.";
      const btn = (label) => el("button", { class: "ghost accent", id: "checkclues", onclick: checkClues }, label);
      const vc = visibleClues(), stale = S.clueFor !== S.masked; // typing the instruction does not make it stale
      if (S.clueState === "running") add("busy", "Indirect clues:", "checking on this computer…", about);
      else if (S.clueState === "error") add("warn", "Indirect clues:", `check failed${answered(S.clueSaid)}`, `${S.clueError}\n\n${about}`, btn("Try again"));
      else if (S.clueState === "done" && !stale)
        add(vc.length ? "warn" : "ok", "Indirect clues:", vc.length ? `${plural(vc.length, "detail", "details")} could still identify someone (To check)` : `none found · ${(S.clueMs / 1000).toFixed(1)} s`, about);
      else add(vc.length ? "warn" : "idle", "Indirect clues:", S.clueState === "done" ? "checked before your last edit" : "not checked", about,
        btn(S.clueState === "done" ? "Check again" : "Check on this computer"));
    }
  }
  if (S.revealed.size) add("warn", "Sent as-is:", `${S.revealed.size} you chose to show`, [...S.revealed].join(", "));
  if (!navigator.onLine) add("bad", "Offline:", "hiding works; sending needs internet");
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
// For anyone who has to wait for the download, or whose computer cannot run Gemini Nano.
const DEMO_VIDEO = "https://youtu.be/LtFT3WnTtVI";
const demoLink = (lead) => el("p", {}, lead, el("a", { href: DEMO_VIDEO, target: "_blank", rel: "noopener" }, "watch the 3-minute demo"), ".");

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
    body.append(el("p", {}, "Cloak opens as soon as the download finishes. You can keep using Chrome in the meantime."),
      demoLink("While you wait, "));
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
    el("p", {}, "Cloak only works when names can be found on your own computer, so it will not send any of your text to the cloud without it."),
    demoLink("To see Cloak working on a computer that can run it, "),
    el("p", {}, "Chrome's built-in AI needs:"),
    el("ul", {},
      el("li", {}, "Desktop Chrome 139 or newer on Windows 10/11, macOS 13+, Linux, or a Chromebook Plus"),
      el("li", {}, "At least 22 GB of free disk space"),
      el("li", {}, "A GPU with more than 4 GB of memory, or 16 GB of RAM and 4 CPU cores"),
      el("li", {}, "An unmetered internet connection for the one-time download")),
    el("p", { class: "fine" }, `Chrome reports: ${S.device === "unsupported" ? "built-in AI is not supported in this browser" : "the model is unavailable on this device"}.`));
}

// Everything that must be true to send what is on screen now. The button uses it, and ask()/sendReply() check it
// again right before sending: the text can change while the instruction is being checked (typing, a dropped
// file, a row edit), and then the new text has not been checked yet.
function notReadyToSend() {
  const n = S.names.state;
  return !S.text.trim() || n === "running" || n === "waiting" || !navigator.onLine || S.splitError || (needsConfirm() && !S.confirmed);
}
const CHANGED = "Your text changed while Cloak was checking it. Press Send again when the check is done.";

function renderAsk() {
  const btn = $("ask"), note = $("asknote");
  const n = S.names.state;
  const hasText = !!S.text.trim(), hasTask = true; // the first message carries its own instruction
  const waiting = n === "running" || n === "waiting";
  const confirm = hasText && !waiting ? needsConfirm() : null;
  $("confirmwrap").hidden = !confirm;
  $("confirm").checked = S.confirmed;
  $("confirmtext").textContent = confirm === "foreign"
    ? "Cloak could not check the non-English text. I have hidden every private word in it myself."
    : "The on-device check failed. I have read “What the cloud will see” myself and accept sending it.";
  btn.disabled = S.asking || S.instrBusy || notReadyToSend();
  const visible = visibleSuggestions().length;
  const unchecked = n === "skipped" || n === "error";
  const action = "Send";
  const names = `${visible} possible name${visible === 1 ? "" : "s"} visible`;
  const gate = sugGate();
  const armed = !S.instrBusy && !S.asking && !waiting && hasTask && instrArmed();
  btn.textContent = S.instrBusy ? "Checking your instruction…" : S.asking ? "Asking cloud Gemini…" : waiting ? "Waiting for the name check…"
    : !hasTask ? "Write an instruction first"
    : armed ? `Send as written (${instrWhat()} not checked)`
    : gate && S.sugAck === gate ? `Send anyway (${names})`
    : gate ? `${action} (${names})`
    : unchecked && visible ? `${action} anyway (${names})`
    : visibleTopics().length ? `${action} (${visibleTopics().length} sensitive detail${visibleTopics().length === 1 ? "" : "s"} visible)` : action;
  note.className = "fine center";
  if (!hasText) note.textContent = "";
  else if (!navigator.onLine) note.textContent = "You're offline. Connect to ask the cloud.";
  else if (n === "skipped" || n === "error" || confirm === "foreign") { note.textContent = "Cloak could not check everything. Review the preview before sending."; note.className = "fine center warn"; }
  else note.textContent = ""; // the status line of "What the cloud will see" says it
  btn.classList.toggle("armed", armed || (!!gate && S.sugAck === gate && !S.instrBusy && !S.asking && !waiting && hasTask));
  if (gate && hasTask && !waiting && !S.instrBusy) {
    note.textContent = S.sugAck === gate
      ? "Press again to send the words that look like names as they are, or hide them in To check first."
      : `${visible === 1 ? "A word that looks like a name is" : `${visible} words that look like names are`} still visible (marked in the preview). Hide ${visible === 1 ? "it" : "them"} in To check, or press again to send ${visible === 1 ? "it" : "them"} as ${visible === 1 ? "it is" : "they are"}.`;
    note.className = "fine center warn";
  }
  if (hasTask && !S.asking && armed && instrUnchecked().includes(S.task)) { note.textContent = instrNote("instruction", armed); note.className = "fine center warn"; }
  if (S.changedNote && hasText) { note.textContent = CHANGED; note.className = "fine center warn"; }
}
// Words that look like names are still visible and the user has not confirmed a failed check: the first press
// on Ask only points at them; pressing again (with the same words visible) sends them as they are.
function sugGate() {
  if (needsConfirm()) return ""; // the confirm box already says "I have hidden every private word myself"
  return visibleSuggestions().join("|");
}

function renderCopy() {
  const n = S.names.state;
  const blocked = !S.text.trim() || n === "running" || n === "waiting" || S.splitError || (needsConfirm() && !S.confirmed);
  $("copyprev").disabled = blocked;
  $("copyprev").title = blocked && S.text.trim() ? "Available when the check is finished (and confirmed, if asked below)." : "Copy exactly what the cloud would receive";
}

function render() {
  for (const id of ["text", "task", "revise"]) $(id).readOnly = !!S.instrBusy;
  renderDevice();
  renderGate();
  renderTextStep();
  renderPreview();
  renderSide();
  renderChecks();
  renderAsk();
  renderCopy();
  renderRevise();
  renderChat();
  $("counts").textContent = S.text.trim() ? `${S.map.size} hidden so far` : "";
}

// ---------- layout: the text box grows with its content and the preview keeps the same height ----------
function autosize() {
  const t = $("text");
  t.style.height = "auto";
  t.style.height = `${Math.max(140, t.scrollHeight + 2)}px`; // capped by CSS max-height, then it scrolls
}
addEventListener("resize", autosize);

// ---------- on-device name check ----------
// The TEXT is checked as you type and sending waits for it. INSTRUCTIONS are checked quietly in the background
// once you pause typing; Ask/Revise only waits for them if pressed before that check finished.
// (Previously every keystroke in an instruction box locked sending behind "Waiting for the name check".)
function docParts() {
  return [S.text, S.task, ...histParts(), S.revise].filter((p) => p.trim());
}
const instrParts = () => [S.task, S.revise].filter((p) => p.trim());

function applyCache() {
  S.model = [];
  S.repair = [];
  S.topicModel = [];
  S.topicError = null;
  let textPending = false, instrPending = false;
  for (const part of docParts()) {
    const c = nameCache.get(part);
    if (!c) { if (part === S.text) textPending = true; else instrPending = true; continue; }
    S.model.push(...c.ok);
    S.repair.push(...c.repaired);
    S.topicModel.push(...c.topics);
    S.topicError ||= c.topicError;
  }
  return { textPending, instrPending };
}

function namesDone() {
  const c = nameCache.get(S.text) || { ok: [], repaired: [], fixes: [], ms: 0 };
  return { state: "done", ms: c.ms, topicMs: c.topicMs || 0, count: new Set([...c.ok, ...c.repaired].filter((s) => !s.sameAs).map((s) => s.text)).size, fixes: c.fixes, error: null };
}

// Check one part on-device (once; concurrent callers share the same promise) and cache the parsed result.
const inflight = new Map();
// kind "message": an instruction or a follow-up. It is asked about as a message first (asked as plain text, a request
// such as "Make it shorter" made Gemini Nano answer "There is no text provided"), then once more the usual way.
function checkPart(part, onProgress, kind = "text") {
  if (nameCache.has(part)) return Promise.resolve();
  if (inflight.has(part)) return inflight.get(part);
  const job = (async () => {
    const unreadable = (x) => (x.answers || []).find((a) => unreadableNameAnswer(a.raw, a.text));
    let r = await (kind === "message" ? AI.findNamesInMessage : AI.findNames)(part, (...a) => onProgress?.("names", ...a));
    if (kind === "message" && unreadable(r)) { const r2 = await AI.findNames(part); if (!unreadable(r2)) r = r2; }
    // A refusal or an answer in another format is not "no names": fail the check so nothing is sent unconfirmed.
    const bad = unreadable(r);
    if (bad) throw Object.assign(new Error("the on-device AI answered in a way Cloak could not read"),
      { code: "unreadable answer", said: String(bad.raw || "").replace(/\s+/g, " ").trim().slice(0, 120) });
    const g0 = groundSpans(part, parseNameList(r.raw));
    const g = { ok: g0.ok.filter((x) => !isGeneric(x.text, x.type)), invented: g0.invented }; // "The Company" is not a company name
    const repaired = [], fixes = [];
    for (const inv of g.invented) {
      for (const a of repairNearMisses(part, [inv]).filter((x) => !g.ok.some((o) => o.text === x.text))) {
        repaired.push(a);
        fixes.push({ from: inv.text, to: a.text });
      }
    }
    const found = [...g.ok.map((x) => ({ ...x, by: "model" })), ...repaired];
    // Then sensitive topics. A failure here never loses the names: the warning just says the topic check failed.
    let topics = [], topicError = null, topicMs = 0;
    try {
      const t = await AI.findTopics(part, (...a) => onProgress?.("topics", ...a));
      topicMs = t.ms;
      topics = groundTopics(part, parseTopicList(t.raw)).map((x) => ({ ...x, by: "model" }));
    } catch (e) { topicError = e?.code || e?.message || "unknown error"; }
    // "Yi-Wen Chen" found -> also hide "Yi-Wen" where it appears alone ("Dear Yi-Wen,")
    nameCache.set(part, { ok: [...found.filter((x) => x.by === "model"), ...nameParts(part, found), ...caseVariants(part, found)], repaired, fixes, ms: r.ms, topics, topicError, topicMs });
    if (nameCache.size > 30) nameCache.delete(nameCache.keys().next().value);
    S.warm = true;
  })().finally(() => inflight.delete(part));
  inflight.set(part, job);
  return job;
}

async function checkInstructions() {
  for (const part of instrParts()) await checkPart(part, null, "message");
  applyCache();
  recompute();
}

let debounce, instrDebounce;
// src === "revise": typing a revision keeps the current answer on screen.
function onInputChange(src) {
  for (const id of ["text", "task", "revise"]) {
    const e = $(id), clean = cleanInput(e.value);
    if (clean === e.value) continue;
    const at = Math.max(0, (e.selectionStart ?? clean.length) - (e.value.length - clean.length));
    e.value = clean; // invisible characters out, accents composed, full-width letters plain (see cleanInput)
    try { if (document.activeElement === e) e.setSelectionRange(at, at); } catch { /* not focusable */ }
  }
  S.text = $("text").value;
  S.task = $("task").value;
  S.revise = $("revise").value;
  S.seq++;
  S.confirmed = false;
  // text first, so placeholders number in reading order; earlier follow-ups stay in, so a name keeps the same
  // placeholder for the whole conversation (Grace Liu is [PERSON_4] in every message, not a different number each time)
  S.doc = [S.text, S.task, ...histParts(), S.revise].join(SEP);
  S.custom = customSpans(S.doc, S.groups);
  S.list = listSpans(S.doc, S.lists);
  S.rule = ruleSpans(S.doc);
  S.user = S.user.filter((s) => occursIn(S.doc, s.text));
  S.revealed = new Set([...S.revealed].filter((t) => occursIn(S.doc, t)));
  for (const t of [...S.checked.keys()]) if (!occursIn(S.doc, t)) S.checked.delete(t);
  S.topicRule = topicRuleSpans(S.doc).map((x) => ({ ...x, by: "rule" }));
  S.topicsKept = new Set([...S.topicsKept].filter((t) => occursIn(S.doc, t)));
  if (src !== "revise") $("result").hidden = true;
  clearTimeout(debounce);
  clearTimeout(instrDebounce);
  const { textPending, instrPending } = applyCache();
  if (!S.text.trim()) S.names = { state: "idle", ms: null, count: 0, fixes: [], error: null };
  else if (S.device !== "available") S.names = { state: "skipped", ms: null, count: 0, fixes: [], error: null };
  else if (textPending) { S.names = { ...S.names, state: "waiting", done: 0, total: 0, all: 0 }; debounce = setTimeout(runNames, 600); }
  else S.names = namesDone();
  if (S.instrErr && S.instrErrFor !== instrParts().join(SEP)) S.instrErr = null; // only a changed instruction clears it
  if (instrPending && S.device === "available") instrDebounce = setTimeout(() => checkInstructions().catch((e) => { S.instrErr = e; S.instrErrFor = instrParts().join(SEP); render(); }), 1200);
  recompute();
}

async function runNames() {
  const seq = S.seq, text = S.text;
  S.names = { ...S.names, state: "running" };
  render();
  try {
    await checkPart(text, (phase, done, total, all, lastMs) => {
      const avgKey = phase === "topics" ? "avgTopicMs" : "avgChunkMs";
      if (lastMs) S[avgKey] = S[avgKey] ? (S[avgKey] + lastMs) / 2 : lastMs;
      if (seq !== S.seq) return;
      S.names = { ...S.names, state: "running", phase, done, total, all };
      renderChecks();
      textStatus();
    }, "message"); // the first message usually starts with what to do ("Rewrite this politely:"): never followed
  } catch (e) {
    if (seq !== S.seq) return;
    S.names = { state: "error", ms: null, count: 0, fixes: [], error: e?.code || e?.message || "unknown error", said: e?.said };
    recompute();
    return;
  }
  if (seq !== S.seq) return; // input changed; the newer check reuses the cached chunks
  applyCache();
  S.names = namesDone();
  recompute();
}

// Before sending: make sure the instructions were checked too (usually already done in the background).
// Parts the author read and chose to send although the on-device check failed (see uncheckedGate).
const instrUnchecked = () => instrParts().filter((p) => !nameCache.has(p) && !S.instrOk.has(p));
async function ensureInstructions() {
  if (!instrUnchecked().length) return true;
  S.instrBusy = true;
  S.instrErr = null;
  render();
  try { await checkInstructions(); } catch (e) { S.instrErr = e; S.instrErrFor = instrParts().join(SEP); }
  S.instrBusy = false;
  render();
  return !instrUnchecked().length;
}
// The check of your instruction or message failed (the on-device AI did not answer in a way Cloak can read).
// No dead end: the first press says so; pressing again sends it as written, and the AI use record counts it.
// Known to have failed (not just "not checked yet"), and armed: the next press sends it as written.
const instrFailed = () => !S.instrBusy && !!S.instrErr && instrUnchecked().length > 0;
const instrArmed = () => S.instrFailAck !== null && S.instrFailAck === instrUnchecked().join(SEP);
const instrWhat = () => (instrUnchecked().includes(S.task) ? "instruction" : "message");
function instrNote(label, armed = true) {
  const said = S.instrErr?.said ? ` (it answered: “${S.instrErr.said}”)` : "";
  return `Your ${label} could not be checked for names on this computer${said}. ` +
    (armed ? "Read it yourself, then press again to send it as written." : "Read it yourself before sending.");
}
function uncheckedGate(where, label) {
  const failed = instrUnchecked(), sig = failed.join(SEP);
  if (S.instrFailAck === sig) {
    failed.forEach((p) => S.instrOk.add(p));
    S.instrFailAck = null;
    return true;
  }
  S.instrFailAck = sig;
  render(); // the button now says "Send as written" in the warning colour
  where.textContent = instrNote(label);
  where.className = where.id === "asknote" ? "fine center warn" : "fine warn";
  return false;
}

// ---------- cloud ----------
// ---------- the conversation (step 4) ----------
// "Ask cloud Gemini" starts it with your instruction and the hidden text; then you reply like in any AI chat.
// Every message is masked on this computer first; the cloud gets the whole conversation, placeholders only,
// and each answer is restored here.
const convFresh = () => S.conv && S.conv.key === S.text + SEP + S.task;
// your earlier follow-ups, in order (part of the masked document so placeholders stay the same)
function histParts() {
  return convFresh() ? S.conv.turns.filter((t) => t.role === "user" && t.kind === "follow").map((t) => t.original) : [];
}

async function sendConversation() {
  S.asking = true;
  S.askT0 = Date.now(); // before the waiting bubble is first drawn (it showed the previous request's seconds)
  S.cloudTry = null;
  renderAsk();
  renderRevise();
  renderThread(true);
  try {
    const turns = S.conv.turns.map((t) => ({ role: t.role, text: t.role === "user" ? t.content : t.raw }));
    // the table this message was sent with: the answer is restored with it even if the text changes meanwhile
    const sent = { map: new Map([...(S.conv.allMap || []), ...S.map]), noRestore: new Set(S.noRestore) };
    S.cloudTry = null;
    // the waiting bubble counts the seconds: a slow Google is visible, not a frozen screen (Mac recording 11-25)
    S.askT0 = Date.now();
    clearInterval(S.askTick);
    S.askTick = setInterval(() => { const b = $("thread").querySelector(".bubble.typing"); if (b) b.textContent = waitingText(); }, 1000);
    const r = await AI.chatCloud(turns, (n, of) => { S.cloudTry = `${n} of ${of}`; S.askT0 = Date.now(); renderThread(true); });
    return { ...r, sent };
  } finally {
    clearInterval(S.askTick);
    S.asking = false;
    renderAsk();
    renderRevise();
  }
}
// What was checked before the first message left (for the AI use record): counts and choices only, no values.
function checksForRecord() {
  const all = allTopics().length, vt = visibleTopics().length, vs = visibleSuggestions().length;
  const out = [
    ["Sensitive topics (health, legal, deals, beliefs)", S.topicError ? "check failed" : all ? `${all} found, ${all - vt} hidden, ${vt} left visible by the author` : "none found"],
    // hiding what the check found changes the hidden version; that is still "checked", not "not checked" (Mac test 11-24)
    ["Indirect clues (details that could identify someone)", S.clueFor === S.masked && S.clueState === "error" ? "check failed"
      : S.clueFor === S.masked && S.clueState === "done" ? `checked on this computer: ${S.clues.length} found, ${visibleClues().length} left visible by the author`
      : S.clueState === "done" && S.clues.length ? `checked on this computer before the last change: ${S.clues.length} found, ${visibleClues().length} still visible in what was sent`
      : "not checked"],
    ["Words that look like names", !vs ? "none left visible" : needsConfirm() ? `${vs} sent as they are (the author confirmed the preview)` : `${vs} sent as they are, after the author pressed Send anyway`],
  ];
  if (needsConfirm() === "error") out.push(["On-device check", "failed; the author checked the preview and confirmed before sending"]);
  if (needsConfirm() === "foreign") out.push(["Non-English text", "could not be checked; the author hid it or confirmed before sending"]);
  return out;
}
const recordMeta = () => ({ version: chrome.runtime.getManifest().version, cloudModel: AI.cloudModelName(), checks: S.conv?.checks || [], asIs: S.conv?.asIs?.size || 0, unchecked: S.conv?.unchecked || 0 });
// Details the author knowingly sent as written: possible names, kept topics and clues, values shown on purpose.
function sentAsIs(masked) {
  return [...visibleSuggestions().filter((t) => occursIn(masked, t)), ...visibleTopics().map((t) => t.text).filter((t) => occursIn(masked, t)),
    ...visibleClues().filter((t) => occursIn(masked, t)), ...[...S.revealed].filter((t) => occursIn(masked, t))];
}

function addAnswer(r, c = S.conv) {
  if (!c) return;
  const prevAi = [...c.turns].reverse().find((t) => t.role === "model");
  // every placeholder used so far in this conversation can be restored, also one no longer in the text
  c.allMap = new Map([...(c.allMap || []), ...(r.sent?.map || S.map)]);
  c.turns.push({ role: "model", at: Date.now(), raw: r.text, map: new Map(c.allMap), noRestore: new Set(r.sent?.noRestore || S.noRestore), ms: r.ms, source: r.source,
    base: prevAi ? unmask(prevAi.raw, prevAi.map, prevAi.noRestore) : c.original, baseName: prevAi ? "the previous answer" : "your text" });
  if (c === S.conv) {
    $("result").hidden = false;
    renderThread();
    // you are at the reply box: bring the new answer's first line into view
    requestAnimationFrame(() => $("thread").lastElementChild?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }
  persistChat(c);
}
// What a chat is saved with: the state when its message was SENT. Text typed or choices made while waiting for the
// answer are not part of it (round-5 audit).
function snapshot(c) {
  c._snap = { original: S.text, user: [...S.user], revealed: new Set(S.revealed), topicsKept: new Set(S.topicsKept), checked: new Map(S.checked),
    names: [S.text, ...histParts()].filter((p) => nameCache.has(p)).map((p) => [p, nameCache.get(p)]) };
}
// Saving and deleting are decided across tabs: the switch and "Delete all" live in their own keys (another tab's
// settings can't overwrite them), and a chat deleted anywhere is never written back (round-5 audit: a second tab
// still showing it saved it again, real values included, on its next answer).
const shared = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const savingOn = () => { const v = shared("cloak.history"); return v ? v === "on" : prefs.history !== false; };
const purgedAt = () => Number(shared("cloak.purgedAt") || 0);
const signalChats = () => { try { localStorage.setItem("cloak.chatsAt", String(Date.now())); } catch { /* private window */ } };
addEventListener("storage", (e) => { if (["cloak.chatsAt", "cloak.history", "cloak.purgedAt"].includes(e.key)) renderChats(); });
// Switching chats while Cloud Gemini answers would lose the answer: wait for it.
function waitFirst() {
  if (!S.asking) return false;
  const t = "Cloud Gemini is still answering. Wait for the answer first, or it would be lost.";
  chatsNote(t);
  if (chatting()) $("revisenote").textContent = t; else $("asknote").textContent = t;
  return true;
}

// ---------- chats: saved only on this computer, opened again with everything restored ----------
// What is saved: the conversation as sent and received, the real values behind its placeholders (so answers can be
// restored), your text, and the checks' results for it (so opening a chat needs no new on-device run and every value
// keeps its placeholder). Nothing of it is ever sent.
async function persistChat(c = S.conv) {
  if (!c || c.deleted || !savingOn()) return;
  if ((c.turns[0]?.at || 0) < purgedAt()) { // "Delete all chats" came after this chat began
    c.deleted = true; chatsNote("All chats were deleted, so Cloak does not save this one again."); renderChats(); return;
  }
  if (c.savedOnce) {
    let still = true;
    try { still = await H.hasChat(c.id); } catch { /* unknown: keep saving */ }
    if (!still) { c.deleted = true; chatsNote("This chat was deleted, so Cloak does not save it again."); renderChats(); return; }
  }
  c.id ||= crypto.randomUUID();
  const snap = c._snap || { original: S.text, user: S.user, revealed: S.revealed, topicsKept: S.topicsKept, checked: S.checked,
    names: [S.text, ...histParts()].filter((p) => nameCache.has(p)).map((p) => [p, nameCache.get(p)]) };
  const lines = String(c.masked || "").split("\n").map((l) => l.trim()).filter(Boolean);
  const words = (l) => l.replace(/\[[A-Z]+_\d+\]/g, " ").split(/\s+/).filter((w) => /\p{L}{2,}/u.test(w)).length;
  const first = lines.find((l) => words(l) >= 3) || lines[0] || "Chat"; // placeholders only, no real names
  try {
    await H.saveChat({ id: c.id, title: first.slice(0, 90), updated: Date.now(),
      data: { v: 1, conv: { ...c, _snap: undefined, savedOnce: true }, ...snap } });
    c.savedOnce = true;
    if (c === S.conv) S.chatId = c.id;
    signalChats();
    chatsNote("");
  } catch (e) {
    const t = `This chat could not be saved on this computer: ${e?.message || e}`;
    chatsNote(t);
    if (c === S.conv && chatting()) $("revisenote").textContent = t; // seen where you are, not only in the closed list
  }
  renderChats();
}
async function openChat(id) {
  if (waitFirst() || S.instrBusy) return;
  let rec = null;
  try { rec = await H.loadChat(id); } catch { /* reported below */ }
  if (!rec) { chatsNote("This chat could not be opened."); renderChats(); return; }
  const d = rec.data;
  if (!d || d.v !== 1 || !d.conv || !Array.isArray(d.conv.turns) || typeof d.original !== "string") {
    chatsNote("This chat could not be opened: its saved form is not one Cloak can read."); return;
  }
  clearFileNote();
  for (const [p, e] of d.names || []) nameCache.set(p, e);
  S.user = d.user || [];
  S.revealed = d.revealed || new Set();
  S.topicsKept = d.topicsKept || new Set();
  S.checked = d.checked || new Map();
  Object.assign(S, { clues: [], clueState: "idle", clueFor: null, sugAck: null, replyAck: null, instrFailAck: null });
  S.conv = Object.assign(d.conv, { id, savedOnce: true }); // it came from the saved list: if deleted anywhere, it is not saved back
  S.chatId = id;
  $("asknote").textContent = ""; $("revisenote").textContent = "";
  $("task").value = "";
  $("revise").value = "";
  setText(d.original); // every check comes from the saved results: no new on-device run, same placeholders
  renderThread();
  render();
  renderChats();
  setChatsOpen(false);
  requestAnimationFrame(() => $("thread").lastElementChild?.scrollIntoView({ block: "end" }));
}
function newChat() {
  if (waitFirst()) return;
  clearFileNote();
  Object.assign(S, { sugAck: null, replyAck: null, instrFailAck: null, changedNote: false }); // nothing carries over
  $("revise").value = ""; $("revisenote").textContent = ""; $("asknote").textContent = "";
  S.conv = null;
  S.chatId = null;
  S.textOpen = true;
  setText("");
  renderChats();
  $("text").focus();
}
async function removeChat(id) {
  if (id === S.chatId && waitFirst()) return;
  try { await H.deleteChat(id); signalChats(); } catch (e) { chatsNote(`Could not delete it: ${e?.message || e}`); }
  if (id === S.chatId) newChat(); else renderChats();
}
// A note about saving shows in the drawer; while it is closed, a red dot on ☰ says there is one.
const chatsNote = (t) => {
  $("chatsnote").textContent = t;
  $("chatsbtn").classList.toggle("alert", !!t);
  $("chatsbtn").title = t ? `Your chats: ${t}` : "Your chats (saved only on this computer)";
};
// Several chats side by side: each Cloak tab is its own conversation; the chat list, deleting and the save switch
// follow across tabs. A tab opened for a saved chat opens it by itself (panel.html?chat=<id>).
function openInTab(id) {
  const url = chrome.runtime.getURL(id ? `panel.html?chat=${encodeURIComponent(id)}` : "panel.html");
  Promise.resolve().then(() => chrome.tabs.create({ url })).catch(() => window.open(url, "_blank"));
}
const chatWhen = (t) => new Date(t).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
// small line icons for the chat rows (built as SVG elements, no markup strings)
const ICONS = { pencil: ["M12 20h9", "M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"], pin: ["M9 3h6", "M10 3v6l-3 4h10l-3-4V3", "M12 13v8"] };
function icon(name) {
  const NS = "http://www.w3.org/2000/svg", s = document.createElementNS(NS, "svg");
  for (const [k, v] of Object.entries({ viewBox: "0 0 24 24", width: "14", height: "14", fill: "none", stroke: "currentColor", "stroke-width": "2",
    "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" })) s.setAttribute(k, v);
  for (const d of ICONS[name]) { const p = document.createElementNS(NS, "path"); p.setAttribute("d", d); s.append(p); }
  return s;
}
// Rename: the title turns into a box (Enter saves, Esc cancels, an empty name goes back to the first line as sent).
// While it is open, the list is not redrawn underneath it.
let renaming = null, renderAgain = false;
function startRename(c, item) {
  renaming = c.id;
  const input = el("input", { class: "chatname", value: c.title, maxlength: "90", "aria-label": "Chat name" });
  item.querySelector(".chatopen").replaceWith(input);
  item.querySelector(".chatacts").hidden = true;
  input.focus(); input.select();
  let done = false;
  const finish = async (save) => {
    if (done) return;
    done = true;
    if (save && input.value.trim() !== c.title) {
      try { await H.renameChat(c.id, input.value); signalChats(); } catch (e) { chatsNote(`Could not rename it: ${e?.message || e}`); }
    }
    renaming = null; renderAgain = false;
    renderChats();
  };
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); finish(true); }
    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); finish(false); }
  });
  input.addEventListener("blur", () => finish(true));
}
async function togglePin(c) {
  try { await H.pinChat(c.id, !c.pinned); signalChats(); } catch (e) { chatsNote(`Could not pin it: ${e?.message || e}`); }
  renderChats();
}
async function renderChats() {
  if (renaming) { renderAgain = true; return; }
  let chats = [];
  try { chats = await H.listChats(); } catch { chatsNote("Saved chats are not available in this window."); }
  const row = (c) => el("div", { class: `chatitem${c.id === S.chatId ? " on" : ""}${c.pinned ? " pinned" : ""}` },
      el("button", { class: "chatopen", title: "Open this chat (⌘/Ctrl+click: in a new tab)",
        onclick: (e) => (e.metaKey || e.ctrlKey ? openInTab(c.id) : openChat(c.id)),
        onauxclick: (e) => { if (e.button === 1) { e.preventDefault(); openInTab(c.id); } } },
        el("span", { class: "chattitle" }, c.title), el("span", { class: "fine" }, chatWhen(c.updated))),
      el("span", { class: "chatacts" },
      el("button", { class: "iconbtn chatren", title: "Rename this chat", "aria-label": "Rename this chat",
        onclick: (e) => startRename(c, e.currentTarget.closest(".chatitem")) }, icon("pencil")),
      el("button", { class: `iconbtn chatpin${c.pinned ? " on" : ""}`, title: c.pinned ? "Unpin" : "Pin to the top",
        "aria-label": c.pinned ? "Unpin this chat" : "Pin this chat to the top", "aria-pressed": String(c.pinned), onclick: () => togglePin(c) }, icon("pin")),
      el("button", { class: "iconbtn chattab", title: "Open this chat in a new tab", "aria-label": "Open this chat in a new tab",
        onclick: () => openInTab(c.id) }, "↗"),
      el("button", { class: "iconbtn chatdel", title: "Delete this chat from this computer", "aria-label": "Delete this chat",
        onclick: (e) => { // a second press within 3 s deletes: one stray click must not lose a chat
          const b = e.currentTarget;
          if (b.dataset.armed) return removeChat(c.id);
          b.dataset.armed = "1"; b.textContent = "Delete?"; b.classList.add("armed");
          setTimeout(() => { delete b.dataset.armed; b.textContent = "×"; b.classList.remove("armed"); }, 3000);
        } }, "×")));
  const pinned = chats.filter((c) => c.pinned), rest = chats.filter((c) => !c.pinned);
  $("chatlist").replaceChildren(...(!chats.length
    ? [el("p", { class: "fine" }, !savingOn() ? "Saving chats is off." : "No chats yet. A chat is saved here, on this computer, after its first answer.")]
    : pinned.length
    ? [el("p", { class: "chatgroup" }, "Pinned"), ...pinned.map(row), ...(rest.length ? [el("p", { class: "chatgroup" }, "Recent"), ...rest.map(row)] : [])]
    : rest.map(row)));
  $("chatsclear").disabled = !chats.length;
  $("chatsave").checked = savingOn();
}
function setChatsOpen(open) {
  if (!open && renaming) document.activeElement?.blur?.(); // a name being typed is saved, not lost
  document.body.classList.toggle("chatsopen", open);
  $("chatsback").hidden = !open;
  $("chatsbtn").setAttribute("aria-expanded", String(open));
  if (open) { renderChats(); $("chatsclose").focus(); }
}
{
  // The list is a drawer over the page (Mac test 11-26: as a column it left too little room): closed at first,
  // ☰ opens it; ✕, Esc, a click outside it, opening a chat or a new chat close it.
  setChatsOpen(false);
  $("chatsbtn").addEventListener("click", () => setChatsOpen(!document.body.classList.contains("chatsopen")));
  $("chatsclose").addEventListener("click", () => setChatsOpen(false));
  $("chatsback").addEventListener("click", () => setChatsOpen(false));
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && document.body.classList.contains("chatsopen") && !renaming) setChatsOpen(false); });
  $("chatsnew").addEventListener("click", (e) => {
    if (e.metaKey || e.ctrlKey) return openInTab();
    newChat(); setChatsOpen(false);
  });
  $("chatsnew").addEventListener("auxclick", (e) => { if (e.button === 1) { e.preventDefault(); openInTab(); } });
  $("chatstab").addEventListener("click", () => openInTab());
  $("chatsave").addEventListener("change", (e) => {
    prefs.history = e.target.checked; savePrefs();
    try { localStorage.setItem("cloak.history", e.target.checked ? "on" : "off"); } catch { /* private window */ }
    renderChats();
  });
  let armed = null;
  $("chatsclear").addEventListener("click", async () => {
    if (!armed) { // a second click within 4 s deletes everything
      $("chatsclear").textContent = "Click again to delete all chats";
      armed = setTimeout(() => { armed = null; $("chatsclear").textContent = "Delete all chats"; }, 4000);
      return;
    }
    clearTimeout(armed); armed = null;
    $("chatsclear").textContent = "Delete all chats";
    if (waitFirst()) return;
    try { localStorage.setItem("cloak.purgedAt", String(Date.now())); } catch { /* private window */ }
    try { await H.deleteAll(); signalChats(); } catch (e) { chatsNote(`Could not delete them: ${e?.message || e}`); }
    if (S.chatId) newChat(); else renderChats();
  });
  renderChats();
}
function waitingText() {
  const s = Math.round((Date.now() - (S.askT0 || Date.now())) / 1000);
  const head = S.cloudTry ? `Google did not answer; Cloak is trying again (${S.cloudTry})…` : "Cloud Gemini is answering…";
  if (s < 5) return head;
  if (s < 20) return `${head} ${s} s`;
  const [n, of] = String(S.cloudTry || "1 of 2").split(" of ").map(Number);
  const wait = Math.round(AI.CLOUD_TIMEOUT_MS / 1000);
  return `${head} ${s} s · Google is slower than usual. ` +
    (n < of ? `Cloak sends it again on its own after ${wait} s.` : `This is the last try: Cloak stops waiting after ${wait} s.`);
}
function failNote(where, e) {
  const raw = String(e?.message || e);
  // what Google said, without the long request address in front of it
  const said = raw.replace(/^.*?generateContent:\s*/, "").replace(/^\[\d{3}[^\]]*\]\s*/, "").replace(/\s*\(AI\/[^)]*\)\.?\s*$/, "").trim();
  const timedOut = /timeout has expired|timed out/i.test(raw);
  where.textContent = e?.busy && timedOut
    ? `Google did not answer within ${Math.round(AI.CLOUD_TIMEOUT_MS / 1000)} s (Cloak tried ${e.attempts || 1} times). Your text and conversation are still here: press again in a minute.`
    : e?.busy
    ? `Cloud Gemini is busy right now (Google: “${said.slice(0, 160)}”). Cloak tried ${e.attempts || 1} times. Your text and conversation are still here: press again in a minute.`
    : `Cloud request failed: ${said.slice(0, 200) || e?.code || "unknown error"}`;
  where.title = raw; // the full error, on hover
  where.className = where.id === "asknote" ? "fine center warn" : "fine warn";
}

async function ask() {
  S.changedNote = false;
  const seq = S.seq;
  if (!(await ensureInstructions()) && !uncheckedGate($("asknote"), "instruction")) return;
  if (seq !== S.seq || notReadyToSend()) {
    render();
    S.changedNote = seq !== S.seq;
    renderAsk();
    return;
  }
  const gate = sugGate();
  if (gate && S.sugAck !== gate) { S.sugAck = gate; renderAsk(); return; }
  const masked = S.masked, task = S.maskedTask.trim();
  S.conv = { key: S.text + SEP + S.task, original: S.text, masked, assign: new Map(S.assign), allMap: new Map(S.map), checks: checksForRecord(),
    asIs: new Set(sentAsIs(`${task}\n${masked}`)), unchecked: S.instrOk.has(S.task) ? 1 : 0,
    turns: [{ role: "user", kind: "first", at: Date.now(), task, text: masked, content: task ? `${task}\n\n---\n${masked}` : masked }] };
  const conv = S.conv;
  snapshot(conv);
  $("result").hidden = false;
  clearFileNote();
  render(); // chat layout: the box below becomes the reply box
  try {
    addAnswer(await sendConversation(), conv);
    $("asknote").textContent = "";
  } catch (e) {
    conv.turns.pop();
    if (S.conv !== conv) return;
    if (!conv.turns.length) { S.conv = null; $("result").hidden = true; }
    renderThread();
    render(); // back to the first message, with what was written still there
    failNote($("asknote"), e);
  }
}

// A reply from the box under the conversation (already masked), or the generated "keep everything" request.
async function reply(kind, masked, original) {
  const c = S.conv;
  if (!c || !convFresh() || !masked.trim()) return;
  c.turns.push({ role: "user", kind, at: Date.now(), content: masked.trim(), original });
  for (const t of sentAsIs(masked)) c.asIs.add(t);
  if (S.instrOk.has(original)) c.unchecked = (c.unchecked || 0) + 1;
  c.assign = new Map(S.assign); // the numbers this message was sent with stay fixed for the rest of the conversation
  snapshot(c);
  if (kind === "follow") { $("revise").value = ""; onInputChange("revise"); } // the message is now part of the conversation
  $("revisenote").textContent = "";
  try {
    addAnswer(await sendConversation(), c);
  } catch (e) {
    c.turns.pop();
    if (c !== S.conv) return; // another chat is open now: nothing of this one goes into its box
    if (kind === "follow") { // the message comes back; anything typed while waiting stays below it
      const now = $("revise").value;
      $("revise").value = now.trim() ? appendText(original, now) : original;
      onInputChange("revise");
    }
    renderThread();
    failNote($("revisenote"), e);
  }
}

// ---------- chat bubbles ----------
function bubbleTools(...kids) { return el("span", { class: "btools" }, ...kids); }
function renderThread(waiting = false) {
  const box = $("thread");
  const c = S.conv;
  if (!c) { box.replaceChildren(); $("recordrow").hidden = true; return; }
  const lastAi = [...c.turns].map((t, i) => [t, i]).filter(([t]) => t.role === "model").pop()?.[1];
  const out = [];
  c.turns.forEach((t, i) => {
    if (t.role === "user") {
      const b = el("div", { class: `bubble me${t.kind === "retry" ? " retry" : ""}` }, el("span", { class: "who" }, "You · as sent, hidden on this computer"));
      if (t.kind === "first") {
        const task = el("span", { class: "task" }), body = el("span", { class: "sentbody" });
        renderMasked(task, t.task);
        renderMasked(body, t.text);
        if (t.task) b.append(task);
        b.append(body);
        // a long text starts folded to its first lines
        if (t.text.length > 600 && !t.open) {
          body.classList.add("clip");
          b.append(bubbleTools(el("button", { class: "ghost small", onclick: () => { t.open = true; renderThread(); } }, "Show all you sent")));
        }
      } else {
        const body = el("span", {});
        renderMasked(body, t.content);
        b.append(body);
      }
      out.push(b);
      return;
    }
    // an answer: real values put back on this computer; optionally the changes, or the text exactly as the cloud sent it
    const restored = unmask(t.raw, t.map, t.noRestore);
    const b = el("div", { class: "bubble ai", dataset: { turn: String(i) } }, el("span", { class: "who" }, "Cloud Gemini · restored on this computer"));
    const content = el("span", { class: "content" });
    if (t.view === "sent") b.append(el("div", { class: "viewnote" },
      "Showing exactly what the cloud returned, with placeholders. Press As sent again to see the real values."));
    if (t.view === "sent") content.append(t.raw);
    else if (t.view === "changes") {
      const d = inlineDiff(t.base, restored);
      if (!d) content.append(restored);
      else content.append(...d.parts.map((p) => (p.op === "same" ? p.t : el("span", { class: p.op }, p.t))));
    } else content.append(restored);
    b.append(content);
    const secrets = t.view === "sent" ? [] : sensitiveRestored(t.raw, t.map);
    if (secrets.length) b.append(el("div", { class: "secretwarn" },
      `This answer includes ${describeDropped(secrets)} from your text, put back on this computer. Check it before you send it to anyone.`));
    if (t.view === "changes") {
      const d = wordDiff(t.base, restored);
      b.append(el("span", { class: "diffnote" }, !d ? "Too long to mark the changes." : `Compared with ${t.baseName}: green = new, red = removed (kept about ${Math.round(d.kept * 100)}%).`));
    }
    // Only items from YOUR TEXT count as left out (names you typed in a message don't). Shown on the newest answer.
    if (i === lastAi) {
      const fromText = [...t.map.keys()].filter((ph) => c.masked.includes(ph));
      const dropped = droppedPlaceholders(t.raw, new Map(fromText.map((ph) => [ph, t.map.get(ph)])));
      if (dropped.length) {
        b.append(el("div", { class: "dropinfo" },
          el("span", { class: "dropsummary" }, `This answer doesn't include ${dropped.length} item${dropped.length === 1 ? "" : "s"} from your text: ${describeDropped(dropped)}.`),
          el("button", { class: "ghost small retrykeep", disabled: S.asking ? "" : null,
            onclick: () => reply("retry", `Your last answer left out some details. Include every one of these placeholders exactly as written: ${dropped.join(" ")}`, "") },
            "Ask again, keep everything"),
          el("details", { class: "droplist" }, el("summary", {}, "Show which ones (only you can see this)"),
            el("ul", {}, ...dropped.map((ph) => el("li", {}, `${t.map.get(ph)}  (${ph})`))))));
      }
    }
    const where = t.source === "in_cloud" ? "cloud Gemini" : t.source || "cloud";
    const viewBtn = (view, label, title) => el("button", { class: "ghost small", "aria-pressed": String(t.view === view), title,
      onclick: () => { t.view = t.view === view ? "" : view; renderThread(); } }, label);
    const copyBtn = el("button", { class: "ghost small copyans", onclick: async () => {
      await navigator.clipboard.writeText(restored);
      copyBtn.textContent = "Copied";
      setTimeout(() => { copyBtn.textContent = "Copy"; }, 1500);
    } }, "Copy");
    b.append(bubbleTools(el("span", { class: "meta" }, `${where} · ${(t.ms / 1000).toFixed(1)} s`), copyBtn,
      viewBtn("changes", "Show changes", `Mark what changed compared with ${t.baseName}`),
      viewBtn("sent", "As sent", "Exactly what the cloud returned, with placeholders")));
    out.push(b);
  });
  if (waiting) out.push(el("div", { class: "bubble ai typing", role: "status" }, waitingText()));
  box.replaceChildren(...out);
  $("recordrow").hidden = waiting || !c.turns.some((t) => t.role === "model");
}

// Words in your message that look like names: the first press points at them, the second sends them as they are.
function replyGate() {
  if (needsConfirm()) return "";
  return suggestions(S.maskedRevise).filter((t) => !S.revealed.has(t)).join("|");
}
function renderRevise() {
  const n = S.names.state, btn = $("revisebtn");
  const waiting = n === "running" || n === "waiting";
  const confirm = needsConfirm();
  btn.disabled = S.asking || S.instrBusy || !S.conv || !convFresh() || !S.revise.trim() || waiting || !navigator.onLine || S.splitError || (confirm && !S.confirmed);
  const gate = S.revise.trim() ? replyGate() : "", k = gate ? gate.split("|").length : 0;
  const revTopics = S.revise.trim() ? visibleTopics().filter((t) => occursIn(S.maskedRevise, t.text)).length : 0;
  const armed = !S.instrBusy && !S.asking && !!S.revise.trim() && instrArmed() && instrUnchecked().includes(S.revise);
  btn.classList.toggle("armed", armed || (!!gate && S.replyAck === gate && !S.asking && !waiting));
  btn.textContent = S.instrBusy && S.revise.trim() ? "Checking your message…" : S.asking ? "Sending…" : waiting && S.revise.trim() ? "Waiting for the name check…"
    : armed ? "Send as written (not checked)"
    : gate && S.replyAck === gate ? `Send anyway (${k} possible name${k === 1 ? "" : "s"} visible)` : gate ? `Send (${k} possible name${k === 1 ? "" : "s"} visible)`
    : revTopics ? `Send (${revTopics} sensitive detail${revTopics === 1 ? "" : "s"} visible)` : "Send"; // like Ask in step 3
  if (gate && !S.asking && !waiting) $("revisenote").textContent = S.replyAck === gate
    ? "Press again to send the words that look like names as they are."
    : `${k === 1 ? "A word that looks like a name is" : `${k} words that look like names are`} still visible in your message (marked above). Hide ${k === 1 ? "it" : "them"}, or press Send again to send ${k === 1 ? "it as it is" : "them as they are"}.`;
  else if (!gate && /look like a name|looks like a name/.test($("revisenote").textContent)) $("revisenote").textContent = "";
  if (!S.asking && !S.instrBusy && S.revise.trim() && armed && instrUnchecked().includes(S.revise)) {
    $("revisenote").textContent = instrNote("message", armed);
    $("revisenote").className = "fine warn";
  } else if (!S.asking && S.revise.trim() && confirm && !S.confirmed) $("revisenote").textContent = "Cloak could not check everything. Tick the box above first.";
  else if (!S.asking && /^(Cloak could not|Your message could not be checked)/.test($("revisenote").textContent)) $("revisenote").textContent = "";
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
function saveRules(now = false) {
  clearTimeout(saveTimer);
  if (now) store?.set({ rules: S.groups });
  else saveTimer = setTimeout(() => store?.set({ rules: S.groups }), 300);
}
function splitWords(v) { return v.split(/[,\n]/).map((w) => w.trim()).filter(Boolean); }
function ruleProblem(g) {
  if (!g.replace.trim() && !g.words.length) return "";
  if (!g.replace.trim()) return "Type the word the cloud should see instead.";
  if (/\[\s*[A-Za-z]+_\d+\s*\]/.test(g.replace)) return "Pick a replacement that doesn't look like [PERSON_1].";
  if (!g.words.filter((w) => w.length >= 2).length) return "Add at least one word (2+ characters) to replace.";
  if (g.words.some((w) => w.toLowerCase() === g.replace.trim().toLowerCase())) return "The replacement can't be one of the words it replaces.";
  // the answer is restored by finding the replacement word: "test" would also turn back wherever the AI writes "test"
  if (g.restore !== false && /^\p{Ll}+$/u.test(g.replace.trim()))
    return `The AI may also write “${g.replace.trim()}” as an ordinary word, and the answer would turn that back too. Pick something unusual, such as Client A.`;
  return "";
}
function renderRules() {
  const valid = validGroups(S.groups).length;
  $("rulesbtn").textContent = valid ? `Your rules (${valid})` : "Your rules";
  const list = $("rulelist");
  list.replaceChildren();
  S.groups.forEach((g, i) => {
    const err = el("p", { class: "fine warn r-err" }, ruleProblem(g));
    const mixText = el("span", {});
    const mix = el("p", { class: "fine warn r-warn" }, mixText, el("button", { class: "ghost small r-tolist", onclick: () => ruleToList(i) }, "Make it a list"));
    const showMix = () => { const k = mixedNames(g); mix.hidden = !k; mixText.textContent = k ? `These look like ${k} different ${mixedKind(g)}. ${MIXED_HELP}` : ""; };
    showMix();
    const update = () => { err.textContent = ruleProblem(g); showMix(); $("rulesbtn").textContent = validGroups(S.groups).length ? `Your rules (${validGroups(S.groups).length})` : "Your rules"; saveRules(); onInputChange(); };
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
        el("button", { class: "ghost small r-del", onclick: () => { S.groups.splice(i, 1); saveRules(true); renderRules(); onInputChange(); } }, "Delete")),
      err, mix));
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
// ---------- lists (saved in chrome.storage.local, never sent anywhere) ----------
// A rule holding several different names: all become one word, so the answer can't tell them apart.
const MIXED_HELP = "They all become one word, so the answer can't tell them apart, and only the first one is put back. Use a list: each entry gets its own placeholder.";
function mixedNames(g) {
  const n = nameClusters(g.words || []).length;
  return n >= 2 ? n : 0;
}
// "names" when every word starts with a capital (Grace Liu, Daniel Okafor), otherwise "words" (reach, reduces)
const mixedKind = (g) => ((g.words || []).every((w) => /^\p{Lu}/u.test(w)) ? "names" : "words");
let listSaveTimer;
// Structural changes (add, delete, convert, switch) are saved at once; typing is saved 300 ms after the last key.
function saveLists(now = true) {
  clearTimeout(listSaveTimer);
  if (now) store?.set({ lists: S.lists });
  else listSaveTimer = setTimeout(() => store?.set({ lists: S.lists }), 300);
}
function ruleToList(i) {
  const g = S.groups[i];
  if (!g) return;
  const kinds = g.words.map((w) => (/^\p{Lu}/u.test(w) ? guessType(w) : "HIDDEN")); // "reach" is not a person
  const kind = kinds.filter((k) => k === "PERSON").length * 2 >= kinds.length ? "people" : kinds.filter((k) => k === "ORG").length * 2 >= kinds.length ? "companies" : "other";
  S.lists.push({ name: g.replace, kind, entries: cleanEntries(g.words), stable: false, prefix: LIST_KINDS[kind].prefix });
  S.groups.splice(i, 1);
  saveRules(true); saveLists();
  renderRules(); renderLists();
  $("lists").hidden = false;
  $("listsbtn").setAttribute("aria-expanded", "true");
  onInputChange();
}
function renderLists() {
  const n = validLists(S.lists).length;
  $("listsbtn").textContent = n ? `Lists (${n})` : "Lists";
  const box = $("listlist");
  box.replaceChildren();
  S.lists.forEach((L, i) => {
    const changed = (redraw) => { saveLists(redraw); if (redraw) renderLists(); onInputChange(); };
    // the example under the switch follows the prefix as you type (no redraw, so the box keeps focus)
    const exSpan = el("span", {});
    const showEx = () => {
      const v = validLists(S.lists).find((x) => x.src === S.lists.indexOf(L)); // same check as the masking (two lists, one prefix)
      const type = LIST_KINDS[L.kind]?.type || "HIDDEN";
      if (!L.stable || !v) { exSpan.className = ""; exSpan.textContent = `Otherwise numbered per text: [${type}_1], [${type}_2]…`; return; }
      if (!v.stable) { exSpan.className = "warn"; exSpan.textContent = "Another list already uses this code name, so this one is numbered per text."; return; }
      const i = Math.max(0, v.entries.findIndex((e) => occursIn(S.doc.toLowerCase(), e.toLowerCase())));
      exSpan.className = ""; exSpan.textContent = `e.g. “${v.entries[i]}” → ${codeName(v, i)} (numbers follow the list order)`;
    };
    showEx();
    box.append(el("div", { class: "rule list" },
      el("div", { class: "l-head" },
        el("input", { type: "text", class: "l-name", value: L.name || "", placeholder: "List name", "aria-label": "List name",
          oninput: (e) => { L.name = e.target.value; changed(false); } }),
        el("select", { class: "l-kind", "aria-label": "Type", onchange: (e) => { L.kind = e.target.value; L.prefix = LIST_KINDS[L.kind].prefix; changed(true); } },
          ...Object.entries(LIST_KINDS).map(([k, d]) => el("option", { value: k, ...(L.kind === k ? { selected: "" } : {}) }, d.label))),
        el("span", { class: "l-count" }, `${(L.entries || []).length} entries`),
        el("button", { class: "ghost small l-del", onclick: () => { S.lists.splice(i, 1); changed(true); } }, "Delete")),
      el("label", { class: "l-stable" },
        el("input", { type: "checkbox", class: "l-stablebox", ...(L.stable ? { checked: "" } : {}), onchange: (e) => { L.stable = e.target.checked; changed(true); } }),
        "Same code name every time",
        L.stable ? el("input", { type: "text", class: "l-prefix", value: L.prefix || LIST_KINDS[L.kind]?.prefix || "Item", "aria-label": "Code name prefix",
          oninput: (e) => { L.prefix = e.target.value; changed(false); showEx(); } }) : null,
        exSpan),
      el("details", { class: "l-entries" }, el("summary", {}, "Show and edit entries"),
        el("textarea", { rows: "6", class: "l-text", "aria-label": "Entries, one per line",
          oninput: (e) => { L.entries = cleanEntries(e.target.value.split("\n")); changed(false); } }, (L.entries || []).join("\n")))));
  });
  if (!S.lists.length) box.append(el("p", { class: "fine" }, "No lists yet. Paste a column of names below, or choose a CSV file."));
}
// import: paste or CSV -> pick a column -> entries
const IMP = { rows: [], header: false, col: 0 };
function setImport(rows) {
  IMP.rows = rows;
  IMP.header = looksLikeHeader(rows[0]);
  IMP.col = nameColumn(rows, IMP.header);
  renderImport();
}
function importEntries() {
  return cleanEntries(IMP.rows.slice(IMP.header ? 1 : 0).map((r) => r[IMP.col]));
}
function renderImport() {
  const cols = Math.max(0, ...IMP.rows.map((r) => r.length));
  $("listcolwrap").hidden = !IMP.rows.length || (cols < 2 && !IMP.header && !looksLikeHeader(IMP.rows[0]));
  $("listheader").checked = IMP.header;
  $("listcol").replaceChildren(...Array.from({ length: cols }, (_, i) =>
    el("option", { value: String(i), ...(i === IMP.col ? { selected: "" } : {}) },
      IMP.header ? IMP.rows[0][i] || `Column ${i + 1}` : `Column ${i + 1}: ${IMP.rows[0]?.[i] || ""}`)));
  const got = importEntries();
  $("listpreview").textContent = !IMP.rows.length ? "" : got.length
    ? `${got.length} entr${got.length === 1 ? "y" : "ies"}: ${got.slice(0, 4).join(", ")}${got.length > 4 ? ", …" : ""}` : "No entries found in that column.";
  $("listadd").disabled = !got.length;
}
$("listpaste").addEventListener("input", (e) => { $("listfilename").textContent = ""; setImport(parseTable(e.target.value)); });
$("listfile").addEventListener("change", async (e) => {
  const f = e.target.files?.[0];
  if (!f) return;
  if (f.size > 5e6) { $("listpreview").textContent = "That file is too big (5 MB at most)."; return; }
  $("listpaste").value = "";
  $("listfilename").textContent = f.name;
  if (!$("listname").value.trim()) $("listname").value = f.name.replace(/\.[^.]+$/, "");
  setImport(parseTable(await f.text(), /\.csv$/i.test(f.name) ? "csv" : null));
  e.target.value = "";
});
$("listheader").addEventListener("change", (e) => { IMP.header = e.target.checked; IMP.col = Math.min(IMP.col, Math.max(0, ...IMP.rows.map((r) => r.length)) - 1); renderImport(); });
$("listcol").addEventListener("change", (e) => { IMP.col = Number(e.target.value); renderImport(); });
$("listadd").addEventListener("click", () => {
  const entries = importEntries();
  if (!entries.length) return;
  const kind = $("listkind").value;
  S.lists.push({ name: $("listname").value.trim() || LIST_KINDS[kind].label, kind, entries, stable: false, prefix: LIST_KINDS[kind].prefix });
  $("listpaste").value = ""; $("listname").value = ""; $("listfilename").textContent = "";
  setImport([]);
  $("importbox").open = false;
  saveLists(); renderLists(); onInputChange();
});
$("listsbtn").addEventListener("click", () => {
  const open = $("lists").hidden;
  $("lists").hidden = !open;
  $("listsbtn").setAttribute("aria-expanded", String(open));
  if (open && !S.lists.length) $("importbox").open = true;
});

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
  try {
    const got = (await store?.get(["rules", "instructions", "lists"])) || {};
    S.groups = got.rules || [];
    S.saved = got.instructions || [];
    S.lists = got.lists || [];
  } catch { S.groups = []; S.saved = []; S.lists = []; }
  renderSaved();
  renderRules();
  renderLists();
  onInputChange();
}

// ---------- wiring ----------
$("text").addEventListener("input", () => { autosize(); onInputChange(); });
$("text").addEventListener("focus", () => { S.textOpen = true; });
$("text").addEventListener("blur", () => { if (S.text.trim()) { S.textOpen = false; renderTextStep(); } });
$("editall").addEventListener("click", () => { S.textOpen = true; renderTextStep(); autosize(); $("text").focus(); });
$("cleartext").addEventListener("click", () => { S.textOpen = true; setText(""); $("text").focus(); });
// chat layout: a new conversation, the indirect-clue check, the sentence-by-sentence table, Ctrl/Cmd+Enter sends
$("newchat").addEventListener("click", (e) => (e.metaKey || e.ctrlKey ? openInTab() : newChat()));
$("newchat").addEventListener("auxclick", (e) => { if (e.button === 1) { e.preventDefault(); openInTab(); } });
$("cluebtn").addEventListener("click", () => checkClues());
$("cmptoggle").addEventListener("click", () => {
  $("cmpwrap").hidden = !$("cmpwrap").hidden;
  render();
  if (!$("cmpwrap").hidden) $("cmpwrap").scrollIntoView({ behavior: "smooth", block: "start" });
});
$("cmpclose").addEventListener("click", () => { $("cmpwrap").hidden = true; render(); });
$("text").addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); $("ask").click(); } });

// ---------- step 1: PDFs and pictures become text on this computer ----------
// Text is ADDED after what is already there (several screenshots, or a PDF plus a note), never replaced.
// While a file is read, a card shows a small picture of it, the part being read right now, a progress bar,
// the seconds so far and the words as Nano writes them, so the user always sees that something is happening.
const F = { busy: false, msg: "", tone: "", need: null, retry: null, abort: null, t0: 0, file: null, p: null,
  stripKey: "", stripT0: 0, partMs: [], timer: null, thumb: null };
const secs = (ms) => `${Math.max(1, Math.round(ms / 1000))} s`;
const pages = (n) => plural(n, "page", "pages");
const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
function renderFile() {
  $("filestatus").hidden = F.busy || !F.msg;
  $("filestatus").className = "filestatus" + (F.tone ? " " + F.tone : "");
  $("filemsg").textContent = F.msg;
  $("filestop").hidden = !F.busy;
  $("fileenable").hidden = F.busy || F.need !== "download";
  $("fileok").hidden = F.busy || !F.msg;
  $("fileshow").hidden = F.busy || !F.msg || !F.freshFrom;
  $("file").disabled = F.busy;
  renderReading();
}
function renderReading() {
  const card = $("reading");
  card.hidden = !F.busy;
  if (!F.busy || !F.file) return;
  const p = F.p || {}, now = performance.now();
  $("rname").textContent = F.file.name;
  $("rtime").textContent = secs(now - F.t0);
  $("rkind").textContent = (F.file.name.match(/\.([a-z0-9]{2,4})$/i)?.[1] || (p.step === "pdf" ? "pdf" : "img")).toUpperCase();
  // the small picture of the file (drawn once per page or picture)
  const box = $("rthumb");
  if (p.thumb && p.thumb !== F.thumb) {
    F.thumb = p.thumb;
    box.querySelector("canvas")?.remove();
    const c = document.createElement("canvas");
    c.width = p.thumb.width; c.height = p.thumb.height;
    c.getContext("2d").drawImage(p.thumb, 0, 0);
    box.prepend(c);
  } else if (!p.thumb && !F.thumb) box.querySelector("canvas")?.remove();
  // which part of it Nano is reading right now
  const band = $("rband");
  const banded = p.step === "picture" && !!p.band;
  band.hidden = !banded;
  box.classList.toggle("banded", banded);
  if (banded) {
    // the thumbnail box shows the top of a long page; keep the band inside what is visible
    // shown = how much of the picture's height fits in the box (more than 1 for a wide screenshot)
    const shown = F.thumb && box.clientWidth ? (box.clientHeight / box.clientWidth) * (F.thumb.width / F.thumb.height) : 1;
    const top = Math.min(p.band[0], 1), bottom = Math.min(p.band[1], 1);
    const off = bottom > shown ? bottom - shown : 0; // a long picture slides up so the part being read stays in view
    if (F.thumb) box.querySelector("canvas").style.transform = off ? `translateY(${-off * 100}%)` : "";
    band.style.top = `${((top - off) / shown) * 100}%`;
    band.style.height = `${Math.max(4, ((bottom - top) / shown) * 100)}%`;
  } else if (F.thumb) box.querySelector("canvas").style.transform = "";
  // what is happening, in words, and how far along it is
  let step, frac;
  const est = F.partMs.length ? F.partMs.reduce((x, y) => x + y, 0) / F.partMs.length : 9000;
  if (!p.step) { step = "Opening the file…"; frac = 0.03; }
  else if (p.step === "pdf") {
    step = `Taking the text out of page ${p.page} of ${p.pages}`;
    frac = (p.page - (p.text ? 0 : 0.5)) / p.pages;
  } else {
    const where = p.page ? `page ${p.page} of ${p.pages}` : "the picture";
    const part = p.strips > 1 ? `, part ${p.strip + 1} of ${p.strips}` : "";
    const left = F.partMs.length ? ` · about ${secs(Math.max(1000, est * (p.strips - p.strip) - (now - F.stripT0)))} left` : "";
    step = `On-device AI is reading ${where}${part}${left}`;
    const inner = (p.strip + Math.min(0.92, (now - F.stripT0) / est)) / p.strips;
    frac = p.page ? (p.page - 1 + inner) / p.pages : inner;
  }
  if ($("rstep").textContent !== step) $("rstep").textContent = step;
  $("rbarfill").style.width = `${Math.round(Math.max(0.03, Math.min(1, frac)) * 100)}%`;
  // the newest words (the box shows the last lines)
  const live = $("rlive");
  const t = (p.text || "").slice(-240);
  if (live.dataset.t !== t) {
    live.dataset.t = t;
    live.replaceChildren(...(t ? [el("span", {}, t, el("i", { class: "caret" }))] : []));
  }
}
function fileProgress(p) {
  // time each strip Nano reads, to say roughly how long is left
  const key = p.step === "picture" ? `${p.page || 0}:${p.strip}` : "";
  const now = performance.now();
  if (key && key !== F.stripKey) {
    if (F.stripKey) F.partMs.push(now - F.stripT0);
    F.stripKey = key; F.stripT0 = now;
  }
  F.p = p;
  renderReading();
}
function fileSummary(file, r, intoReply = false) {
  const n = r.text.length.toLocaleString("en-US"), to = intoReply ? " to your reply" : "";
  let m;
  if (!r.text) m = `No text found in ${file.name}.`;
  else if (r.kind === "picture") m = `Added ${n} characters${to} read from ${file.name} by on-device AI in ${secs(r.ms)}.`;
  else m = `Added ${n} characters${to} from ${file.name} (${pages(r.pages)}).`;
  if (r.scannedPages && r.kind === "pdf") m += ` ${plural(r.scannedPages, "page was a picture", "pages were pictures")}, read by on-device AI.`;
  if (r.scannedPages && r.text) m += ` Compare the text read from pictures with your file: it can misread or skip words. ${intoReply ? "Fix it in the reply box before sending." : "Click a sentence below to fix it."}`;
  if (r.skippedPages.length) m += ` Not read: ${pages(r.skippedPages.length)} (${r.skippedPages.length > 3 ? `${r.skippedPages[0]}–${r.skippedPages.at(-1)}` : r.skippedPages.join(", ")}); Cloak reads up to 20 picture pages and 300 pages per file.`;
  if (r.stopped) m += " Stopped: kept what was read so far.";
  return { m, note: !!(r.scannedPages || r.skippedPages.length || r.stopped || !r.text) };
}
// After reading, the new sentences in step 2 light up. When they were added below earlier text, "Show new text"
// takes you there (the page never jumps by itself, so the message above stays in view).
function showFresh() {
  if (F.freshFrom == null) return;
  S.fresh = { from: F.freshFrom, at: performance.now() };
  if ($("cmpwrap").hidden) { $("cmpwrap").hidden = false; render(); } // chat layout: the new sentences light up in the table
  renderPreview();
  document.querySelector("#rows .crow.fresh")?.scrollIntoView({ block: "center", behavior: reducedMotion() ? "auto" : "smooth" });
}
async function readFiles(list) {
  const files = [...list].filter(Boolean);
  if (!files.length || F.busy) return;
  Object.assign(F, { busy: true, need: null, retry: null, tone: "", msg: "", freshFrom: null, abort: new AbortController() });
  F.timer = setInterval(renderReading, 250);
  const said = [];
  let note = false, freshFrom = null;
  try {
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      if (F.abort.signal.aborted) break;
      Object.assign(F, { file, p: null, thumb: null, t0: performance.now(), stripKey: "", partMs: [] });
      renderFile();
      try {
        const r = await readFile(file, { signal: F.abort.signal, onProgress: fileProgress });
        // a quick PDF still shows the card for a moment, so the user sees what happened
        const shown = performance.now() - F.t0;
        if (shown < 900) await new Promise((res) => setTimeout(res, 900 - shown));
        const intoReply = chatting();
        if (r.text && intoReply) { // round-5 audit: replacing the first message ended the chat
          $("revise").value = appendText($("revise").value, r.text);
          onInputChange("revise");
        } else if (r.text) {
          const cur = $("text").value.replace(/\s+$/, "");
          freshFrom ??= cur ? cur.length + 2 : 0;
          F.freshFrom = freshFrom;
          S.fresh = { from: freshFrom, at: performance.now() };
          S.textOpen = false;
          setText(appendText($("text").value, r.text));
        }
        const sum = fileSummary(file, r, intoReply);
        said.push(sum.m); note ||= sum.note;
      } catch (e) {
        if (!(e instanceof FileReadError)) console.error(e);
        said.push(e instanceof FileReadError ? e.message : `Cloak could not read ${file.name}: ${e?.message || e}`);
        F.tone = "bad";
        if (e?.code === "download") { F.need = "download"; F.retry = files.slice(i); break; }
      }
    }
  } finally {
    clearInterval(F.timer);
    F.busy = false;
    F.abort = null;
    F.msg = said.join(" ");
    F.tone ||= note ? "note" : "ok";
    renderFile();
  }
}
$("file").addEventListener("change", (e) => { const fs = [...e.target.files]; e.target.value = ""; readFiles(fs); });
$("filestop").addEventListener("click", () => F.abort?.abort());
// the note about a file that was read belongs to the message it went into: gone with OK, a new chat, another chat,
// or once that message is sent (Mac recording 11-25: it stayed above the reply box of every later chat)
function clearFileNote() { if (F.busy) return; F.msg = ""; F.need = null; F.retry = null; F.freshFrom = null; renderFile(); }
$("fileok").addEventListener("click", clearFileNote);
$("fileshow").addEventListener("click", showFresh);
$("fileenable").addEventListener("click", async () => {
  const retry = F.retry;
  Object.assign(F, { busy: true, need: null, retry: null, tone: "", msg: "Downloading picture support for Gemini Nano…" });
  renderFile();
  try {
    await AI.enablePictures((p) => { F.msg = `Downloading picture support for Gemini Nano… ${Math.round(p * 100)}%`; renderFile(); });
  } catch (e) {
    Object.assign(F, { busy: false, tone: "bad", need: "download", retry, msg: `The download did not finish: ${e?.message || e}. You can try again.` });
    renderFile();
    return;
  }
  F.busy = false;
  if (retry?.length) readFiles(retry);
  else { F.msg = "Picture reading is ready."; F.tone = "ok"; renderFile(); }
});
// Drop anywhere on the page (dropping outside a drop target would otherwise make Chrome open the file instead of Cloak).
const dragHasFiles = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
addEventListener("dragover", (e) => {
  if (!dragHasFiles(e)) return;
  e.preventDefault();
  const ok = !$("app").hidden && !F.busy;
  e.dataTransfer.dropEffect = ok ? "copy" : "none";
  document.body.classList.toggle("dropping", ok);
});
addEventListener("dragleave", (e) => { if (!e.relatedTarget) document.body.classList.remove("dropping"); });
addEventListener("drop", (e) => {
  if (!dragHasFiles(e)) return;
  e.preventDefault();
  document.body.classList.remove("dropping");
  if (!$("app").hidden) readFiles(e.dataTransfer.files);
});
// Paste a screenshot (or a copied PDF/picture file) into step 1 or anywhere outside the other boxes.
addEventListener("paste", (e) => {
  const files = [...(e.clipboardData?.files || [])].filter((f) => fileKind(f.name, f.type));
  if (!files.length || $("app").hidden) return;
  const t = e.target;
  if (t !== $("text") && t !== $("revise") && t?.closest?.("input, textarea, select, [contenteditable]")) return;
  e.preventDefault();
  readFiles(files);
});
$("revise").addEventListener("input", () => onInputChange("revise"));
const sendReply = async () => {
  if ($("revisebtn").disabled) return;
  const seq = S.seq;
  if (!(await ensureInstructions()) && !uncheckedGate($("revisenote"), "message")) return;
  if (seq !== S.seq) { render(); $("revisenote").textContent = "Your message changed while Cloak was checking it. Press Send again."; return; }
  if (S.splitError || (needsConfirm() && !S.confirmed)) { render(); return; }
  const gate = replyGate();
  if (gate && S.replyAck !== gate) { S.replyAck = gate; renderRevise(); return; }
  reply("follow", S.maskedRevise, S.revise);
};
$("revisebtn").addEventListener("click", sendReply);
$("copydisc").addEventListener("click", async () => {
  if (!S.conv) return;
  await navigator.clipboard.writeText(disclosure(buildRecord(S.conv, recordMeta())));
  $("copydisc").textContent = "Copied";
  setTimeout(() => { $("copydisc").textContent = "Copy disclosure"; }, 1500);
});
$("recorddl").addEventListener("click", () => {
  if (!S.conv) return;
  const url = URL.createObjectURL(new Blob([recordHtml(buildRecord(S.conv, recordMeta()))], { type: "text/html" }));
  const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "");
  const a = el("a", { href: url, download: `cloak-ai-use-${stamp}.html` });
  a.click();
  $("recorddl").dataset.url = url; // the e2e test reads the record from here
  setTimeout(() => URL.revokeObjectURL(url), 60000);
});
// Enter sends (like any chat); Shift+Enter adds a line
$("revise").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendReply(); } });
$("task").addEventListener("input", () => onInputChange());
// ---------- your saved instructions (no built-in presets; saved only in chrome.storage.local) ----------
function renderSaved() {
  $("saved").replaceChildren(...S.saved.map((t, i) => el("span", { class: "savedchip" },
    el("button", { title: t, onclick: () => { $("task").value = t; onInputChange(); $("task").focus(); } }, t),
    el("button", { class: "x", "aria-label": `Delete saved instruction: ${t}`, title: "Delete",
      onclick: () => { S.saved.splice(i, 1); store?.set({ instructions: S.saved }); renderSaved(); renderPreview(); } }, "×"))));
}
$("savetask").addEventListener("click", () => {
  const t = S.task.trim();
  if (!t || S.saved.includes(t)) return;
  S.saved = [t, ...S.saved].slice(0, 12);
  store?.set({ instructions: S.saved });
  renderSaved();
  renderPreview();
});
$("ask").addEventListener("click", () => ask());
$("confirm").addEventListener("change", (e) => { S.confirmed = e.target.checked; renderAsk(); renderCopy(); });
$("copyprev").addEventListener("click", async () => {
  if ($("copyprev").disabled) return;
  await navigator.clipboard.writeText(S.masked);
  $("copyprev").textContent = "Copied";
  setTimeout(() => { $("copyprev").textContent = "Copy"; }, 1500);
});
// ---------- select text in the preview -> choose what the cloud sees instead ----------
// Choices: an automatic placeholder (this text only), one of your words, or a word you type.
// "Remember" adds the word to Your rules; otherwise it applies to this text only.
let menuWord = "";
const NEW_TYPES = ["PERSON", "ORG", "ADDRESS", "ID", "MONEY", "ACCOUNT", "PHONE", "EMAIL", "SECRET", "HOST", "HIDDEN"];
// choice: { same: original value } | { type } | { label } (one of your words, or a typed one)
function hideAs(choice) {
  const w = menuWord;
  if (!w) return;
  const remember = $("menuremember").checked;
  closeMenu();
  if (choice.same) {
    const target = allSpans().find((x) => x.text === choice.same && !x.sameAs);
    S.user.push({ text: w, type: target?.type || userType(w), sameAs: choice.same, by: "you" });
  } else if (choice.type) {
    S.user.push({ text: w, type: choice.type, by: "you" });
  } else if (remember) {
    let g = S.groups.find((x) => x.replace.trim() === choice.label);
    if (!g) { g = { replace: choice.label, words: [], restore: true }; S.groups.push(g); }
    if (!g.words.some((x) => x.toLowerCase() === w.toLowerCase())) g.words.push(w);
    saveRules(true);
    renderRules();
  } else {
    S.user.push({ text: w, type: "CUSTOM", label: choice.label, restore: true, by: "you" });
  }
  onInputChange();
}
const rangeOf = (node) => { const r = document.createRange(); r.selectNodeContents(node); return r; };
// While the menu is open the word being hidden stays marked (CSS Custom Highlight), even if the selection changes.
function markPending(range) {
  try {
    if (range && globalThis.CSS?.highlights && globalThis.Highlight) CSS.highlights.set("cloak-pending", new Highlight(range));
  } catch { /* purely visual */ }
}
function unmarkPending() { try { globalThis.CSS?.highlights?.delete("cloak-pending"); } catch { /* purely visual */ } }
// Place a floating box next to `rect` without ever scrolling the page: below if it fits, otherwise above.
function placeNear(box, rect) {
  const w = box.offsetWidth || 340, h = box.offsetHeight || 300;
  const below = rect.bottom + 6, above = rect.top - 6 - h;
  const top = below + h <= innerHeight - 8 || above < 8 ? Math.min(below, Math.max(8, innerHeight - 8 - h)) : above;
  box.style.left = `${Math.max(8, Math.min(rect.left, innerWidth - w - 8)) + scrollX}px`;
  box.style.top = `${top + scrollY}px`;
}

let sameItems = [], sameGuess = "";
function renderSame() {
  const q = $("samefind").value.trim().toLowerCase(), mode = $("samesort").value;
  const list = sameItems.filter((x) => !q || x.value.toLowerCase().includes(q) || x.ph.toLowerCase().includes(q));
  const item = (x) => el("button", { class: "sameitem", dataset: { value: x.value },
    title: `Treat “${menuWord}” as the same as “${x.value}” (${x.ph}). This text only.`, onclick: () => hideAs({ same: x.value }) },
    el("span", { class: "ph" }, x.ph), el("span", {}, x.value));
  const out = [];
  if (!list.length) out.push(el("div", { class: "none" }, "Nothing matches."));
  else if (mode === "kind") {
    // the kind Cloak guessed for the selected text comes first ("Kev" -> People)
    const order = [sameGuess, ...GROUPS.map(([t]) => t).filter((t) => t !== sameGuess)];
    for (const t of order) {
      const g = list.filter((x) => x.type === t);
      if (!g.length) continue;
      out.push(el("div", { class: "sgroup" }, (GROUPS.find(([k]) => k === t) || [t, t])[1]), ...g.map(item));
    }
  } else out.push(...[...list].sort((a, b) => (mode === "az" ? a.value.localeCompare(b.value) : a.order - b.order)).map(item));
  $("menusame").replaceChildren(...out);
}
$("samefind").addEventListener("input", renderSame);
$("samesort").addEventListener("change", () => { prefs.sameSort = $("samesort").value; savePrefs(); renderSame(); });

function openMenu(word, rect, range, guessType) {
  menuWord = word.trim();
  if (!menuWord) return;
  closeReveal();
  markPending(range);
  const menu = $("hidemenu");
  $("menutitle").replaceChildren("Hide ", el("b", {}, `“${menuWord.length > 32 ? menuWord.slice(0, 31) + "…" : menuWord}”`));
  // values already hidden, with the real value (shown only here, on this computer): grouped, searchable, sortable
  const guess = guessType || userType(menuWord);
  sameItems = [...S.map.entries()].filter(([ph]) => isTypePh(ph)).map(([ph, value], order) => ({ ph, value, order, type: ph.match(/^\[([A-Z]+)_/)[1] }));
  sameGuess = guess;
  $("sameblock").hidden = !sameItems.length;
  $("samefind").value = "";
  $("samesort").value = prefs.sameSort || "kind";
  renderSame();
  const types = NEW_TYPES.includes(guess) ? NEW_TYPES : [guess, ...NEW_TYPES];
  $("menutypes").replaceChildren(...types.map((t) => el("button", { class: `type${t === guess ? " guess" : ""}`, dataset: { type: t },
    title: t === guess ? "Best guess for this text. A new numbered label, this text only." : "A new numbered label, this text only.",
    onclick: () => hideAs({ type: t }) }, `[${t}]`)));
  const labels = [...new Set([...validGroups(S.groups).map((g) => g.replace), ...S.user.filter((x) => x.label).map((x) => x.label)])];
  $("wordsblock").hidden = !labels.length;
  $("menuwords").replaceChildren(...labels.map((l) => el("button", { title: `Show it to the cloud as “${l}”`, onclick: () => hideAs({ label: l }) }, l)));
  $("menunew").value = "";
  $("menuerr").hidden = true;
  // Beside the table the choices open at the top of the Hidden items panel (asked for: a side panel instead of a
  // pop-up); in a very narrow window, where the panel sits under the table, they stay a pop-up next to the text.
  const inPanel = !$("side").hidden && !matchMedia("(max-width: 900px)").matches;
  if (inPanel) {
    if (prefs.side?.min) { prefs.side.min = false; savePrefs(); placeSide(); }
    if (menu.parentElement !== $("sidebody")) $("sidebody").prepend(menu);
    menu.classList.add("inpanel");
    menu.style.left = menu.style.top = "";
    menu.hidden = false;
    $("sidebody").scrollTop = 0;
    menu.classList.remove("arrive"); void menu.offsetWidth; menu.classList.add("arrive");
  } else {
    if (menu.parentElement !== document.body) document.body.append(menu);
    menu.classList.remove("inpanel", "arrive");
    menu.hidden = false;
    placeNear(menu, rect);
  }
  // No automatic focus: focusing the text box cleared the highlight and scrolled the page (reported on a Mac).
}
function closeMenu() {
  if ($("hidemenu").hidden) return;
  $("hidemenu").hidden = true;
  menuWord = "";
  unmarkPending();
  document.getSelection()?.removeAllRanges();
}
$("menuclose").addEventListener("click", closeMenu);

// ---------- click a placeholder: see what it hides; sending the real value needs a second, explicit click ----------
let revealValues = [];
function openReveal(values, label, by, rect) {
  closeMenu();
  revealValues = values.filter(Boolean);
  if (!revealValues.length) return;
  $("revealtitle").replaceChildren("Hidden as ", el("b", {}, label));
  $("revealinfo").replaceChildren("Real value: ", el("b", {}, revealValues.map((v) => `“${v}”`).join(", ")),
    ` · found by ${BY_LABEL[by] || "Cloak"}. Only you can see this; the cloud sees ${label}.`);
  const m = $("revealmenu");
  m.hidden = false;
  placeNear(m, rect);
  $("revealkeep").focus({ preventScroll: true });
}
function closeReveal() { $("revealmenu").hidden = true; revealValues = []; }
$("revealclose").addEventListener("click", closeReveal);
$("revealkeep").addEventListener("click", closeReveal);
$("revealsend").addEventListener("click", () => {
  for (const v of revealValues) S.revealed.add(v);
  closeReveal();
  recompute();
});
const useOwnWord = () => {
  const v = $("menunew").value.trim();
  const err = !v ? "Type the word the cloud should see."
    : /\[\s*[A-Za-z]+_\d+\s*\]/.test(v) ? "Pick a word that doesn't look like [PERSON_1]."
    : v.toLowerCase() === menuWord.toLowerCase() ? "Pick a different word than the one you're hiding."
    : "";
  if (err) { $("menuerr").textContent = err; $("menuerr").hidden = false; $("menunew").focus(); return; }
  hideAs({ label: v });
};
$("menuadd").addEventListener("click", useOwnWord);
$("menunew").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing) useOwnWord(); }); // not the Enter that picks a 注音 word
document.addEventListener("keydown", (e) => { if (e.key === "Escape") { closeMenu(); closeReveal(); } });
document.addEventListener("mousedown", (e) => {
  if (!$("hidemenu").hidden && !$("hidemenu").contains(e.target)) closeMenu();
  if (!$("revealmenu").hidden && !$("revealmenu").contains(e.target) && !e.target.closest(".ph")) closeReveal();
});
function selectionInPreview() {
  const sel = document.getSelection();
  if (!sel || sel.isCollapsed) return null;
  if (!["rows", "textpreview", "taskpreview", "revisepreview"].some((id) => $(id).contains(sel.anchorNode))) return null;
  const t = sel.toString().trim();
  if (t.length < 2 || /\[[A-Z]+_\d+\]/.test(t) || !occursIn(S.doc, t)) return null;
  const range = sel.getRangeAt(0);
  return { text: t, rect: range.getBoundingClientRect(), range: range.cloneRange() };
}
// Selecting text only shows a small "Hide…" button next to it. Focus and the selection stay where they are,
// so the user can still copy with Cmd/Ctrl+C. The full menu opens only when "Hide…" is pressed.
let chipSel = null;
function showChip() {
  const s = selectionInPreview();
  const chip = $("hidechip"), quick = $("hidequick");
  if (!s || !$("hidemenu").hidden) { chip.hidden = true; quick.hidden = true; chipSel = null; return; }
  chipSel = s;
  chip.hidden = false;
  quick.hidden = false;
  const w = chip.offsetWidth || 64, qw = quick.offsetWidth || 50;
  const left = Math.max(8 + qw + 4, Math.min(s.rect.right + scrollX - w, innerWidth - w - 8));
  chip.style.left = `${left}px`;
  chip.style.top = `${s.rect.bottom + scrollY + 4}px`;
  quick.style.left = `${left - qw - 4}px`;
  quick.style.top = chip.style.top;
}
for (const id of ["rows", "textpreview", "taskpreview", "revisepreview"]) {
  $(id).addEventListener("mouseup", () => setTimeout(showChip, 0));
  $(id).addEventListener("keyup", (e) => { if (e.shiftKey) showChip(); });
}
document.addEventListener("selectionchange", () => { if (!$("hidechip").hidden && !selectionInPreview()) { $("hidechip").hidden = true; $("hidequick").hidden = true; chipSel = null; } });
$("hidechip").addEventListener("mousedown", (e) => e.preventDefault()); // keep the selection
$("hidequick").addEventListener("mousedown", (e) => e.preventDefault());
// "Hide": hide the selection right away with Cloak's best guess for its kind; change it later from the side panel or "Hide…".
$("hidequick").addEventListener("click", () => {
  if (!chipSel) return;
  const t = chipSel.text;
  $("hidechip").hidden = true; $("hidequick").hidden = true; chipSel = null;
  document.getSelection()?.removeAllRanges();
  S.user.push({ text: t, type: userType(t), by: "you" });
  recompute();
});
$("hidechip").addEventListener("click", () => {
  if (!chipSel) return;
  const { text, rect, range } = chipSel;
  $("hidechip").hidden = true;
  $("hidequick").hidden = true;
  chipSel = null;
  openMenu(text, range.getBoundingClientRect() || rect, range);
});
// ---------- text sent from another page (right-click "Hide private data with Cloak") ----------
// Chrome keeps it in memory only (storage.session, gone when Chrome closes); Cloak takes it once and deletes it.
// If there is already text (or a conversation) here, nothing is replaced until you choose.
let incoming = null;
async function takeIncoming() {
  let got;
  try { got = (await chrome.storage.session.get("incoming")).incoming; } catch { return; }
  if (!got?.text?.trim()) return;
  await chrome.storage.session.remove("incoming");
  if (!S.text.trim() && !S.conv) { useIncoming("replace", got); return; }
  incoming = got;
  const chat = chatting();
  $("increplace").textContent = chat ? "New chat with it" : "Replace your text";
  $("incadd").textContent = chat ? "Add to your reply" : "Add below";
  $("incominginfo").textContent = `Text from ${got.from || "another page"} (${got.text.length.toLocaleString("en-US")} characters). ` +
    `Your current text${S.conv ? " and conversation stay" : " stays"} until you choose.`;
  $("incoming").hidden = false;
  $("incoming").scrollIntoView({ block: "nearest" });
}
function useIncoming(how, got = incoming) {
  if (how === "replace" && chatting() && waitFirst()) return; // the bar stays until the answer is in
  $("incoming").hidden = true;
  incoming = null;
  if (!got || how === "ignore") return;
  if (chatting()) { // round-5 audit: "Add below" changed the first message and ended the chat
    if (how === "add") { $("revise").value = appendText($("revise").value, got.text); onInputChange("revise"); $("revise").focus(); return; }
    newChat();
  }
  setText(how === "add" ? appendText(S.text, got.text) : got.text);
}
$("increplace").addEventListener("click", () => useIncoming("replace"));
$("incadd").addEventListener("click", () => useIncoming("add"));
$("incignore").addEventListener("click", () => useIncoming("ignore"));
chrome.runtime.onMessage.addListener((m) => { if (m?.type === "cloak:incoming") takeIncoming(); });

const net = () => { $("net").textContent = navigator.onLine ? "" : "Offline"; render(); };
addEventListener("online", net);
addEventListener("offline", net);

AI.init();
S.task = $("task").value;
autosize();
if (PREVIEW) {
  S.device = PREVIEW;
  S.progress = PREVIEW === "downloading" ? 0.42 : null;
  render();
} else {
  render();
  refreshDevice();
}
loadRules();
takeIncoming();
{ const id = new URLSearchParams(location.search).get("chat"); if (id) openChat(id); } // opened with "↗" from another tab
