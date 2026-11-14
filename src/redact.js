// Redaction core: rule detectors + merging model spans + placeholder mapping.
// Pure functions, no Firebase import, so it can be unit-tested in Node.

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const TYPES = ["PERSON", "ORG", "EMAIL", "PHONE", "MONEY", "ACCOUNT", "ID", "ADDRESS", "DOB"];

// Fixed-format detectors: cheap, deterministic, never leave the device.
const RULES = [
  ["EMAIL", /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g],
  ["PHONE", /(?:\+?\d{1,2}[\s.-]?)?(?:\(\d{3}\)|\b\d{3})[\s.-]?\d{3}[\s.-]?\d{4}\b/g],
  ["MONEY", /[$€£]\s?\d{1,3}(?:,\d{3})*(?:\.\d+)?(?:\s?(?:k|K|m|M|million|billion))?|\b\d+(?:\.\d+)?\s?(?:USD|EUR|GBP)\b/g],
  ["ACCOUNT", /\b\d{4}[- ]\d{4}[- ]\d{3,4}(?:[- ]\d{1,4})?\b|\b\d{12,19}\b/g],
  ["ACCOUNT", /(?<=\b(?:ending(?: in)?|ends in|last four(?: digits)?)\s+)\d{4}\b/gi],
  ["ID", /\b[A-Z]{1,4}-\d{3,}(?:-\d+)*\b|\b[A-Z]{2,4}-\d{3}-\d{3,}\b/g],
  ["ID", /(?<=\b(?:MRN|SSN|ID|No\.|number|#)\s*:?\s*)[A-Z0-9][A-Z0-9-]{3,}\b/g],
  ["ADDRESS", /\b\d{1,5}\s+(?:[A-Z][a-z]+\s){1,3}(?:Ave|Avenue|St|Street|Rd|Road|Blvd|Lane|Ln|Dr|Drive|Way|Court|Ct)\b\.?(?:,\s*[A-Z][a-z]+(?:\s[A-Z][a-z]+)*)?(?:,\s*[A-Z]{2}\s+\d{5})?/g],
  ["DOB", /(?<=\b(?:DOB|born|date of birth)\s*:?\s*)\d{1,2}\/\d{1,2}\/\d{2,4}\b/gi],
];

export function ruleSpans(text) {
  const out = [];
  for (const [type, re] of RULES) {
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) {
      const t = m[0].trim();
      if (t.length >= 3) out.push({ text: t, type, by: "rule" });
    }
  }
  return out;
}

// A span only counts where it stands as whole words ("Al" must not match inside "Also").
function spanRegex(t) {
  const pre = /^[A-Za-z0-9]/.test(t) ? "(?<![A-Za-z0-9])" : "";
  const post = /[A-Za-z0-9]$/.test(t) ? "(?![A-Za-z0-9])" : "";
  return new RegExp(pre + escapeRe(t) + post, "g");
}
export const occursIn = (text, t) => spanRegex(t).test(text);
const replaceSpan = (text, t, ph) => text.replace(spanRegex(t), () => ph);
const firstIndex = (text, t) => text.search(spanRegex(t));

// Keep only model spans that really occur in the text (models sometimes invent or paraphrase).
export function groundSpans(text, spans, by = "model") {
  const ok = [], invented = [];
  for (const s of spans || []) {
    const t = String(s?.text || "").trim().replace(/^["'“”‘’]+|["'“”‘’.,;:]+$/g, "");
    if (t.length < 2) continue;
    const type = TYPES.includes(s?.type) ? s.type : guessType(t);
    (occursIn(text, t) ? ok : invented).push({ text: t, type, by });
  }
  return { ok, invented };
}

// The fast on-device prompt answers with plain lines ("PERSON: Kevin Liu"); JSON-constrained
// output was 6x slower on a real Mac (1.9 s vs 10-12 s per text) with no accuracy gain.
const ORG_HINT = /(?:\b(?:Inc|LLC|Ltd|Corp|Corporation|Co|Company|Clinic|Hospital|Bank|Group|Partners|Logistics|University|College|School|Foundation|Agency|Associates|Holdings|Labs?|Studio|Systems|Technologies|Capital|Fund|Trust|Law|Legal|Insurance|Health|Medical|Center|Centre)\b|&)/;
export function guessType(t) {
  if (/^\d/.test(t)) return "ADDRESS";
  return ORG_HINT.test(t) ? "ORG" : "PERSON";
}
export function parseNameList(raw) {
  const out = [];
  for (let line of String(raw || "").split("\n")) {
    line = line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").trim();
    if (!line || /^(none|n\/a|no (?:names|entities))\.?$/i.test(line)) continue;
    const m = line.match(/^(PERSON|ORG|ORGANIZATION|COMPANY|ADDRESS)\s*[:\-–]\s*(.+)$/i);
    if (m) {
      const k = m[1].toUpperCase();
      out.push({ text: m[2].trim(), type: k === "ADDRESS" ? "ADDRESS" : k === "PERSON" ? "PERSON" : "ORG" });
    } else out.push({ text: line, type: guessType(line) });
  }
  return out;
}

// The on-device model sometimes returns a near-miss of a name that IS in the text
// (seen on a real Mac: "Marvin Liu" returned for "Kevin Liu", so Kevin Liu leaked).
// Leaking is worse than over-masking, so map each invented PERSON/ORG span to the
// capitalized phrase(s) in the text that share one of its distinctive words.
const NOT_NAME = new Set(["The", "A", "An", "Dr", "Mr", "Mrs", "Ms", "Mx", "Prof", "Hi", "Hello", "Dear", "Please",
  "Patient", "Customer", "Client", "Our", "Her", "His", "Their", "My", "Your", "Best", "Regards", "Thanks", "Inc", "LLC", "Ltd", "Co"]);
const CAP = "[A-Z][A-Za-z'’-]+";
const COMMON_CAPS = new Set(["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday",
  "January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December",
  "MRI", "CEO", "CFO", "CTO", "HR", "Senior Analyst", "Performance", "Insurance", "Thank", "Thanks"]);

export function repairNearMisses(text, invented) {
  const out = [];
  for (const s of invented) {
    if (!["PERSON", "ORG"].includes(s.type)) continue;
    const words = (s.text.match(new RegExp(`\\b${CAP}\\b`, "g")) || []).filter((w) => !NOT_NAME.has(w) && w.length >= 3);
    for (const w of words) {
      const re = new RegExp(`(?:\\b(${CAP})\\s+)?\\b${escapeRe(w)}\\b(?:\\s+(${CAP}))?`, "g");
      for (const m of text.matchAll(re)) {
        let phrase = m[0];
        if (m[1] && NOT_NAME.has(m[1])) phrase = phrase.slice(m[1].length).trimStart();
        if (m[2] && NOT_NAME.has(m[2])) phrase = phrase.slice(0, phrase.length - m[2].length).trimEnd();
        if (phrase.trim().length >= 3) out.push({ text: phrase.trim(), type: s.type, by: "repair" });
      }
    }
  }
  return out;
}

// Merge, drop exact duplicates and spans fully contained in a longer kept span.
export function mergeSpans(spans) {
  const sorted = [...spans].sort((a, b) => b.text.length - a.text.length);
  const kept = [];
  for (const s of sorted) {
    if (kept.some((k) => k.text === s.text || k.text.includes(s.text))) continue;
    kept.push(s);
  }
  return kept;
}

// Replace every occurrence with [TYPE_n]; same value -> same placeholder.
export function mask(text, spans) {
  const map = new Map(); // placeholder -> original
  const counters = {};
  const kept = mergeSpans(spans).filter((s) => occursIn(text, s.text));
  // Number placeholders in reading order ([PERSON_1] is the first person in the text)...
  const byPosition = [...kept].sort((a, b) => firstIndex(text, a.text) - firstIndex(text, b.text));
  const phOf = new Map();
  for (const s of byPosition) {
    counters[s.type] = (counters[s.type] || 0) + 1;
    phOf.set(s, `[${s.type}_${counters[s.type]}]`);
  }
  // ...but replace longest first so "Grace Liu" is not broken up by a shorter span.
  let masked = text;
  for (const s of kept) {
    if (!occursIn(masked, s.text)) continue;
    map.set(phOf.get(s), s.text);
    masked = replaceSpan(masked, s.text, phOf.get(s));
  }
  return { masked, map };
}

// Restore on this device. Tolerates the cloud model writing "[person_1]", "PERSON_1" or "[ PERSON_1 ]".
// Spaces are only swallowed INSIDE brackets, never around a bare PERSON_1.
const PH_RE = new RegExp(`\\[\\s*(${TYPES.join("|")})_(\\d+)\\s*\\]|\\b(${TYPES.join("|")})_(\\d+)\\b`, "gi");
const phKey = (m) => `[${(m[1] || m[3]).toUpperCase()}_${m[2] || m[4]}]`;
export function unmask(text, map) {
  return String(text).replace(PH_RE, (...m) => map.get(phKey(m)) ?? m[0]);
}
export function droppedPlaceholders(reply, map) {
  const seen = new Set([...String(reply).matchAll(PH_RE)].map(phKey));
  return [...map.keys()].filter((ph) => !seen.has(ph));
}

// Capitalized word pairs still visible after masking: shown to the user as "maybe a name?".
// Every adjacent pair is checked, so "Patient Grace Liu" still yields "Grace Liu".
export function suggestions(masked) {
  const out = new Set();
  const words = [...masked.matchAll(new RegExp(`\\b${CAP}\\b`, "g"))];
  const nameLike = (w) => !NOT_NAME.has(w) && !COMMON_CAPS.has(w);
  for (let k = 0; k + 1 < words.length; k++) {
    const a = words[k], b = words[k + 1];
    const gap = masked.slice(a.index + a[0].length, b.index);
    if (!/^[ \t]+$/.test(gap)) continue; // must be separated by spaces only
    if (nameLike(a[0]) && nameLike(b[0]) && !COMMON_CAPS.has(`${a[0]} ${b[0]}`)) out.add(`${a[0]} ${b[0]}`);
  }
  return [...out];
}

// What is still visible after masking (for the "did anything leak?" check).
export function leaks(masked, expected) {
  return expected.filter((e) => masked.includes(e));
}

// Scoring helper for the lab: an expected value counts as caught if a found span overlaps it.
export function score(expected, found) {
  const caught = expected.filter((e) => found.some((f) => f.text.includes(e) || (e.includes(f.text) && f.text.length >= 3)));
  const missed = expected.filter((e) => !caught.includes(e));
  const extra = found.filter((f) => !expected.some((e) => f.text.includes(e) || e.includes(f.text)));
  return { caught, missed, extra };
}
