// AI use record: how AI was used in one conversation, for an employer, a client, a court or a journal that asks.
// It contains NO private values: only the text that was sent (placeholders), the answers as they came back
// (placeholders), how many details of which kinds were hidden, and which checks ran. It documents the process;
// it is not a cryptographic proof (there is no server that could vouch for it).
import { describeDropped } from "./redact.js";

const PH = /\[[A-Z]+_\d+\]/g;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const when = (t) => new Date(t).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });

/** Everything the record shows, taken only from what was sent and received. */
export function buildRecord(conv, meta) {
  const turns = conv.turns.map((t) => ({ role: t.role, at: t.at, text: t.role === "user" ? t.content : t.raw }));
  const sent = turns.filter((t) => t.role === "user").map((t) => t.text);
  const placeholders = [...new Set(sent.flatMap((s) => s.match(PH) || []))];
  return {
    version: meta.version,
    cloudModel: meta.cloudModel,
    started: turns[0]?.at,
    messages: sent.length,
    answers: turns.filter((t) => t.role === "model").length,
    hidden: placeholders.length,
    kinds: placeholders.length ? describeDropped(placeholders) : "",
    checks: meta.checks || [],
    turns,
  };
}

/** A short statement to paste into the document or the email that used the answer. */
export function disclosure(r) {
  const hid = r.hidden
    ? `Cloak replaced ${r.hidden} private detail${r.hidden === 1 ? "" : "s"} on this computer with placeholders (${r.kinds}), using Gemini Nano in Chrome and fixed rules`
    : "Cloak checked the text on this computer with Gemini Nano in Chrome and fixed rules";
  return `AI use: drafted with the help of Google Gemini (${r.cloudModel}, cloud) through Cloak ${r.version} on ${when(r.started)}. ` +
    `Before anything was sent, ${hid}; the cloud model received only the placeholder text, never the real values. ` +
    `The answer${r.answers === 1 ? " was" : "s were"} restored on this computer and reviewed by the author before use.`;
}

/** The full record as a stand-alone HTML file (opens in any browser, prints to PDF). */
export function recordHtml(r) {
  const row = (k, v) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`;
  const turn = (t) => `<section class="${t.role}"><h3>${t.role === "user" ? "Sent to the cloud" : "Received from the cloud"}` +
    `${t.at ? ` · ${esc(when(t.at))}` : ""}</h3><pre>${esc(t.text)}</pre></section>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>AI use record — Cloak</title><style>
body{font:15px/1.5 system-ui,sans-serif;max-width:820px;margin:32px auto;padding:0 16px;color:#1b2233}
h1{font-size:24px;margin:0 0 4px}h2{font-size:17px;margin:28px 0 8px}h3{font-size:13px;margin:0 0 4px;color:#5d6576}
table{border-collapse:collapse;width:100%}th,td{text-align:left;vertical-align:top;padding:6px 8px;border-bottom:1px solid #e2e4e9}
th{width:36%;font-weight:600}pre{white-space:pre-wrap;font:13px/1.5 ui-monospace,Menlo,monospace;background:#f4f5f7;padding:10px;border-radius:6px;margin:0}
section{margin:0 0 14px}.note{color:#5d6576;font-size:13px}.disc{background:#f7f7f4;border-left:3px solid #2f8a57;padding:10px 12px}
</style></head><body>
<h1>AI use record</h1>
<p class="note">Made by Cloak ${esc(r.version)}. This record contains no private values: names, numbers and other private details
appear only as placeholders such as [PERSON_1], exactly as the cloud received them. It shows how AI was used; it is not a
cryptographic proof.</p>
<h2>Summary</h2><table>
${row("Started", r.started ? when(r.started) : "—")}
${row("Cloud model (answers)", `Google Gemini, ${r.cloudModel}, through Firebase AI Logic (cloud only)`)}
${row("On-device model (finding private details)", "Gemini Nano in Chrome, through Firebase AI Logic (on this computer only)")}
${row("Messages sent / answers received", `${r.messages} / ${r.answers}`)}
${row("Private details replaced before sending", r.hidden ? `${r.hidden} (${r.kinds})` : "none found")}
${r.checks.map((c) => row(c[0], c[1])).join("\n")}
</table>
<h2>Disclosure</h2><p class="disc">${esc(disclosure(r))}</p>
<h2>Conversation, exactly as sent and received</h2>
${r.turns.map(turn).join("\n")}
<h2>What stayed on this computer</h2>
<p>The original text, the real values behind the placeholders and the restored answers. Cloak does not store them.</p>
</body></html>`;
}
