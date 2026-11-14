import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ruleSpans, groundSpans, parseNameList, guessType, repairNearMisses, mask, unmask,
  droppedPlaceholders, suggestions, leaks, occursIn, customSpans, unsupportedRuns, rowRanges, alignedRows, nameParts, isGeneric, wordDiff, describeDropped, alignRows,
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
  assert.deepEqual(leaks(masked, ["$185,000", "4471-2290-118", "(415) 555-0142", "d.reyes@hollistervance.com"]), []);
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
    assert.equal(rows.map((r) => r.orig).join(""), s.text.replace(/\n/g, ""), s.name);
    assert.equal(rows.map((r) => r.masked).join(""), masked.replace(/\n/g, ""), s.name);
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
