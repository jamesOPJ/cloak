// Redaction core: rule detectors + merging model spans + placeholder mapping.
// Pure functions, no Firebase import, so it can be unit-tested in Node.

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const TYPES = ["PERSON", "ORG", "EMAIL", "PHONE", "MONEY", "ACCOUNT", "ID", "ADDRESS", "DOB", "SECRET", "HIDDEN"];
// "CUSTOM" spans come from the user's own rules and carry their replacement word in `label`.

// Fixed-format detectors: cheap, deterministic, never leave the device.
// LABEL(...) matches "Password: x", "**Password:** x", "Password - x", "CVV 731": markdown bold/italics
// between the label and the value broke the first version of these rules on a real letter.
const MD = "(?:\\*\\*|__|\\*|_)?";
// Separator optional: only for values with a strict shape (digits, dates), e.g. "CVV 731", "Ext. 2216".
const LABEL = (words) => `(?<=\\b(?:${words})\\.?\\s*${MD}\\s*[:#\\-–]?\\s*${MD}\\s*)`;
// Separator required: for free-form values. Without it, prose like "change this password the first time"
// turned "the" into a password and hid every "the" in a real letter.
const LABEL_SEP = (words) => `(?<=\\b(?:${words})\\.?\\s*${MD}\\s*[:=]\\s*${MD}\\s*)`;
const MONTH = "(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\\.?";
const SECRET_WORDS = "(?:Temporary |Temp |One-time |New )?(?:Password|Passcode|Passphrase|PIN|CVV2?|CVC|Security Code|API Key|" +
  "Secret(?: Key)?|Access (?:Token|Code)|Token|OTP)";
const ID_WORDS = "National ID(?: No| Number)?|ID (?:No|Number|Card)|Passport(?: No| Number)?|SSN|Social Security(?: No| Number)?|" +
  "Employee ID|Staff ID|Member(?:ship)? (?:No|ID|Number)|Policy (?:No|Number)|Account (?:No|Number)|Acct(?: No)?|" +
  "(?:Medical )?Record (?:No|Number)|MRN|Ref(?:erence)? (?:No|Number)|Case (?:No|Number)|Invoice (?:No|Number)|" +
  "Order (?:No|Number)|Contract (?:No|Number)|Tax ID|VAT (?:No|Number)|License (?:No|Number)|Username|User ?name|User ID|Login";
const RULES = [
  ["EMAIL", /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g],
  ["PHONE", /(?:\+?\d{1,2}[\s.-]?)?(?:\(\d{3}\)|\b\d{3})[\s.-]?\d{3}[\s.-]?\d{4}\b/g],
  // international numbers always start with "+": +886 938-271-604, +44 20 7946 0958
  ["PHONE", /\+\d{1,3}[\s.-]?(?:\(\d{1,4}\)[\s.-]?)?\d{1,4}(?:[\s.-]\d{2,4}){1,4}\b/g],
  ["PHONE", new RegExp(LABEL("Mobile|Mob|Phone|Tel|Telephone|Cell|Fax|Ext|Extension") + "\\+?\\d(?:[\\d().-]|\\s(?=[\\d(]))*\\d", "gi")],
  ["MONEY", /[$€£]\s?\d{1,3}(?:,\d{3})*(?:\.\d+)?(?:\s?(?:k|K|m|M|million|billion))?|\b\d+(?:\.\d+)?\s?(?:USD|EUR|GBP)\b/g],
  ["ACCOUNT", /\b\d{4}[- ]\d{4}[- ]\d{3,4}(?:[- ]\d{1,4})?\b|\b\d{12,19}\b/g],
  ["ACCOUNT", /(?<=\b(?:ending(?: in)?|ends in|last four(?: digits)?)\s+)\d{4}\b/gi],
  ["ACCOUNT", new RegExp(LABEL("Expiry|Expires|Exp|Expiration(?: Date)?|Valid Thru|Valid Through") + "\\d{1,2}\\s?\\/\\s?\\d{2,4}", "gi")],
  // credentials: the value right after the label, including `backticked` values
  ["SECRET", new RegExp(LABEL_SEP(SECRET_WORDS) + "(?:`[^`\\n]+`|[^\\s`]+)", "gi")],
  ["SECRET", new RegExp(LABEL(SECRET_WORDS) + "(?:`[^`\\n]+`|(?=[^\\s`]*\\d)[^\\s`]{3,})", "gi")], // "CVV 731", "PIN 4321"
  ["ID", /\b[A-Z]{1,4}-\d{3,}(?:-\d+)*\b|\b[A-Z]{2,4}-\d{3}-\d{3,}\b/g],
  ["ID", /(?<=\b(?:MRN|SSN|ID|No\.|number|#)\s*:?\s*)[A-Z0-9][A-Z0-9-]{3,}\b/g],
  ["ID", new RegExp(LABEL_SEP(ID_WORDS) + "[A-Za-z0-9][\\w.@-]*[A-Za-z0-9]", "gi")],
  ["ID", new RegExp(LABEL(ID_WORDS) + "(?=[\\w.@-]*\\d)[A-Za-z0-9][\\w.@-]{2,}[A-Za-z0-9]", "gi")], // no separator: needs a digit
  ["ADDRESS", /\b\d{1,5}\s+(?:[A-Z][a-z]+\s){1,3}(?:Ave|Avenue|St|Street|Rd|Road|Blvd|Lane|Ln|Dr|Drive|Way|Court|Ct)\b\.?(?:,\s*[A-Z][a-z]+(?:\s[A-Z][a-z]+)*)?(?:,\s*[A-Z]{2}\s+\d{5})?/g],
  ["DOB", new RegExp(LABEL("DOB|D\\.O\\.B|Date of Birth|Birth ?Date|Birthday|Born(?: on)?") +
    `(?:${MONTH}\\s+\\d{1,2},?\\s+\\d{4}|\\d{1,2}\\s+${MONTH}\\s+\\d{4}|\\d{1,2}[/.-]\\d{1,2}[/.-]\\d{2,4}|\\d{4}-\\d{2}-\\d{2})`, "gi")],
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
const KIND = { PERSON: "PERSON", NAME: "PERSON", ORG: "ORG", ORGANIZATION: "ORG", COMPANY: "ORG", ADDRESS: "ADDRESS" };
const KIND_RE = "(PERSON|NAME|ORG|ORGANIZATION|COMPANY|ADDRESS)";
// Accepts the formats Gemini Nano actually produces: "ORG: Acme", "TYPE: ORG, Acme" (seen on a real Mac),
// "Acme (ORG)", bullets/numbers, and several items joined with "|" or ";" on one line.
export function parseNameList(raw) {
  const out = [];
  for (let line of String(raw || "").split("\n")) {
    line = line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").replace(/^type\s*[:\-–]\s*/i, "").trim();
    if (!line || /^(none|n\/a|no (?:names|entities))\.?$/i.test(line)) continue;
    let kind = null, value = line;
    let m = line.match(new RegExp(`^${KIND_RE}\\s*[:\\-–,]\\s*(.+)$`, "i"));
    if (m) { kind = KIND[m[1].toUpperCase()]; value = m[2]; }
    else if ((m = line.match(new RegExp(`^(.+?)\\s*\\(${KIND_RE}\\)$`, "i")))) { kind = KIND[m[2].toUpperCase()]; value = m[1]; }
    for (let v of value.split(/\s*[|;]\s*/)) {
      v = v.trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g, "");
      if (!v || /[<>]/.test(v)) continue; // "<name>" echoed from the prompt
      out.push({ text: v, type: kind || guessType(v) });
    }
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
// Capitalized words that are common in business text and say nothing about who or which company.
const COMMON_WORDS = new Set(("Division Department Dept Resources Human Team Group Office Center Centre Unit Section Ext Extension " +
  "Project Program Programme Manager Director Officer Assistant Senior Junior Lead Head Chief Vice President Committee Board " +
  "Meeting Report Policy Order Purchase Invoice Contract Agreement Request Review Quarter Annual Monthly Weekly Daily Summary " +
  "Update Notice Subject Re Fwd Sincerely Staff Employee Supplier Vendor Service Services Support Sales Marketing Finance " +
  "Accounting Legal Operations Engineering Production Quality Logistics Procurement Payroll Benefits Training Safety Security " +
  "Customer Client Patient Building Floor Room Suite Street Road Avenue North South East West New Inc Ltd LLC Corp Co Company " +
  "Corporation Account Number Insurance Member Date Time Phone Email Address Name National Medical Record Corporate Travel " +
  "Card System Access Confidential Registered Birth Mobile Salary Adjustment Sick Leave Approval Bank Branch Holder Username " +
  "Temporary Password Disclosure Compensation Notice Reminder Expiry Bonus Payroll Director Assistant Regards Dear").split(" "));
const COMMON_CAPS = new Set(["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday",
  "January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December",
  "MRI", "CEO", "CFO", "CTO", "HR", "Senior Analyst", "Performance", "Insurance", "Thank", "Thanks"]);

export function repairNearMisses(text, invented) {
  const out = [];
  for (const s of invented) {
    if (!["PERSON", "ORG"].includes(s.type)) continue;
    // Only repair things shaped like a name: 1-5 capitalized words, no digits, @, | or commas.
    if (!/^[A-Z][A-Za-z'’.&-]*(?:\s+[A-Z&][A-Za-z'’.&-]*){0,4}$/.test(s.text)) continue;
    const words = (s.text.match(new RegExp(`\\b${CAP}\\b`, "g")) || [])
      .filter((w) => !NOT_NAME.has(w) && !COMMON_WORDS.has(w) && w.length >= 3);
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


// A found full name also hides its parts where they appear alone: "Yi-Wen Chen" -> "Dear Yi-Wen," (seen leak on
// a real Mac). Parts shorter than 3 letters, titles and common words are skipped.
export function nameParts(text, spans) {
  const out = [];
  for (const s of spans) {
    if (s.type !== "PERSON") continue;
    for (const w of s.text.split(/[\s,]+/)) {
      const t = w.replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, "");
      if (t.length < 3 || !/^[A-Z]/.test(t) || NOT_NAME.has(t) || COMMON_WORDS.has(t) || COMMON_CAPS.has(t)) continue;
      if (t === s.text || !occursIn(text, t) || out.some((o) => o.text === t)) continue;
      out.push({ text: t, type: "PERSON", by: s.by || "model" });
    }
  }
  return out;
}

// User-defined rules: each group maps several words to one replacement word chosen by the user.
// Matching is case-insensitive and whole-word; the cloud sees the replacement word itself.
const PH_SHAPE = /\[\s*[A-Za-z]+_\d+\s*\]/;
export function validGroups(groups) {
  return (groups || [])
    .map((g) => ({
      replace: String(g?.replace || "").trim(),
      words: [...new Set((g?.words || []).map((w) => String(w).trim()).filter((w) => w.length >= 2))],
      restore: g?.restore !== false,
    }))
    .filter((g) => g.replace && !PH_SHAPE.test(g.replace) && g.words.length && !g.words.some((w) => w.toLowerCase() === g.replace.toLowerCase()));
}
export function customSpans(text, groups) {
  const out = [], claimed = [];
  const all = validGroups(groups).flatMap((g) => g.words.map((w) => [w, g]));
  // longer words first, so "Acme Corp" claims its place before "Acme" can match inside it
  for (const [w, g] of all.sort((a, b) => b[0].length - a[0].length)) {
    const pre = /^[A-Za-z0-9]/.test(w) ? "(?<![A-Za-z0-9])" : "";
    const post = /[A-Za-z0-9]$/.test(w) ? "(?![A-Za-z0-9])" : "";
    for (const m of text.matchAll(new RegExp(pre + escapeRe(w) + post, "gi"))) {
      const a = m.index, b = a + m[0].length;
      if (claimed.some(([x, y]) => a < y && x < b)) continue;
      claimed.push([a, b]);
      if (!out.some((o) => o.text === m[0] && o.label === g.replace)) out.push({ text: m[0], type: "CUSTOM", label: g.replace, restore: g.restore, by: "custom" });
    }
  }
  return out.sort((p, q) => text.indexOf(p.text) - text.indexOf(q.text));
}

// Mask by marking non-overlapping intervals on the ORIGINAL text, then rebuilding it once.
//  - user rules (spans with a label) claim their positions first, then longer spans before shorter ones;
//  - a short span still covers its own separate occurrences ("Liu" in "Mr. Liu" after "Kevin Liu");
//  - nothing is ever replaced inside an inserted placeholder.
// Same value -> same placeholder; [TYPE_n] numbered in reading order; user rules use their own word.
export function mask(text, spans) {
  const uniq = [];
  for (const s of spans) if (s?.text && !uniq.some((u) => u.text === s.text && u.label === s.label)) uniq.push(s);
  const order = [...uniq].sort((a, b) => (b.label ? 1 : 0) - (a.label ? 1 : 0) || b.text.length - a.text.length);
  const taken = []; // [start, end, span]
  for (const s of order) {
    for (const m of text.matchAll(spanRegex(s.text))) {
      const a = m.index, b = m.index + m[0].length;
      if (!taken.some(([x, y]) => a < y && x < b)) taken.push([a, b, s]);
    }
  }
  taken.sort((p, q) => p[0] - q[0]);
  const pieces = [];           // [start, end, placeholder] over the ORIGINAL text, for row-aligned display
  const map = new Map();       // placeholder -> original
  const noRestore = new Set(); // user words whose real value must not be put back
  const phOfValue = new Map();
  const counters = {};
  // `sameAs`: the user said this text is the same thing as an already hidden value ("Kev" = "Kevin Liu"),
  // so it gets that value's placeholder, and restoring gives the full value.
  const targetOf = (s) => (s.sameAs ? uniq.find((u) => u.text === s.sameAs && !u.sameAs) : null);
  let masked = "", last = 0;
  for (const [a, b, s0] of taken) {
    const s = targetOf(s0) || s0;
    const key = (s.label ? "L:" + s.label : "T:" + s.type) + "\u0000" + s.text;
    let ph = phOfValue.get(key);
    if (!ph) {
      if (s.label) ph = s.label;
      else { counters[s.type] = (counters[s.type] || 0) + 1; ph = `[${s.type}_${counters[s.type]}]`; }
      phOfValue.set(key, ph);
      if (!map.has(ph)) map.set(ph, s.text); // a user word restores to the first variant that appears
      if (s.label && s.restore === false) noRestore.add(ph);
    }
    masked += text.slice(last, a) + ph;
    pieces.push([a, b, ph]);
    last = b;
  }
  masked += text.slice(last);
  return { masked, map, noRestore, pieces };
}

// Restore on this device. Tolerates the cloud model writing "[person_1]", "PERSON_1" or "[ PERSON_1 ]".
// Spaces are only swallowed INSIDE brackets, never around a bare PERSON_1.
const PH_RE = new RegExp(`\\[\\s*(${TYPES.join("|")})_(\\d+)\\s*\\]|\\b(${TYPES.join("|")})_(\\d+)\\b`, "gi");
const phKey = (m) => `[${(m[1] || m[3]).toUpperCase()}_${m[2] || m[4]}]`;
const isTypePh = (k) => /^\[[A-Z]+_\d+\]$/.test(k);
export function unmask(text, map, noRestore = new Set()) {
  let out = String(text).replace(PH_RE, (...m) => map.get(phKey(m)) ?? m[0]);
  for (const [label, original] of map) {
    if (isTypePh(label) || noRestore.has(label)) continue;
    out = out.replace(spanRegex(label), () => original);
  }
  return out;
}
export function droppedPlaceholders(reply, map) {
  const seen = new Set([...String(reply).matchAll(PH_RE)].map(phKey));
  return [...map.keys()].filter((ph) => (isTypePh(ph) ? !seen.has(ph) : !occursIn(String(reply), ph)));
}

// Capitalized word pairs still visible after masking: shown to the user as "maybe a name?".
// Every adjacent pair is checked, so "Patient Grace Liu" still yields "Grace Liu".
export function suggestions(masked) {
  const out = new Set();
  const words = [...masked.matchAll(new RegExp(`\\b${CAP}\\b`, "g"))];
  // ALL-CAPS words are headings ("ADDRESSEE ONLY"), not names
  const nameLike = (w) => !NOT_NAME.has(w) && !COMMON_CAPS.has(w) && !COMMON_WORDS.has(w) && !/^[A-Z][A-Z'’-]+$/.test(w);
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

// Cloak's on-device name check is English-only. Any run of letters from a non-Latin script that is still
// VISIBLE (not covered by a placeholder or a user rule) cannot have been checked for names.
// Greek is allowed so units like "5 μg" do not trigger it.
const FOREIGN_RUN = /(?:(?![\p{Script=Latin}\p{Script=Greek}])\p{L})+/gu;
export function unsupportedRuns(visibleText) {
  return [...new Set(String(visibleText).match(FOREIGN_RUN) || [])];
}

// Type for text the user hides by hand: names keep a name type; anything else is neutral [HIDDEN_n].
export function userType(t) {
  if (/\d/.test(t)) return "ID";
  if (/^[A-Z]/.test(t)) return guessType(t);
  return "HIDDEN";
}

// ---------- row-aligned (diff-style) display ----------
// Rows break at newlines and at sentence ends, never inside a hidden value, so the original and the cloud
// version can be shown side by side one sentence per row: long texts never drift out of alignment.
const ABBR = new Set(("Dr Mr Mrs Ms Mx Prof St Ave Rd Blvd Inc Ltd Co Corp Jr Sr No vs etc Ext Dept Fig Jan Feb Mar Apr " +
  "Jun Jul Aug Sep Sept Oct Nov Dec Mon Tue Wed Thu Fri Sat Sun approx est Approx Ref Exp exp Sec Dist Fl Bldg Tel Ph Attn Encl").split(" "));
export function rowRanges(text, pieces = []) {
  const inside = (i) => pieces.some(([a, b]) => i > a && i < b);
  const rows = [];
  let start = 0;
  const push = (end, para) => { rows.push({ start, end, para }); };
  let para = true;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\n") { push(i, para); start = i + 1; para = true; continue; }
    if (!".?!".includes(ch) || inside(i)) continue;
    let j = i + 1;
    while (j < text.length && `"'”’)]`.includes(text[j])) j++;
    let k = j;
    while (k < text.length && (text[k] === " " || text[k] === "\t")) k++;
    if (k === j || k >= text.length || !/[A-Z0-9"“'‘(\[]/.test(text[k]) || inside(k)) continue;
    if (ch === ".") {
      const word = (text.slice(start, i).match(/([A-Za-z]+)$/) || [])[1] || "";
      if (ABBR.has(word) || word.length === 1) continue; // "Dr. Ortiz", "J. Smith"
      // list numbers at the start of a line: "1. Salary", "**2. Sick Leave**"
      const lineStart = text.lastIndexOf("\n", i) + 1;
      if (/^[\s*_#>-]*\d{1,3}$/.test(text.slice(lineStart, i))) continue;
    }
    push(k, para); // trailing spaces stay with the sentence, so rows concatenate back to the text
    start = k; para = false; i = k - 1;
  }
  push(text.length, para);
  return rows;
}
// Each row: the original slice and the same slice as the cloud sees it.
export function alignedRows(text, pieces = []) {
  const rel = pieces.filter(([a]) => a < text.length);
  return rowRanges(text, rel).map(({ start, end, para }) => {
    let masked = "", pos = start;
    const segs = []; // original text in pieces: { t, ph } where ph is set for parts the cloud won't see
    for (const [a, b, ph] of rel) {
      if (b <= start || a >= end) continue;
      if (a > pos) segs.push({ t: text.slice(pos, a), ph: null });
      segs.push({ t: text.slice(a, b), ph });
      masked += text.slice(pos, a) + ph;
      pos = b;
    }
    if (end > pos) segs.push({ t: text.slice(pos, end), ph: null });
    masked += text.slice(pos, end);
    return { orig: text.slice(start, end), masked, para, segs };
  });
}

// A model span made only of common words ("Company", "HR Division") hides nothing private and reads badly.
export function isGeneric(t) {
  const words = String(t).split(/[\s,]+/).filter(Boolean);
  return words.length > 0 && words.every((w) => NOT_NAME.has(w) || COMMON_WORDS.has(w) || COMMON_CAPS.has(w) || /^[a-z]/.test(w));
}

// ---------- what changed between the original and the answer (word level, like track changes) ----------
const STOP = new Set(("the a an and or but of to in on at for with by from as into onto upon about over under your you yours we our us " +
  "it its is are was were be been being will would can could shall should may might must this that these those there here " +
  "please thank thanks if any all each also not no so than then very just more most such have has had do does did").split(" "));
const normWord = (t) => t.replace(/^[*_"'“”‘’(\[]+|[*_"'“”‘’)\].,;:!?]+$/g, "").toLowerCase();
// Returns token lists for both texts with `changed` flags, plus the share of words kept.
// Returns null for very long texts (the comparison is quadratic).
export function wordDiff(a, b, maxWords = 1500) {
  const ta = String(a).match(/\S+|\s+/g) || [], tb = String(b).match(/\S+|\s+/g) || [];
  const wa = [], wb = [];
  ta.forEach((t, i) => { if (/\S/.test(t)) wa.push(i); });
  tb.forEach((t, i) => { if (/\S/.test(t)) wb.push(i); });
  const n = wa.length, m = wb.length;
  if (n > maxWords || m > maxWords) return null;
  const na = wa.map((i) => normWord(ta[i])), nb = wb.map((i) => normWord(tb[i]));
  const W = m + 1, dp = new Uint16Array((n + 1) * W);
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      dp[i * W + j] = na[i] === nb[j] ? dp[(i + 1) * W + j + 1] + 1 : Math.max(dp[(i + 1) * W + j], dp[i * W + j + 1]);
  const pairs = []; // matched word positions [i in wa, j in wb]
  for (let i = 0, j = 0; i < n && j < m;) {
    if (na[i] === nb[j]) { pairs.push([i, j]); i++; j++; }
    else if (dp[(i + 1) * W + j] >= dp[i * W + j + 1]) i++;
    else j++;
  }
  const rawKept = pairs.length / Math.max(1, Math.max(n, m));
  // Heavy rewrites: a lone "the"/"your" matched far away is noise and makes the highlight look speckled.
  // Keep a matched run only if it is 3+ words long or contains a meaningful word. Light edits stay exact.
  let kept = pairs;
  if (rawKept < 0.7) {
    kept = [];
    for (let k = 0; k < pairs.length;) {
      let e = k + 1;
      while (e < pairs.length && pairs[e][0] === pairs[e - 1][0] + 1 && pairs[e][1] === pairs[e - 1][1] + 1) e++;
      const run = pairs.slice(k, e);
      if (run.length >= 3 || run.some(([i]) => na[i].length >= 4 && !STOP.has(na[i]))) kept.push(...run);
      k = e;
    }
  }
  const keepA = new Set(kept.map(([i]) => wa[i])), keepB = new Set(kept.map(([, j]) => wb[j]));
  const mark = (tokens, keep) => tokens.map((t, i) => ({ t, changed: /\S/.test(t) && !keep.has(i) }));
  return { a: mark(ta, keepA), b: mark(tb, keepB), kept: kept.length / Math.max(1, Math.max(n, m)), light: rawKept >= 0.7 };
}

// What the answer left out, grouped by kind, for a warning like "left out 2 ID numbers, 1 date of birth".
const KIND_NAME = { PERSON: ["name", "names"], ORG: ["organisation", "organisations"], EMAIL: ["email", "emails"],
  PHONE: ["phone number", "phone numbers"], MONEY: ["amount", "amounts"], ACCOUNT: ["account or card detail", "account or card details"],
  ID: ["ID number", "ID numbers"], ADDRESS: ["address", "addresses"], DOB: ["date of birth", "dates of birth"],
  SECRET: ["password or code", "passwords or codes"], HIDDEN: ["hidden item", "hidden items"], CUSTOM: ["word from your rules", "words from your rules"] };
export function describeDropped(dropped) {
  const counts = {};
  for (const ph of dropped) {
    const type = (ph.match(/^\[([A-Z]+)_\d+\]$/) || [])[1] || "CUSTOM";
    counts[type] = (counts[type] || 0) + 1;
  }
  return Object.entries(counts).sort((a, b) => b[1] - a[1])
    .map(([t, n]) => `${n} ${(KIND_NAME[t] || KIND_NAME.HIDDEN)[n === 1 ? 0 : 1]}`).join(", ");
}

// ---------- side-by-side diff like an IDE: sentence rows paired, gaps padded, one scroll ----------
const normRow = (t) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
// Returns rows { kind: "same" | "mod" | "del" | "ins", a, b, aNo, bNo, words? } where a/b are sentence rows
// (null on the padded side). Unchanged sentences line up; changed ones are paired in order; extra ones
// get an empty row on the other side, so everything below stays aligned.
export function alignRows(aText, bText, maxRows = 2000) {
  const split = (t) => rowRanges(t).map((r) => t.slice(r.start, r.end));
  const A = split(aText), B = split(bText);
  const n = A.length, m = B.length;
  if (n > maxRows || m > maxRows) return null;
  const na = A.map(normRow), nb = B.map(normRow);
  const W = m + 1, dp = new Uint32Array((n + 1) * W);
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      dp[i * W + j] = na[i] === nb[j] ? dp[(i + 1) * W + j + 1] + 1 : Math.max(dp[(i + 1) * W + j], dp[i * W + j + 1]);
  const out = [];
  let i = 0, j = 0, delQ = [], insQ = [];
  const flush = () => {
    const k = Math.min(delQ.length, insQ.length);
    for (let x = 0; x < k; x++) {
      const d = wordDiff(A[delQ[x]], B[insQ[x]]);
      out.push({ kind: "mod", a: A[delQ[x]], b: B[insQ[x]], aNo: delQ[x] + 1, bNo: insQ[x] + 1, words: d });
    }
    for (let x = k; x < delQ.length; x++) out.push({ kind: "del", a: A[delQ[x]], b: null, aNo: delQ[x] + 1, bNo: null });
    for (let x = k; x < insQ.length; x++) out.push({ kind: "ins", a: null, b: B[insQ[x]], aNo: null, bNo: insQ[x] + 1 });
    delQ = []; insQ = [];
  };
  while (i < n || j < m) {
    if (i < n && j < m && na[i] === nb[j]) { flush(); out.push({ kind: "same", a: A[i], b: B[j], aNo: i + 1, bNo: j + 1 }); i++; j++; }
    else if (j >= m || (i < n && dp[(i + 1) * W + j] >= dp[i * W + j + 1])) delQ.push(i++);
    else insQ.push(j++);
  }
  flush();
  return out;
}
