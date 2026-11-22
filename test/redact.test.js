import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ruleSpans, groundSpans, parseNameList, guessType, repairNearMisses, mask, unmask,
  droppedPlaceholders, suggestions, leaks, occursIn, customSpans, unsupportedRuns, rowRanges, alignedRows, nameParts, isGeneric, wordDiff, describeDropped, alignRows,
  parseTopicList, groundTopics, topicRuleSpans, uncoveredIn, describeTypes,
  parseTable, looksLikeHeader, nameColumn, cleanEntries, validLists, listSpans, codeName, nameClusters, inlineDiff, mergeTopics,
} from "../src/redact.js";
import { SAMPLES } from "./samples.js";

// What the fast on-device prompt is expected to return for each sample (names, orgs, addresses only).
const IDEAL_NAMES = {
  "Legal email": "PERSON: Margaret\nORG: Hollister & Vance\nPERSON: Daniel Okafor\nPERSON: Diana Reyes",
  "HR review": "PERSON: Priya Raman\nORG: Northwind Logistics\nPERSON: Tom Becker",
  "Support ticket": "PERSON: Luis Fernandez\nADDRESS: 2217 Maple Ave, Austin, TX 78704",
  "Clinic admin": "PERSON: Grace Liu\nPERSON: Samuel Ortiz\nORG: Bayview Clinic\nPERSON: Kevin Liu",
  // Real Gemini Nano output seen on a Mac (11-14): it copied "TYPE" from the prompt and joined items with "|".
  "Purchasing email": "TYPE: PERSON, Zhihao\nTYPE: ORG, Chengguang Semiconductor\nTYPE: ORG, HR Division\nTYPE: ADDRESS, Ext. 2216 | zhihao.lin@hengyuan.example\nTYPE: PERSON, Mei Chen\nTYPE: ORG, Hengyuan Electronics",
  // What Nano found in the user's run (it found full names but not "Dear Yi-Wen,").
  "HR letter": "ORG: Hengyuan Technology Co., Ltd\nPERSON: Yi-Wen Chen\nADDRESS: 4F, No. 6, Lane 188, Sec. 1, Wenhua Rd., Banqiao Dist., New Taipei City\n" +
    "ORG: Shuguang Commercial Bank, Banqiao Branch\nPERSON: Chen, Yi-Wen\nORG: Taipei Heng-An Hospital\nORG: Chengguang Semiconductor\nPERSON: Chih-Hao Lin\nORG: Project Blue Whale",
  "Developer paste": "None",
  "Payment details": "None",
  "ID numbers": "None",
};

function pipeline(text, modelRaw) {
  const g = groundSpans(text, parseNameList(modelRaw));
  const spans = [...ruleSpans(text), ...g.ok, ...repairNearMisses(text, g.invented)];
  return mask(text, [...spans, ...nameParts(text, spans)]);
}

test("rules catch every fixed-format value and no names", () => {
  for (const s of SAMPLES) {
    const found = ruleSpans(s.text).map((x) => x.text);
    for (const f of found) assert.ok(s.expected.some((e) => f.includes(e) || e.includes(f)), `rule false positive: ${f}`);
  }
  const { masked } = mask(SAMPLES[0].text, ruleSpans(SAMPLES[0].text));
  assert.deepEqual(leaks(masked, ["$185,000", "4471-2290-118", "(415) 555-0142", "d.reyes@hollistervance.example"]), []);
  assert.ok(masked.includes("Daniel Okafor"), "names are the on-device model's job");
});

test("rules + ideal on-device list leak nothing on all samples, and restore exactly", () => {
  for (const s of SAMPLES) {
    const { masked, map } = pipeline(s.text, IDEAL_NAMES[s.name]);
    assert.deepEqual(leaks(masked, s.expected), [], s.name);
    assert.equal(unmask(masked, map), s.text, s.name);
  }
});

test("parseNameList: prefixes, bullets, missing prefix, 'None'", () => {
  assert.deepEqual(parseNameList("- PERSON: Kevin Liu\n2. ORG – Bayview Clinic\nAddress: 12 Oak St\nDiana Reyes\nNone"), [
    { text: "Kevin Liu", type: "PERSON" },
    { text: "Bayview Clinic", type: "ORG" },
    { text: "12 Oak St", type: "ADDRESS" },
    { text: "Diana Reyes", type: "PERSON" },
  ]);
  assert.equal(guessType("Hollister & Vance"), "ORG");
  assert.equal(guessType("2217 Maple Ave"), "ADDRESS");
});

test("model spans count only as whole words", () => {
  assert.equal(occursIn("Also see the report", "Al"), false);
  const g = groundSpans("Also see Al tomorrow", [{ text: "Al", type: "PERSON" }]);
  assert.equal(g.ok.length, 1);
  const { masked } = mask("Also see Al tomorrow", g.ok);
  assert.equal(masked, "Also see [PERSON_1] tomorrow");
});

test("real Mac failure: 'Marvin Liu' returned for 'Kevin Liu' is repaired, not leaked", () => {
  const s = SAMPLES[3];
  const raw = "PERSON: Grace Liu\nPERSON: Samuel Ortiz\nORG: Bayview Clinic\nPERSON: Marvin Liu";
  const g = groundSpans(s.text, parseNameList(raw));
  const before = mask(s.text, [...ruleSpans(s.text), ...g.ok]);
  assert.deepEqual(leaks(before.masked, s.expected), ["Kevin Liu"], "the failure reproduces without repair");
  const { masked } = pipeline(s.text, raw);
  assert.deepEqual(leaks(masked, s.expected), []);
  assert.ok(masked.startsWith("Patient [PERSON_1]"), "'Patient' is not swallowed into the name");
});

test("an invented name with no shared word adds nothing", () => {
  assert.deepEqual(repairNearMisses(SAMPLES[3].text, [{ text: "John Smith", type: "PERSON" }]), []);
});

test("placeholders are numbered in reading order and reused for repeats", () => {
  const { masked, map } = mask("Ann met Bob. Bob paid Ann $5,000.", [
    { text: "Bob", type: "PERSON" }, { text: "Ann", type: "PERSON" }, { text: "$5,000", type: "MONEY" },
  ]);
  assert.equal(masked, "[PERSON_1] met [PERSON_2]. [PERSON_2] paid [PERSON_1] [MONEY_1].");
  assert.equal(map.get("[PERSON_1]"), "Ann");
});

test("restore tolerates the cloud changing placeholder formatting, and reports dropped ones", () => {
  const map = new Map([["[PERSON_1]", "Ann Lee"], ["[MONEY_1]", "$5,000"], ["[ORG_1]", "Acme Inc"]]);
  assert.equal(unmask("Dear [person_1], we owe PERSON_1 [ MONEY_1 ].", map), "Dear Ann Lee, we owe Ann Lee $5,000.");
  assert.equal(unmask("Keep [PERSON_9] as is", map), "Keep [PERSON_9] as is");
  assert.deepEqual(droppedPlaceholders("Dear [PERSON_1], about [MONEY_1].", map), ["[ORG_1]"]);
});

test("suggestions flag a visible name but not month names or titles", () => {
  const masked = "Patient [PERSON_1] saw Dr. [PERSON_2]. Please call her husband Kevin Liu on Monday March 3. Senior Analyst review.";
  const sug = suggestions(masked);
  assert.ok(sug.includes("Kevin Liu"));
  assert.ok(!sug.some((x) => /Monday|March|Senior Analyst/.test(x)), JSON.stringify(sug));
});

test("suggestions check every adjacent pair: 'Patient Grace Liu' still flags 'Grace Liu'", () => {
  const sug = suggestions("Patient Grace Liu, DOB [DOB_1], was referred by Dr. Samuel Ortiz at Bayview Clinic.");
  assert.ok(sug.includes("Grace Liu"), JSON.stringify(sug));
  assert.ok(sug.includes("Samuel Ortiz"), JSON.stringify(sug));
  assert.ok(sug.includes("Bayview Clinic"), JSON.stringify(sug));
});

test("a short span inside a longer one still hides its own separate occurrences ('Mr. Liu')", () => {
  const text = "Kevin Liu called. Later Mr. Liu emailed again.";
  const { masked } = mask(text, [{ text: "Kevin Liu", type: "PERSON" }, { text: "Liu", type: "PERSON" }]);
  assert.deepEqual(leaks(masked, ["Kevin Liu", "Liu"]), [], masked);
});

const GROUPS = [
  { replace: "Client A", words: ["Acme Corp", "Acme", "ACME Inc."], restore: true },
  { replace: "Project X", words: ["Falcon"], restore: false },
];

test("custom rules: case-insensitive, whole words only", () => {
  const spans = customSpans("acme corp met ACME. Acmeville is a town. Falcon ships soon.", GROUPS);
  assert.deepEqual(spans.map((s) => [s.text, s.label]), [["acme corp", "Client A"], ["ACME", "Client A"], ["Falcon", "Project X"]]);
});

test("custom rules: replaced with the user's word, restored to the first variant unless restore is off", () => {
  const text = "Acme Corp signed. Acme will pay. Falcon ships in May.";
  const { masked, map, noRestore } = mask(text, customSpans(text, GROUPS));
  assert.equal(masked, "Client A signed. Client A will pay. Project X ships in May.");
  assert.equal(unmask("Thank Client A for Project X.", map, noRestore), "Thank Acme Corp for Project X.");
});

test("custom rules win over an overlapping on-device span", () => {
  const text = "Contract with Acme Corp Ltd and Dana Ruiz.";
  const spans = [...customSpans(text, GROUPS), { text: "Acme Corp Ltd", type: "ORG" }, { text: "Dana Ruiz", type: "PERSON" }];
  assert.equal(mask(text, spans).masked, "Contract with Client A Ltd and [PERSON_1].");
});

test("custom rules: invalid groups are ignored (empty word list, placeholder-looking replacement)", () => {
  const bad = [{ replace: "", words: ["Acme"] }, { replace: "[PERSON_1]", words: ["Acme"] }, { replace: "Client B", words: [" ", ""] }];
  assert.deepEqual(customSpans("Acme pays", bad), []);
});

test("unsupported text: non-Latin letter runs are reported; English, accents, symbols and Greek units are not", () => {
  assert.deepEqual(unsupportedRuns("Please call 王小明 at the 台北 office. 김민수 too."), ["王小明", "台北", "김민수"]);
  assert.deepEqual(unsupportedRuns("Café résumé for José — 5 μg, €20, 100% ✓, [PERSON_1]."), []);
});

test("unsupported text disappears once a user rule covers it", () => {
  const text = "Please call 王小明 tomorrow.";
  const { masked } = mask(text, customSpans(text, [{ replace: "Client W", words: ["王小明"] }]));
  assert.equal(masked, "Please call Client W tomorrow.");
  assert.deepEqual(unsupportedRuns(masked), []);
});

test("real Nano output format 'TYPE: ORG, name' and '|'-joined items are parsed, not treated as invented", () => {
  assert.deepEqual(parseNameList("TYPE: ORG, Chengguang Semiconductor\nTYPE: ADDRESS, Ext. 2216 | zhihao.lin@hengyuan.example\n- Mei Chen (PERSON)\nPERSON: <name>"), [
    { text: "Chengguang Semiconductor", type: "ORG" },
    { text: "Ext. 2216", type: "ADDRESS" },
    { text: "zhihao.lin@hengyuan.example", type: "ADDRESS" },
    { text: "Mei Chen", type: "PERSON" },
  ]);
});

test("repair ignores generic words: 'HR Division' must not hide 'Resources Division' / 'Division Ext'", () => {
  const text = SAMPLES[4].text;
  assert.deepEqual(repairNearMisses(text, [{ text: "HR Division", type: "ORG" }]), []);
  const g = groundSpans(text, parseNameList(IDEAL_NAMES["Purchasing email"]));
  assert.deepEqual(g.invented.map((x) => x.text), ["HR Division"]);
  assert.deepEqual(repairNearMisses(text, g.invented), []);
});

test("suggestions skip common business words ('Human Resources', 'Resources Division')", () => {
  assert.deepEqual(suggestions("Contact the Human Resources Division about the Purchase Order and the Quality Team."), []);
  assert.ok(suggestions("Please call Mei Chen today.").includes("Mei Chen"));
});

test("rows: one per sentence and per line; abbreviations and initials do not split", () => {
  const text = "Hi Ann. Dr. Ortiz met J. Smith at 5 p.m. today. Call me!\nNew line here? Yes.\n\nEnd";
  const rows = rowRanges(text).map((r) => text.slice(r.start, r.end));
  assert.deepEqual(rows, ["Hi Ann. ", "Dr. Ortiz met J. Smith at 5 p.m. today. ", "Call me!", "New line here? ", "Yes.", "", "End"]);
});

test("rows never cut through a hidden value, and both sides rebuild the full texts", () => {
  for (const s of SAMPLES) {
    const base = [...ruleSpans(s.text), ...groundSpans(s.text, parseNameList(IDEAL_NAMES[s.name])).ok];
    const { masked, pieces } = mask(s.text, [...base, ...nameParts(s.text, base)]);
    const rows = alignedRows(s.text, pieces);
    // rows split at newlines (dropped), except inside a multi-line hidden value such as a private key
    const flat = (x) => x.replace(/\n/g, "");
    assert.equal(flat(rows.map((r) => r.orig).join("")), flat(s.text), s.name);
    assert.equal(flat(rows.map((r) => r.masked).join("")), flat(masked), s.name);
    for (const r of rows) assert.deepEqual(leaks(r.masked, s.expected), [], `${s.name}: ${r.masked}`);
  }
});

test("a hidden value containing '. ' is never split across rows", () => {
  const text = "Send it to Acme Co. Inc. Ltd. Today please.";
  const { pieces } = mask(text, [{ text: "Acme Co. Inc. Ltd", type: "ORG" }]);
  const rows = alignedRows(text, pieces);
  assert.ok(rows.some((r) => r.masked.includes("[ORG_1]")) && rows.every((r) => !r.masked.includes("Acme")), JSON.stringify(rows));
});

test("user's HR letter: labels behind **bold**, passwords, CVV, expiry, DOB, national ID, intl phone, extension", () => {
  const s = SAMPLES.find((x) => x.name === "HR letter");
  const { masked } = mask(s.text, ruleSpans(s.text));
  const mustByRules = ["HY-20190347", "F268315479", "March 22, 1990", "938-271-604", "08/29", "731", "hy_yiwen.chen", "Hy@2026!Blue#47", "2216",
    "2073-881-504621", "0047815532", "5555 5555 5555 4444"];
  assert.deepEqual(leaks(masked, mustByRules), []);
});

test("first names alone are hidden once the full name is found ('Dear Yi-Wen,')", () => {
  const s = SAMPLES.find((x) => x.name === "HR letter");
  const { masked } = pipeline(s.text, IDEAL_NAMES["HR letter"]);
  assert.deepEqual(leaks(masked, s.expected), [], masked);
});

test("rows: 'Ref. No.' and list numbers like '**1. Salary**' are not split", () => {
  const text = "Ref. No.: HR-1\n**1. Salary Adjustment**\n2. Sick Leave\nThe review was on November 6. Its decisions follow.";
  assert.deepEqual(rowRanges(text).map((r) => text.slice(r.start, r.end)),
    ["Ref. No.: HR-1", "**1. Salary Adjustment**", "2. Sick Leave", "The review was on November 6. ", "Its decisions follow."]);
});

test("suggestions ignore headings and form labels from the user's letter", () => {
  const sug = suggestions("**[CONFIDENTIAL — ADDRESSEE ONLY]** **National ID No.:** [ID_3] Medical Record No. **3. Corporate Travel Card** **4. System Access** Please ask Mei Chen.");
  assert.deepEqual(sug, ["Mei Chen"]);
});

test("generic model spans are dropped ('The Company'), real names are kept", () => {
  assert.equal(isGeneric("Company"), true);
  assert.equal(isGeneric("the Company"), true);
  assert.equal(isGeneric("HR Division"), true);
  assert.equal(isGeneric("Chengguang Semiconductor"), false);
  assert.equal(isGeneric("R&D Department II"), false);
});

test("wordDiff marks removed words on the left and new words on the right; punctuation/case changes don't count", () => {
  const d = wordDiff("Please send the report today.", "Could you please send the final report today?");
  const removed = d.a.filter((x) => x.changed).map((x) => x.t);
  const added = d.b.filter((x) => x.changed).map((x) => x.t);
  assert.deepEqual(removed, []);
  assert.deepEqual(added, ["Could", "you", "final"]);
  assert.equal(d.a.map((x) => x.t).join(""), "Please send the report today.");
  assert.ok(d.kept > 0.5);
  assert.ok(wordDiff("a b c", "x y z").kept === 0);
  assert.equal(wordDiff("w ".repeat(2000), "w"), null);
});

test("over-masking: no rule ever hides an ordinary English word ('password the first time' hid every 'the')", () => {
  const COMMON = /^(the|a|an|and|or|of|to|in|on|at|for|with|by|from|your|you|we|it|is|be|this|that|first|time|log|wisely|google)$/i;
  for (const s of SAMPLES) {
    const bad = ruleSpans(s.text).filter((r) => COMMON.test(r.text));
    assert.deepEqual(bad.map((b) => `${b.type}:${b.text}`), [], s.name);
  }
  const prose = "Please change this password the first time you log in. Use your PIN wisely. Please login with Google.";
  assert.deepEqual(ruleSpans(prose), []);
  const kv = "CVV 731 / Password: hunter2 / PIN 4321 / Username: hy_yiwen.chen / Login: mei";
  assert.deepEqual([...new Set(ruleSpans(kv).map((r) => r.text))].sort(), ["4321", "731", "hunter2", "hy_yiwen.chen", "mei"].sort());
});

test("over-masking: the full letter keeps ordinary words visible", () => {
  const s = SAMPLES.find((x) => x.name === "HR letter");
  const { masked } = pipeline(s.text, IDEAL_NAMES["HR letter"]);
  for (const w of [" the first time", "announce the deal", "Under the Securities", "contact the HR Division"]) assert.ok(masked.includes(w), w);
});

test("wordDiff on a heavy rewrite: lone stop-words matched far apart don't count as kept", () => {
  const d = wordDiff("The cat sat on the mat today near the window.", "Today the dog ran to the park and sat on a bench by the river.");
  const keptB = d.b.filter((x) => /\S/.test(x.t) && !x.changed).map((x) => x.t.toLowerCase().replace(/[.,]/g, ""));
  for (const w of keptB) assert.ok(!["the", "to", "on", "a", "and", "by"].includes(w), `stop-word kept: ${w} in ${JSON.stringify(keptB)}`);
  assert.equal(d.light, false);
  const g = wordDiff("Please call me tomorow about the the contract , thank you.", "Please call me tomorrow about the contract, thank you.");
  assert.equal(g.light, true);
  assert.deepEqual(g.b.filter((x) => x.changed).map((x) => x.t), ["tomorrow"]);
});

test("describeDropped groups what the answer left out by kind", () => {
  assert.equal(describeDropped(["[ID_3]", "[DOB_1]", "[ID_1]", "[SECRET_2]", "Client A"]),
    "2 ID numbers, 1 date of birth, 1 password or code, 1 word from your rules");
  assert.equal(describeDropped([]), "");
});

test("alignRows: same sentences line up, changed ones pair, extra ones get an empty row on the other side", () => {
  const a = "Dear Ann,\nThe meeting is on Monday. Please bring the report. Thanks.";
  const b = "Dear Ann,\nThe meeting moved to Tuesday. Please bring the report. Coffee will be served. Thanks.";
  const rows = alignRows(a, b);
  assert.deepEqual(rows.map((r) => r.kind), ["same", "mod", "same", "ins", "same"]);
  assert.equal(rows[1].a, "The meeting is on Monday. ");
  assert.equal(rows[1].b, "The meeting moved to Tuesday. ");
  assert.equal(rows[3].a, null);
  assert.deepEqual(rows.map((r) => r.aNo), [1, 2, 3, null, 4]);
  assert.deepEqual(rows.map((r) => r.bNo), [1, 2, 3, 4, 5]);
  // both sides rebuild their texts (newlines aside)
  assert.equal(rows.map((r) => r.a || "").join(""), a.replace(/\n/g, ""));
  assert.equal(rows.map((r) => r.b || "").join(""), b.replace(/\n/g, ""));
  const gone = alignRows("One. Two. Three.", "One. Three.");
  assert.deepEqual(gone.map((r) => r.kind), ["same", "del", "same"]);
});

test("sameAs: a nickname takes the placeholder of the value it stands for, and restores to the full value", () => {
  const spans = [{ text: "Kevin Liu", type: "PERSON" }, { text: "Kev", type: "PERSON", sameAs: "Kevin Liu" }];
  const a = mask("Kevin Liu called. Later Kev emailed.", spans);
  assert.equal(a.masked, "[PERSON_1] called. Later [PERSON_1] emailed.");
  assert.equal(a.map.get("[PERSON_1]"), "Kevin Liu");
  const b = mask("Kev said hi. Kevin Liu left.", spans); // the alias appears first
  assert.equal(b.masked, "[PERSON_1] said hi. [PERSON_1] left.");
  assert.equal(unmask("Thanks [PERSON_1]", b.map), "Thanks Kevin Liu");
  const c = mask("Kev said hi.", [{ text: "Kev", type: "PERSON", sameAs: "Nobody" }]); // target gone: still hidden
  assert.equal(c.masked, "[PERSON_1] said hi.");
});

test("rule pack: developer secrets, finance numbers and national IDs are hidden by rules alone", () => {
  for (const name of ["Developer paste", "Payment details", "ID numbers"]) {
    const s = SAMPLES.find((x) => x.name === name);
    const { masked } = mask(s.text, ruleSpans(s.text));
    assert.deepEqual(leaks(masked, s.expected), [], `${name}:\n${masked}`);
  }
});

test("rule pack: code structure stays readable (only values are replaced)", () => {
  const s = SAMPLES.find((x) => x.name === "Developer paste");
  const { masked } = mask(s.text, ruleSpans(s.text));
  for (const keep of ["STRIPE_SECRET_KEY=", "AWS_ACCESS_KEY_ID=", "$ curl -H \"Authorization: Bearer ", "postgres://", "/projects/acme-billing/app/billing.py", "line 42, in charge"])
    assert.ok(masked.includes(keep), `${keep}\n${masked}`);
});

test("rule pack: no false alarms on ordinary code and prose", () => {
  const benign = [
    "primary_key = True", "token = None", "password_reset_url = settings.RESET_URL", "keyboard layout", "monkey = banana",
    "Version 1.2.3 and build 2026.11.14", "TERMINAL SESSION ENDED", "CONFIDENTIAL", "Call me at 3 pm.",
    "const apiKey = process.env.API_KEY;", "export SECRET=$SECRET_FROM_VAULT", "localhost:8080 and 127.0.0.1",
    // found by scanning the Python standard library, /etc and npm READMEs:
    "chrome.storage.local keeps it", "x = threading.local()", "see https://web.dev/articles and https://protobuf.dev/", "config.prod.url",
    "self.user, self.password = user, password", "IDENTIFIER", "Tokenizer2 runs", "tls_key = /etc/ssl/private/srv_key.pem",
    "self.key = '_threading_local._localimpl.' + str(id(self))", "* key: `parse-positional-numbers`", "the token: was revoked",
    "http://user:password@proxy.example.com:3128/", "secret = app.config.jwtSecret", "token = current_user.session.token",
  ].join("\n");
  const found = ruleSpans(benign).map((r) => `${r.type}:${r.text}`);
  assert.deepEqual(found, [], found.join(" | "));
});

test("a multi-line private key is one hidden value on one row; its BEGIN/END lines stay readable", () => {
  const s = SAMPLES.find((x) => x.name === "Developer paste");
  const { masked, pieces } = mask(s.text, ruleSpans(s.text));
  assert.match(masked, /-----BEGIN RSA PRIVATE KEY-----\n\[SECRET_\d+\]\n-----END RSA PRIVATE KEY-----/);
  const rows = alignedRows(s.text, pieces);
  const keyRows = rows.filter((r) => r.orig.includes("hG5xQ0r8"));
  assert.equal(keyRows.length, 1);
  assert.ok(keyRows[0].orig.includes("MIIEpAIB") && keyRows[0].orig.includes("T3sYvB8n"), "key split over rows");
  const flat = (x) => x.replace(/\n/g, "");
  assert.equal(flat(rows.map((r) => r.orig).join("")), flat(s.text));
  assert.equal(flat(rows.map((r) => r.masked).join("")), flat(masked));
});

test("rules stay fast on hostile pastes (minified code, base64, long whitespace): no input takes seconds", () => {
  const N = 50000;
  const cases = { spaces: "Password" + " ".repeat(N) + "x", indent: ("    ".repeat(40) + "x = 1\n").repeat(2000), digits: "1".repeat(N),
    dots: "a.".repeat(N / 2), colons: "a:".repeat(N / 2), hexcolon: "ab:".repeat(N / 3), word: "a".repeat(N), eq: "key=".repeat(N / 4),
    begin: "-----BEGIN RSA PRIVATE KEY-----\n" + "A".repeat(N), at: "a@".repeat(N / 2), caps: "AB12 ".repeat(N / 5) };
  for (const [k, t] of Object.entries(cases)) {
    const t0 = performance.now();
    ruleSpans(t);
    const ms = performance.now() - t0;
    assert.ok(ms < 1000, `${k}: ${Math.round(ms)} ms`);
  }
});

test("rule pack: values are cut at the right place", () => {
  const cases = [
    ['PASSWORD="foobar"', "foobar"], ["mapname=mapper,pass=foo,fstype=ext4", "foo"], ["?pwd=Qm9O&lang=en", "Qm9O"],
    ['{"api_key": "abc123def456ghi"}', "abc123def456ghi"], ["db_password: hunter2 # prod", "hunter2"], ["password: hunter", "hunter"],
    ["ssh james@10.0.0.4", "10.0.0.4"], ["ssh james@10.0.0.4", "james"], ["C:\\Users\\yiwen.chen\\Desktop", "yiwen.chen"],
    ["https://www.linkedin.com/in/yi-wen-chen-example/", "yi-wen-chen-example"], ["curl https://staging.acme.example/health", "staging.acme.example"],
    ["mongodb+srv://app:Pa55w0rd@cluster0.ab1cd.mongodb.net/db", "Pa55w0rd"], ["mongodb+srv://app:Pa55w0rd@cluster0.ab1cd.mongodb.net/db", "cluster0.ab1cd.mongodb.net"],
  ];
  for (const [text, want] of cases) {
    const got = ruleSpans(text).map((s) => s.text);
    assert.ok(got.includes(want), `${text} -> ${JSON.stringify(got)} (want ${want})`);
    assert.ok(!got.some((g) => g !== want && g.includes(want) && g.length > want.length + 1 && !/[@:/]/.test(text.slice(text.indexOf(g), text.indexOf(g) + g.length).replace(want, ""))),
      `${text}: ${want} swallowed into a longer value ${JSON.stringify(got)}`);
  }
});

test("rule pack: vendor keys are caught bare in prose, without a variable name to give them away", () => {
  const keys = ["AKIAIOSFODNN7EXAMPLE", "ghp_16C7e42F292c6912E7710c838347Ae178B4a", "github_pat_11ABCDEFG0123456789_abcdefghijklmnopqrstu",
    "sk_live_51H8xYzAbCdEfGhIjKlMnOpQr", "xoxb-1234567890-abcdefghijkl", "AIzaSyD-9tSrke72PouQMnMX-a7eZSW0jkFMBWY",
    "sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWx", "sk-proj-Abc123Def456Ghi789Jkl012Mno345", "glpat-AbCdEfGhIjKlMnOpQrSt",
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U"];
  for (const k of keys) {
    const text = `I accidentally committed ${k} yesterday, is that bad?`;
    const { masked } = mask(text, ruleSpans(text));
    assert.ok(!masked.includes(k.slice(0, 12)), `${k} -> ${masked}`);
  }
});

test("rule pack: numbers are caught by their shape even without a label", () => {
  const cases = [["Please send it to DE89 3704 0044 0532 0130 00 today.", "DE89 3704 0044 0532 0130 00"], ["It said 123-45-6789 on the form.", "123-45-6789"],
    ["Card holder A123456789 renewed.", "A123456789"], ["The W-9 shows 12-3456789 as the employer.", "12-3456789"], ["ABA 021000021 for wires.", "021000021"],
    ["NRIC S1234567D on file.", "S1234567D"], ["CPF 123.456.789-09 ok", "123.456.789-09"], ["RRN 900101-1234567 ok", "900101-1234567"]];
  for (const [text, v] of cases) {
    const { masked } = mask(text, ruleSpans(text));
    // no piece of the value may stay visible (a partial match once left "DE89 ... 00" of an IBAN)
    for (const piece of v.split(/[\s.-]+/)) assert.ok(!new RegExp(`\\b${piece}\\b`).test(masked), `${text} -> ${masked} (piece ${piece})`);
  }
});

test("field labels from the rule pack are not flagged as possible names", () => {
  for (const name of ["ID numbers", "Payment details", "Developer paste"]) {
    const s = SAMPLES.find((x) => x.name === name);
    const { masked } = mask(s.text, ruleSpans(s.text));
    assert.deepEqual(suggestions(masked), [], name);
  }
});

// ---------- sensitive topics ----------
test("topics: parse the model's lines in the formats small models produce", () => {
  const raw = "HEALTH: lumbar disc herniation\n- DEAL: \"negotiating to acquire Chengguang Semiconductor\"\n**Legal**: settlement | court case\n" +
    "PERSONAL: religion\nNONE\nHEALTH: <exact words>\nThe text mentions health.\n2. MEDICAL - an MRI.";
  assert.deepEqual(parseTopicList(raw), [
    { text: "lumbar disc herniation", type: "HEALTH" }, { text: "negotiating to acquire Chengguang Semiconductor", type: "DEAL" },
    { text: "settlement", type: "LEGAL" }, { text: "court case", type: "LEGAL" }, { text: "religion", type: "PRIVATE" }, { text: "an MRI", type: "HEALTH" }]);
});

test("topics: only phrases that really occur are kept, in the text's own spelling", () => {
  const text = "Patient was referred for an MRI. Diagnosis: Lumbar disc herniation.";
  const got = groundTopics(text, [{ text: "an mri", type: "HEALTH" }, { text: "back problem", type: "HEALTH" }, { text: "lumbar disc herniation", type: "HEALTH" }]);
  assert.deepEqual(got.map((x) => x.text), ["an MRI", "Lumbar disc herniation"]);
});

test("topics: fixed rules find diagnosis codes, diagnoses and doses in the user's letter, nothing in plain mail", () => {
  const hr = SAMPLES.find((x) => x.name === "HR letter").text;
  const got = topicRuleSpans(hr).map((x) => `${x.type}:${x.text}`);
  assert.ok(got.includes("HEALTH:M51.26") && got.includes("HEALTH:lumbar disc herniation"), got.join(" | "));
  assert.deepEqual(topicRuleSpans("Take metformin 500 mg twice a day.").map((x) => x.text), ["metformin 500 mg"]);
  const want = { "Legal email": ["LEGAL:settlement"], "Clinic admin": ["HEALTH:MRI"] };
  for (const s of SAMPLES.filter((x) => !["HR letter"].includes(x.name)))
    assert.deepEqual(topicRuleSpans(s.text).map((x) => `${x.type}:${x.text}`), want[s.name] || [], s.name);
});

test("topics: a phrase counts as visible while any part of it is not hidden", () => {
  const doc = "Re the Hollister & Vance settlement and Taipei Heng-An Hospital.";
  const { pieces } = mask(doc, [{ text: "Hollister & Vance", type: "ORG" }, { text: "Taipei Heng-An Hospital", type: "ORG" }]);
  assert.equal(uncoveredIn(doc, "Hollister & Vance settlement", pieces), true);
  assert.equal(uncoveredIn(doc, "Taipei Heng-An Hospital", pieces), false);
  assert.equal(describeTypes(["HEALTH", "HEALTH", "DEAL"]), "2 health details, 1 unannounced business detail");
});

test("topics: hiding a phrase gives the cloud a topic placeholder and restores exactly", () => {
  const text = "Kevin was diagnosed with type 2 diabetes and takes metformin 500 mg.";
  const { masked, map } = mask(text, [{ text: "type 2 diabetes", type: "HEALTH" }, { text: "metformin 500 mg", type: "HEALTH" }]);
  assert.equal(masked, "Kevin was diagnosed with [HEALTH_1] and takes [HEALTH_2].");
  assert.equal(unmask("Note: [HEALTH_1], on [health_2].", map), "Note: type 2 diabetes, on metformin 500 mg.");
});

test("a labeled value keeps its label's type even when its shape looks like something else", () => {
  const text = "Medical Record No. 0047815532; call (415) 555-0142.";
  const { masked } = mask(text, ruleSpans(text));
  assert.equal(masked, "Medical Record No. [ID_1]; call [PHONE_1].");
});

// ---------- lists ----------
const STAFF = ["Mei Chen", "Kevin Liu", "Grace Park", "Will Turner", "Tom Becker", "Priya Raman", "Luis Fernandez", "Ana Souza", "Omar Haddad",
  "Sara Kim", "Ivan Petrov", "Hana Sato", "Lena Vogel", "Raj Patel", "Nora Berg", "Diego Ruiz", "Yi-Wen Chen", "Chih-Hao Lin"];
const people = (extra = {}) => [{ name: "Staff", kind: "people", entries: STAFF, ...extra }];

test("lists: pasting a column keeps 'Chen, Yi-Wen' whole; Excel rows split on tabs; CSV quotes, semicolons and BOM", () => {
  assert.deepEqual(parseTable("Chen, Yi-Wen\nLiu, Kevin\n\n"), [["Chen, Yi-Wen"], ["Liu, Kevin"]]);
  assert.deepEqual(parseTable("Full Name\tEmail\nYi-Wen Chen\tyw@x.example\n"), [["Full Name", "Email"], ["Yi-Wen Chen", "yw@x.example"]]);
  assert.deepEqual(parseTable('﻿id,name,email\r\n1,"Chen, Yi-Wen",a@b.c\r\n2,"Say ""Hi"" Ltd",d@e.f\r\n', "csv"),
    [["id", "name", "email"], ["1", "Chen, Yi-Wen", "a@b.c"], ["2", 'Say "Hi" Ltd', "d@e.f"]]);
  assert.deepEqual(parseTable("Name;City\nAcme GmbH;Berlin\n", "csv"), [["Name", "City"], ["Acme GmbH", "Berlin"]]);
  const rows = parseTable("ID\tEmail\tFull Name\n7\ta@b.c\tYi-Wen Chen");
  assert.equal(looksLikeHeader(rows[0]), true);
  assert.equal(nameColumn(rows, true), 2);
  assert.equal(looksLikeHeader(["Yi-Wen Chen"]), false);
  assert.deepEqual(cleanEntries([" Mei  Chen ", "mei chen", "", "X", "[PERSON_1]", '"Acme"']), ["Mei Chen", "Acme"]);
});

test("lists: every entry gets its own placeholder, so a reordered answer restores exactly", () => {
  const text = "Kevin Liu met Grace Park and Mei Chen. Grace Park will follow up.";
  const { masked, map } = mask(text, listSpans(text, people()));
  assert.equal(masked, "[PERSON_1] met [PERSON_2] and [PERSON_3]. [PERSON_2] will follow up.");
  assert.equal(unmask("[PERSON_3] thanks [PERSON_1]; [PERSON_2] leads.", map), "Mei Chen thanks Kevin Liu; Grace Park leads.");
});

test("lists: name parts follow their person; a shared surname gets its own placeholder; 'Will' the verb stays", () => {
  const text = "Dear Yi-Wen, as Yi-Wen Chen asked, Chen and Kevin will meet. Will you join Will Turner?";
  const { masked, map } = mask(text, listSpans(text, people()));
  assert.equal(masked, "Dear [PERSON_1], as [PERSON_1] asked, [PERSON_2] and [PERSON_3] will meet. Will you join [PERSON_4]?");
  assert.equal(map.get("[PERSON_1]"), "Yi-Wen Chen");
  assert.equal(map.get("[PERSON_2]"), "Chen"); // Mei Chen and Yi-Wen Chen share it: not guessed
});

test("lists: stable code names are the same in every text and restore to the full entry", () => {
  const L = people({ stable: true, prefix: "Employee" });
  assert.equal(codeName(validLists(L)[0], 16), "Employee-017");
  const a = mask("Dear Yi-Wen, please call Kevin Liu.", listSpans("Dear Yi-Wen, please call Kevin Liu.", L));
  const b = mask("YI-WEN CHEN is on leave.", listSpans("YI-WEN CHEN is on leave.", L));
  assert.equal(a.masked, "Dear Employee-017, please call Employee-002.");
  assert.equal(b.masked, "Employee-017 is on leave.");
  assert.equal(unmask("Employee-017 and Employee-002 agreed.", a.map), "Yi-Wen Chen and Kevin Liu agreed.");
});

test("lists: one-word entries match as written (or ALL CAPS), multi-word entries in any case; same prefix twice is not reused", () => {
  const L = [{ kind: "companies", entries: ["Apple", "Acme Corp"], stable: true, prefix: "Client" }, { kind: "projects", entries: ["Falcon"], stable: true, prefix: "client" }];
  const text = "Apple and APPLE asked for apple pie; ACME CORP too. Falcon starts.";
  const { masked } = mask(text, listSpans(text, L));
  assert.equal(masked, "Client-001 and Client-001 asked for apple pie; Client-002 too. [PROJECT_1] starts.");
});

test("lists: a big list stays fast", () => {
  const big = Array.from({ length: 5000 }, (_, i) => `Person${i} Surname${i % 700}`);
  const text = SAMPLES.map((s) => s.text).join("\n").repeat(4) + " Person4999 Surname99 called.";
  const t0 = performance.now();
  const spans = listSpans(text, [{ kind: "people", entries: big }]);
  const ms = performance.now() - t0;
  assert.ok(spans.some((s) => s.text === "Person4999 Surname99"));
  assert.ok(ms < 1500, `${Math.round(ms)} ms`);
});

test("rules: several different names in one rule are detected; spellings of one thing are not", () => {
  assert.equal(nameClusters(["Acme Corp", "Acme", "ACME Inc."]).length, 1);
  assert.equal(nameClusters(["IBM", "International Business Machines"]).length, 1);
  assert.equal(nameClusters(["Project Falcon", "Falcon"]).length, 1);
  assert.equal(nameClusters(["Yi-Wen Chen", "Kevin Liu", "Grace Park"]).length, 3);
  assert.equal(nameClusters(["Yi-Wen Chen", "Mei Chen", "Kevin Liu"]).length, 2);
});

test("lists: a first name that is also an English word is not hidden on its own ('Hope you are well')", () => {
  const text = "Hope you are well. Hope Davis called; Mark the date.";
  const { masked } = mask(text, listSpans(text, [{ kind: "people", entries: ["Hope Davis", "Mark Olsen"] }]));
  assert.equal(masked, "Hope you are well. [PERSON_1] called; Mark the date.");
});

test("amounts with a unit word are hidden whole ('$2.4 million' once leaked as an unmatchable '$2.4 m')", () => {
  const text = "We will settle for about $2.4 million, buy it for $38M, raise €1.2 billion and EUR 3 million, pay $15k.";
  const { masked } = mask(text, ruleSpans(text));
  assert.equal(masked, "We will settle for about [MONEY_1], buy it for [MONEY_2], raise [MONEY_3] and [MONEY_4], pay [MONEY_5].");
});

test("every value a rule finds can really be replaced (a value that is not a whole word would silently stay visible)", () => {
  const extra = "Costs $2.4 million or $38mn; ref ABC-1234x; call 555-123-4567ext; id A123456789B.";
  for (const text of [...SAMPLES.map((s) => s.text), extra])
    for (const s of ruleSpans(text)) assert.ok(occursIn(text, s.text), `${s.type}:${s.text} can't be masked in: ${text.slice(0, 80)}`);
});

test("on-device names: 'Hope Davis' found does not hide 'Hope you are well' (seen on a real Mac)", () => {
  const text = "Dear Sarah, Daniel Wu and Mei Chen will lead the review. Hope you are well! Hope Davis joins later; Mark the date with Mark Olsen.";
  const { masked } = pipeline(text, "PERSON: Sarah\nPERSON: Daniel Wu\nPERSON: Mei Chen\nPERSON: Hope Davis\nPERSON: Mark Olsen");
  assert.ok(masked.includes("Hope you are well") && masked.includes("Mark the date"), masked);
  assert.ok(!/Hope Davis|Mark Olsen|Daniel|Mei/.test(masked), masked);
  // the model listing the first name on its own as well
  const b = pipeline(text, "PERSON: Hope\nPERSON: Hope Davis\nPERSON: Mark\nPERSON: Mark Olsen").masked;
  assert.ok(b.includes("Hope you are well") && b.includes("Mark the date") && !/Hope Davis|Mark Olsen/.test(b), b);
});

test("inline diff for a chat bubble: the new text with removed and added words marked in place", () => {
  const d = inlineDiff("Please call me tomorow about the the contract , thank you.", "Please call me tomorrow about the contract, thank you.");
  const added = d.parts.filter((p) => p.op === "add").map((p) => p.t).join("|"), removed = d.parts.filter((p) => p.op === "del").map((p) => p.t).join("|");
  assert.ok(/tomorrow/.test(added) && /tomorow/.test(removed), JSON.stringify(d.parts));
  // dropping the removed parts gives back exactly the new text
  assert.equal(d.parts.filter((p) => p.op !== "del").map((p) => p.t).join("").replace(/\s+/g, " ").trim(), "Please call me tomorrow about the contract, thank you.");
  assert.equal(inlineDiff("same text here", "same text here").parts.every((p) => p.op === "same"), true);
  // removed words never stick to their neighbours ("metomorow" was shown in a bubble)
  const shown = d.parts.map((p) => p.t).join("");
  assert.ok(/me tomorow tomorrow about/.test(shown) && /the the contract/.test(shown), shown);
});

test("topics: word lists flag every health, legal and deal phrase (the model named only one per kind on a real Mac)", () => {
  const ex = "Sarah Lin was diagnosed with breast cancer and will start chemotherapy on Monday, so she is on medical leave until March. " +
    "Also, the lawsuit from Brightwave Media goes to mediation on February 12. Finally, we are in final talks to acquire Northpeak Analytics for $38 million.";
  const got = mergeTopics(topicRuleSpans(ex)).map((x) => `${x.type}:${x.text}`).sort();
  assert.deepEqual(got, ["DEAL:acquire Northpeak Analytics", "HEALTH:breast cancer", "HEALTH:chemotherapy", "HEALTH:medical leave",
    "LEGAL:lawsuit", "LEGAL:mediation"].sort());
  // overlapping finds merge into the longer one; a different spelling keeps its own entry (hiding is spelling-exact)
  const m = mergeTopics([{ text: "acquire Chengguang Semiconductor", type: "DEAL" }, { text: "negotiating to acquire Chengguang Semiconductor", type: "DEAL" },
    { text: "Sick Leave", type: "HEALTH" }, { text: "sick leave", type: "HEALTH" }]).map((x) => x.text);
  assert.deepEqual(m.sort(), ["Sick Leave", "negotiating to acquire Chengguang Semiconductor", "sick leave"].sort());
  // a deal phrase stops at the end of the sentence; finance words are not legal matters
  assert.deepEqual(topicRuleSpans("We plan to acquire Chengguang Semiconductor. The deal closes soon.").map((x) => x.text), ["acquire Chengguang Semiconductor"]);
  assert.deepEqual(topicRuleSpans("The trade settlement date is T+2; check the settlement account and payment settlement.").map((x) => x.text), []);
  assert.deepEqual(topicRuleSpans("This tool aids readers; Sue will stroke the cat. A stroke of luck.").map((x) => x.text), []);
  // found by scanning licenses, the Python standard library and READMEs
  assert.deepEqual(topicRuleSpans("Subject to the conditions stated herein. Set a conditional breakpoint. An undocumented API. class Action(Base):").map((x) => x.text), []);
});

test("vehicle plates and VINs after their label are hidden; the word 'plate' alone is not a label", () => {
  const text = "Vehicle plate: 8KTR442. License plate 7XYZ019, VIN 1HGCM82633A004352. A plate of food costs $12.";
  const ids = [...new Set(ruleSpans(text).filter((x) => x.type === "ID").map((x) => x.text))]; // two rules may find the same value
  assert.deepEqual(ids, ["8KTR442", "7XYZ019", "1HGCM82633A004352"]);
});
