// AI use record: how AI was used in one conversation, for an employer, a client, a court or a journal that asks.
// It holds only the text that was sent and the answers as they came back, so every value Cloak replaced appears
// as its placeholder; details the author chose to leave visible appear as they were sent, and both texts say how
// many there were. It documents the process; it is not a cryptographic proof (no server could vouch for it).
import { describeDropped } from "./redact.js";

const PH = /\[[A-Z]+_\d+\]/g;
const PH_ONE = /^\[[A-Z]+_\d+\]$/;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const when = (t) => new Date(t).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });

/** Everything the record shows, taken only from what was sent and received. */
export function buildRecord(conv, meta) {
  const turns = conv.turns.map((t) => ({ role: t.role, at: t.at, text: t.role === "user" ? t.content : t.raw }));
  const sent = turns.filter((t) => t.role === "user").map((t) => t.text);
  // every replacement in what was sent: [PERSON_1]-style placeholders and words from the user's rules/lists
  const labels = [...(conv.allMap?.keys() || [])].filter((k) => !PH_ONE.test(k) && sent.some((s) => s.includes(k)));
  const placeholders = [...new Set([...sent.flatMap((s) => s.match(PH) || []), ...labels])];
  return {
    version: meta.version,
    cloudModel: meta.cloudModel,
    started: turns[0]?.at,
    messages: sent.length,
    answers: turns.filter((t) => t.role === "model").length,
    hidden: placeholders.length,
    kinds: placeholders.length ? describeDropped(placeholders) : "",
    checks: meta.checks || [],
    asIs: meta.asIs || 0, // details the author chose to send as written (possible names, kept topics/clues, shown values)
    unchecked: meta.unchecked || 0, // messages sent as written after the on-device check failed (the author read them)
    turns,
  };
}

/** A short statement to paste into the document or the email that used the answer. */
export function disclosure(r) {
  const hid = r.hidden
    ? `Cloak replaced ${r.hidden} private detail${r.hidden === 1 ? "" : "s"} on this computer with placeholders (${r.kinds}), using Gemini Nano in Chrome and fixed rules`
    : "Cloak checked the text on this computer with Gemini Nano in Chrome and fixed rules";
  const asIs = (r.asIs ? ` ${r.asIs} detail${r.asIs === 1 ? "" : "s"} the author chose to leave visible ${r.asIs === 1 ? "was" : "were"} sent as written.` : "") +
    (r.unchecked ? ` ${r.unchecked} message${r.unchecked === 1 ? "" : "s"} could not be checked on this computer and ${r.unchecked === 1 ? "was" : "were"} sent after the author read ${r.unchecked === 1 ? "it" : "them"}.` : "");
  return `AI use: drafted with the help of Google Gemini (${r.cloudModel}, cloud) through Cloak ${r.version} on ${when(r.started)}. ` +
    `Before anything was sent, ${hid}; the real values of the replaced details never left this computer.${asIs} ` +
    `The answer${r.answers === 1 ? " was" : "s were"} restored on this computer and reviewed by the author before use.`;
}

/** The full record as a stand-alone HTML file (opens in any browser, prints to PDF). */
export function recordHtml(r) {
  const row = (k, v) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`;
  const turn = (t) => `<section class="${t.role}"><h3>${t.role === "user" ? "Sent to the cloud" : "Received from the cloud"}` +
    `${t.at ? ` · ${esc(when(t.at))}` : ""}</h3><pre>${esc(t.text)}</pre></section>`;
  // translate="no": a browser must not offer to send this page to a translation service, or change its words
  return `<!doctype html><html lang="en" translate="no"><head><meta charset="utf-8"><meta name="google" content="notranslate"><title>AI use record — Cloak</title><style>
body{font:15px/1.5 system-ui,sans-serif;max-width:820px;margin:32px auto;padding:0 16px;color:#1b2233}
h1{font-size:24px;margin:0 0 4px}h2{font-size:17px;margin:28px 0 8px}h3{font-size:13px;margin:0 0 4px;color:#5d6576}
table{border-collapse:collapse;width:100%}th,td{text-align:left;vertical-align:top;padding:6px 8px;border-bottom:1px solid #e2e4e9}
th{width:36%;font-weight:600}pre{white-space:pre-wrap;font:13px/1.5 ui-monospace,Menlo,monospace;background:#f4f5f7;padding:10px;border-radius:6px;margin:0}
section{margin:0 0 14px}.note{color:#5d6576;font-size:13px}.disc{background:#f7f7f4;border-left:3px solid #2f8a57;padding:10px 12px}
</style></head><body>
<h1>AI use record</h1>
<p class="note">Made by Cloak ${esc(r.version)}. Every detail Cloak replaced appears only as its placeholder (such as [PERSON_1]),
exactly as the cloud received it${r.asIs ? `; ${esc(r.asIs)} detail${r.asIs === 1 ? "" : "s"} left visible by the author appear${r.asIs === 1 ? "s" : ""} as ${r.asIs === 1 ? "it was" : "they were"} sent` : ""}.
It shows how AI was used; it is not a cryptographic proof.</p>
<h2>Summary</h2><table>
${row("Started", r.started ? when(r.started) : "—")}
${row("Cloud model (answers)", `Google Gemini, ${r.cloudModel}, through Firebase AI Logic (cloud only)`)}
${row("On-device model (finding private details)", "Gemini Nano in Chrome, through Firebase AI Logic (on this computer only)")}
${row("Messages sent / answers received", `${r.messages} / ${r.answers}`)}
${row("Private details replaced before sending", r.hidden ? `${r.hidden} (${r.kinds})` : "none found")}
${row("Details left visible by the author's choice", r.asIs ? String(r.asIs) : "none")}
${row("Messages sent after the on-device check failed (read by the author)", r.unchecked ? String(r.unchecked) : "none")}
${r.checks.map((c) => row(c[0], c[1])).join("\n")}
</table>
<h2>Disclosure</h2><p class="disc">${esc(disclosure(r))}</p>
<h2>Conversation, exactly as sent and received</h2>
${r.turns.map(turn).join("\n")}
<h2>What stayed on this computer</h2>
<p>The original text, the real values behind the placeholders and the restored answers. They never left this computer.
Cloak keeps them only in its chat history in Chrome on this computer, until the chat is deleted (not at all if saving chats is turned off).</p>
</body></html>`;
}
