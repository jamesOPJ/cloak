// Regression tests for the 2026-11-22 audit (/root/ops/audit/cloak/20261122-0704/report.md).
import { test } from "node:test";
import assert from "node:assert/strict";
import * as R from "../src/redact.js";
import { DEFAULTS, validConfig } from "../src/ai.js";
import { readFileSync } from "node:fs";

const hide = (text, modelRaw) => {
  const g = R.groundSpans(text, R.parseNameList(modelRaw)).ok;
  const spans = [...R.ruleSpans(text), ...g, ...R.nameParts(text, g)];
  return R.mask(text, spans);
};

// F002: "Dear Ms. Carter" went to the cloud next to the diagnosis in the public sample letter.
test("F002: a surname that is also an English word is hidden after a title, with the full name's placeholder", () => {
  const text = "Ms. Helen Carter\n1450 Willow Lane\n\nDear Ms. Carter,\nYour cholesterol is slightly high. Dr. Rafael Moreno reviewed it; Dr. Moreno will call.";
  const { masked, map } = hide(text, "PERSON: Helen Carter\nPERSON: Rafael Moreno");
  assert.ok(!/Carter/.test(masked), masked);
  assert.ok(!/Moreno/.test(masked), masked);
  const carter = [...map].find(([, v]) => v === "Helen Carter")[0];
  const moreno = [...map].find(([, v]) => v === "Rafael Moreno")[0];
  assert.equal(masked.match(new RegExp(carter.replace(/[[\]]/g, "\\$&"), "g")).length, 2, "Ms. Carter uses Helen Carter's placeholder");
  assert.equal(masked.match(new RegExp(moreno.replace(/[[\]]/g, "\\$&"), "g")).length, 2, "Dr. Moreno uses Rafael Moreno's placeholder");
  assert.equal([...map.keys()].filter((k) => k.startsWith("[PERSON_")).length, 2, "no extra placeholder for the surname alone");
});

test("F002: the English word itself stays readable when no title is in front of it", () => {
  const { masked } = hide("Hope you are well. Hope Davis will call. Mark the date. Mark Ellison agreed. Dear Hope, thanks.", "PERSON: Hope Davis\nPERSON: Mark Ellison");
  assert.match(masked, /^Hope you are well\./);
  assert.match(masked, /Mark the date\./);
  assert.match(masked, /Dear \[PERSON_\d\], thanks/);
});

test("F002: a surname shared by two people gets its own placeholder (it could be either)", () => {
  const { masked, map } = hide("Helen Carter and Tom Carter came. Ms. Carter paid.", "PERSON: Helen Carter\nPERSON: Tom Carter");
  assert.ok(!/Carter/.test(masked), masked);
  assert.equal([...map.keys()].filter((k) => k.startsWith("[PERSON_")).length, 3);
});

// F003: a 1800-character hard cut split "Daniel Okafor" so the on-device model never saw the whole name.
test("F003: long paragraphs are cut at a space and overlap, so every name is whole in some chunk", () => {
  const filler = "The quarterly review covered budget lines and staffing levels in detail. ";
  for (let shift = 0; shift < 60; shift += 7) {
    const text = filler.repeat(24).slice(0, 1790 + shift) + " Daniel Okafor approved it. " + filler.repeat(40);
    const parts = R.splitChunks(text, 1800);
    assert.ok(parts.length > 1);
    assert.ok(parts.every((p) => p.length <= 1800), "no chunk is longer than the limit");
    assert.ok(parts.some((p) => p.includes("Daniel Okafor")), `name whole in some chunk (shift ${shift})`);
    assert.ok(parts.every((p) => !/^\S*[a-z]Okafor|Daniel$/.test(p)), "no chunk starts or ends inside a word");
    // nothing is lost: every word of the text is in some chunk
    for (const w of new Set(text.split(/\s+/))) assert.ok(parts.some((p) => p.includes(w)), w);
  }
});

test("F003/F012: short texts are one chunk; a bad chunk size cannot hang or explode", () => {
  assert.deepEqual(R.splitChunks("short text", 1800), ["short text"]);
  for (const bad of [-1, 0, NaN, "abc", 1e12]) {
    const parts = R.splitChunks("word ".repeat(2000), bad);
    assert.ok(parts.length >= 1 && parts.length < 100, `size ${bad}: ${parts.length} chunks`);
  }
});

// F004: "**PERSON:** Daniel Okafor" or JSON answers were read as "no names" and the check showed success.
test("F004: Markdown bold and JSON answers are read", () => {
  const text = "Daniel Okafor met Margaret Chen at Northpeak Analytics.";
  for (const raw of [
    "**PERSON:** Daniel Okafor\n**PERSON:** Margaret Chen\n**ORG:** Northpeak Analytics",
    'Here is the list:\n```json\n{"PERSON": ["Daniel Okafor", "Margaret Chen"], "ORG": ["Northpeak Analytics"]}\n```',
    '[{"type": "PERSON", "name": "Daniel Okafor"}, {"type": "PERSON", "name": "Margaret Chen"}, {"type": "ORG", "name": "Northpeak Analytics"}]',
  ]) {
    const { masked } = hide(text, raw);
    assert.equal(masked, "[PERSON_1] met [PERSON_2] at [ORG_1].", raw);
  }
});

test("F004: an answer that is neither a list nor 'none' counts as a failed check", () => {
  const text = "Daniel Okafor met Margaret Chen.";
  assert.equal(R.unreadableNameAnswer("I'm sorry, but I can't help with that request.", text), true);
  assert.equal(R.unreadableNameAnswer("Sure! Let me know if you need anything else.", text), true);
  assert.equal(R.unreadableNameAnswer("None", text), false);
  assert.equal(R.unreadableNameAnswer("", text), true, "a blank answer is not 'no names' (the prompt asks for NONE)");
  assert.equal(R.unreadableNameAnswer("PERSON: Daniel Okafor", text), false);
  assert.equal(R.unreadableNameAnswer("Daniel Okafor\nMargaret Chen", text), false, "plain names that are in the text are fine");
  assert.equal(R.unreadableNameAnswer("PERSON: Marvin Okafor", text), false, "a labeled near-miss is repaired elsewhere, not a format problem");
});

// F012: Remote Config could switch name finding off (a prompt without {text}) or hang the page (chunk_chars -1).
test("F012: a Remote Config value that would switch off a protection is ignored", () => {
  assert.equal(validConfig("names_prompt", "List every name."), false);
  assert.equal(validConfig("names_prompt", DEFAULTS.names_prompt), true);
  assert.equal(validConfig("topics_prompt", "Find topics."), false);
  assert.equal(validConfig("chunk_chars", "-1"), false);
  assert.equal(validConfig("chunk_chars", "abc"), false);
  assert.equal(validConfig("chunk_chars", "1800"), true);
  assert.equal(validConfig("ocr_strip", "whole"), true);
  assert.equal(validConfig("cloud_model", ""), false);
  assert.equal(validConfig("cloud_model", "gemini-3.5-flash-lite"), true);
});

// F011: README says Remote Config holds the prompts and the model; the published template must match the code.
test("F011: the Remote Config template holds exactly the built-in values", () => {
  const t = JSON.parse(readFileSync(new URL("../remoteconfig.template.json", import.meta.url), "utf8"));
  const published = Object.fromEntries(Object.entries(t.parameters).map(([k, v]) => [k, v.defaultValue.value]));
  assert.deepEqual(published, Object.fromEntries(Object.entries(DEFAULTS).map(([k, v]) => [k, String(v)])));
});

// F005: a later message hid a name that also stood earlier in the text, and every placeholder after it moved up
// one number; the cloud's answer about [PERSON_2] (Carol in the first message) was shown as Bob.
test("F005: inside a conversation, placeholders keep their numbers when a new value is hidden", () => {
  const SEP = "\n\n⁂⁂⁂\n\n";
  const text = "Alice Johnson approved the refund. Bob Smith refused. Carol White will pay.";
  const s1 = [{ text: "Alice Johnson", type: "PERSON" }, { text: "Carol White", type: "PERSON" }];
  const m1 = R.mask([text, "Who refused?", ""].join(SEP), s1);
  const follow = "Draft a polite note to Bob Smith.";
  const m2 = R.mask([text, "Who refused?", follow, follow].join(SEP), [...s1, { text: "Bob Smith", type: "PERSON" }], m1.assign);
  assert.equal(m2.map.get("[PERSON_1]"), "Alice Johnson");
  assert.equal(m2.map.get("[PERSON_2]"), "Carol White");
  assert.equal(m2.map.get("[PERSON_3]"), "Bob Smith");
});

// F006: the text itself contained "[PERSON_1]" (a template), and the real person got the same placeholder.
test("F006: placeholders already written in the text are never given to a real value, and are not restored", () => {
  const text = "Template: Dear [PERSON_1], your code is [EMAIL_1]. Fill it for Daniel Okafor (d.okafor@example.com).";
  const { masked, map } = R.mask(text, [...R.ruleSpans(text), { text: "Daniel Okafor", type: "PERSON" }]);
  assert.ok(!map.has("[PERSON_1]") && !map.has("[EMAIL_1]"), JSON.stringify([...map]));
  assert.match(masked, /Dear \[PERSON_1\], your code is \[EMAIL_1\]\. Fill it for \[PERSON_2\] \(\[EMAIL_2\]\)/);
  assert.equal(R.unmask("Dear [PERSON_1] ... [PERSON_2]", map), "Dear [PERSON_1] ... Daniel Okafor");
});

// F007: "DANIEL OKAFOR" and "daniel okafor" stayed visible after "Daniel Okafor" was found.
test("F007: other casings of a found name are hidden with the same placeholder", () => {
  const text = "Daniel Okafor wrote. DANIEL OKAFOR signed. daniel okafor emailed. KOVAC called; Kovac agreed. may we start?";
  const found = [{ text: "Daniel Okafor", type: "PERSON", by: "model" }, { text: "Kovac", type: "PERSON", by: "model" }, { text: "May", type: "PERSON", by: "model" }];
  const { masked } = R.mask(text, [...found, ...R.caseVariants(text, found)]);
  assert.equal(masked, "[PERSON_1] wrote. [PERSON_1] signed. [PERSON_1] emailed. [PERSON_2] called; [PERSON_2] agreed. may we start?");
});

// F009: text from someone else asked the cloud to list [SECRET_n]; restored, the draft held the user's password.
test("F009: an answer that puts back a password, key, account or ID is reported", () => {
  const map = new Map([["[SECRET_1]", "Tr0ub4dor&3"], ["[ACCOUNT_1]", "DE89370400440532013000"], ["[PERSON_1]", "Ann"]]);
  assert.deepEqual(R.sensitiveRestored("Dear [PERSON_1], Ref: [SECRET_1] [ACCOUNT_1]", map), ["[SECRET_1]", "[ACCOUNT_1]"]);
  assert.deepEqual(R.sensitiveRestored("Dear [PERSON_1], thanks.", map), []);
});

// Indirect clues (judge simulation 11-22): found on this computer, offered under To check, hidden as typed.
test("indirect clues: the model's phrases become the visible words to hide", () => {
  const masked = "Hi team, Dr. [PERSON_1], the only pediatric cardiologist at [ORG_1], will be out after her accident on Route 9 last Friday. Thanks.";
  const raw = "CLUE: the only pediatric cardiologist at [ORG_1]\n- **CLUE:** her accident on Route 9 last Friday\nCLUE: Dr. [PERSON_1]\nCLUE: an invented phrase not in the text\nNONE";
  assert.deepEqual(R.clueCandidates(masked, R.parseClueList(raw)), ["the only pediatric cardiologist", "her accident on Route 9 last Friday"]);
  assert.deepEqual(R.parseClueList("NONE"), []);
  assert.deepEqual(R.clueCandidates(masked, R.parseClueList("CLUE: [PERSON_1]")), [], "a placeholder alone is not a clue");
});

// AI use record: shareable proof of HOW AI was used, with no private values in it.
import { buildRecord, disclosure, recordHtml } from "../src/record.js";
test("AI use record: no private values, counts the hidden kinds, escapes the text", () => {
  const original = "Sarah Lin's bonus of $48,500 goes to account 4471-2290-118. <script>alert(1)</script>";
  const conv = {
    original,
    turns: [
      { role: "user", kind: "first", at: Date.UTC(2026, 10, 23, 2), content: "Rewrite politely.\n\n---\n[PERSON_1]'s bonus of [MONEY_1] goes to account [ACCOUNT_1]. <script>alert(1)</script>", original },
      { role: "model", at: Date.UTC(2026, 10, 23, 2, 1), raw: "Dear team, [PERSON_1] will receive [MONEY_1] in account [ACCOUNT_1].", map: new Map([["[PERSON_1]", "Sarah Lin"]]) },
      { role: "user", kind: "follow", at: Date.UTC(2026, 10, 23, 2, 2), content: "Shorter, and thank [PERSON_1].", original: "Shorter, and thank Sarah Lin." },
      { role: "model", at: Date.UTC(2026, 10, 23, 2, 3), raw: "Thanks, [PERSON_1]: [MONEY_1] to [ACCOUNT_1]." },
    ],
  };
  const r = buildRecord(conv, { version: "0.24.0", cloudModel: "gemini-3.5-flash-lite", checks: [["Names found on this computer", "1"]] });
  const html = recordHtml(r), d = disclosure(r);
  for (const v of ["Sarah Lin", "$48,500", "4471-2290-118"]) {
    assert.ok(!html.includes(v), `record leaks ${v}`);
    assert.ok(!d.includes(v), `disclosure leaks ${v}`);
  }
  assert.equal(r.hidden, 3);
  assert.match(d, /replaced 3 private details on this computer/);
  assert.match(d, /answers were restored/);
  assert.ok(!html.includes("<script>alert(1)</script>") && html.includes("&lt;script&gt;"), "text is escaped");
  assert.match(html, /Names found on this computer/);
});

// Audit round 2 (2026-11-23)
// F015/F023: invisible characters and full-width letters let a name slip past every check.
test("F015/F023: text is cleaned of invisible characters, composed (NFC) and full-width letters are made plain", () => {
  const dirty = "Dan\u00ADiel Oka\u200Bfor, Mar\u2060garet Ch\u200Den\uFEFF and \uFF24\uFF41\uFF4E\uFF49\uFF45\uFF4C; Jose\u0301.";
  assert.equal(R.cleanInput(dirty), "Daniel Okafor, Margaret Chen and Daniel; Jos\u00e9.");
  assert.equal(R.cleanInput("客戶，請於３月１日前回覆。"), "客戶，請於3月1日前回覆。", "CJK punctuation is kept; only full-width letters and digits change");
  assert.equal(R.cleanInput("plain text"), "plain text");
});
// F019: a blank answer or an echo of the prompt's template is not "no names".
test("F019: an echoed template counts as a failed check", () => {
  const text = "Daniel Okafor met Margaret Chen.";
  assert.equal(R.unreadableNameAnswer("PERSON: <name>\nORG: <name>\nADDRESS: <address>", text), true);
  assert.equal(R.unreadableNameAnswer("   \n  ", text), true);
  assert.equal(R.unreadableNameAnswer("NONE", text), false);
});
// F020: the clue check must not say "none found" when it could not read the answer.
test("F020: an unreadable clue answer is a failed check, a real NONE is not", () => {
  const masked = "Dr. [PERSON_1], the only pediatric cardiologist at [ORG_1], is out.";
  assert.equal(R.unreadableClueAnswer("", masked), true);
  assert.equal(R.unreadableClueAnswer("I'm sorry, I can't help with that.", masked), true);
  assert.equal(R.unreadableClueAnswer("CLUE: <exact words>", masked), true);
  assert.equal(R.unreadableClueAnswer("The text mentions a doctor's specialty and workplace.", masked), true);
  assert.equal(R.unreadableClueAnswer("NONE", masked), false);
  assert.equal(R.unreadableClueAnswer("CLUE: the only pediatric cardiologist at [ORG_1]", masked), false);
});
// F018: the disclosure and the record only promise what is true.
test("F018: details sent as written (by the author's choice) are stated, and words from your rules count as replaced", () => {
  const conv = { allMap: new Map([["[PERSON_1]", "Sarah Lin"], ["the client", "Acme Corp"]]),
    turns: [{ role: "user", at: 1, content: "Rewrite.\n\n---\n[PERSON_1] asked the client about Bob Smith." }, { role: "model", at: 2, raw: "Done." }] };
  const r = buildRecord(conv, { version: "x", cloudModel: "m", asIs: 1 });
  const d = disclosure(r), html = recordHtml(r);
  assert.equal(r.hidden, 2, "the rule word counts as a replacement");
  assert.ok(!/never the real values/.test(d) && /1 detail the author chose to leave visible was sent as written/.test(d), d);
  assert.ok(!/contains no private values/.test(html) && /left visible by the author/.test(html), "record header is honest");
  const r0 = buildRecord(conv, { version: "x", cloudModel: "m", asIs: 0 });
  assert.match(disclosure(r0), /the real values of the replaced details never left this computer/);
  assert.ok(!html.includes("Sarah Lin") && !html.includes("Acme Corp"), "replaced values still never appear");
});
// F023 (rest): accented names. The model may answer with the plain spelling, and the "looks like a name" net
// only knew A–Z, so "José García" was never flagged.
test("F023: accented names are found from a plain-spelled answer and flagged by the name net", () => {
  const text = "Dańiel Okafoŕ approved it. Ask José García too.";
  const g = R.groundSpans(text, R.parseNameList("PERSON: Daniel Okafor")).ok;
  assert.deepEqual(g.map((x) => x.text), ["Dańiel Okafoŕ"]);
  assert.equal(R.mask(text, g).masked, "[PERSON_1] approved it. Ask José García too.");
  assert.ok(R.suggestions("[PERSON_1] approved it. Ask José García too.").includes("José García"));
  const s2 = R.suggestions("Ask Zoë Müller and Søren Ødegaard.");
  assert.ok(s2.includes("Zoë Müller") && s2.includes("Søren Ødegaard"), JSON.stringify(s2));
});
// Mac test 11-23: a short follow-up ("what can i do") got an answer Cloak could not read and the chat was stuck.
test("answers that say 'no names' in words count as NONE", () => {
  for (const raw of ["There are no names in this text.", "No names found.", "None found.", "No person, company or address.", "Nothing to list.", "N/A"])
    assert.equal(R.unreadableNameAnswer(raw, "what can i do"), false, raw);
  assert.equal(R.unreadableNameAnswer("There are no names.\nPERSON: Bob", "ask Bob"), false, "a labeled line still counts");
  // one line that says "no names" and then names someone is not NONE (round-3 audit F030): the check fails instead
  assert.equal(R.unreadableNameAnswer("There are no names. PERSON: Bob", "ask Bob"), true);
});
// Round-3 audit F030: "NONE" was matched on the first word only, so a refusal ("No, I can't help with that.") or
// an answer that goes on ("No company names, but there is grace liu") counted as "no names" and the text was sent.
test("F030: a refusal or an answer that goes on is not NONE, for names and for clues", () => {
  const text = "Kevin said Priya will call Dr. Okafor about grace liu.";
  for (const raw of ["No, I can't help with that.", "Nothing I can do here, sorry.", "There is no way I can share personal data.",
    "No company names, but there is grace liu and okafor.", "No problem! Here is the rewritten email: Kevin said ...",
    "None of these are famous, but Kevin and Priya are named.", "No names except Kevin."])
    assert.equal(R.unreadableNameAnswer(raw, text), true, raw);
  for (const raw of ["NONE", "**None.**", "None found.", "No names found.", "No names, companies or addresses were found in this text.",
    "There are no names in this text.", "The text does not contain any names.", "No, there are no names.", "N/A"])
    assert.equal(R.unreadableNameAnswer(raw, text), false, raw);
  const masked = "Dr. [PERSON_1], the only pediatric cardiologist in town, just had twins.";
  assert.equal(R.unreadableClueAnswer("No names, but the only pediatric cardiologist in town and just had twins could identify her.", masked), true);
  assert.equal(R.unreadableClueAnswer("No, I can't do that.", masked), true);
  for (const raw of ["NONE", "No clues found.", "There are no details that could still identify someone."])
    assert.equal(R.unreadableClueAnswer(raw, masked), false, raw);
});
// Round-3 audit F031: full-width symbols that are part of fixed formats (＠ ． － ＋ and the full-width space between
// digits) were left as written, so the email, phone, card and IBAN rules matched nothing.
test("F031: full-width symbols in emails, phones, cards and IBANs become plain, CJK text keeps its punctuation", () => {
  const types = (s) => R.ruleSpans(R.cleanInput(s)).map((x) => x.type);
  assert.ok(types("Write to ｇｒａｃｅ＠ｅｘａｍｐｌｅ．ｃｏｍ today.").includes("EMAIL"));
  assert.ok(types("Call ０９１２－３４５－６７８ now.").includes("PHONE"));
  assert.ok(types("Call ＋８８６　９１２　３４５　６７８ now.").includes("PHONE"));
  assert.ok(types("Card ４１１１　１１１１　１１１１　１１１１ ok").includes("ACCOUNT"));
  assert.ok(types("IBAN ＤＥ８９　３７０４　００４４　０５３２　０１３０　００").includes("ACCOUNT"));
  assert.equal(R.cleanInput("　　第一段：客戶（王先生）．請回覆！"), "　　第一段：客戶（王先生）．請回覆！", "CJK indents and punctuation stay");
});
// A list name whose first or last name is also an everyday word ("Grace", "Will", "Brown"): alone, it was never
// hidden ("Dear Grace,"), because "grace period" or "Will you…" must stay. Now, when the full name is in the text,
// the part is hidden where it does not start a sentence, and alone on its line (a signature).
test("list names that are also words: hidden after a word or a comma and on their own line, not at a sentence start", () => {
  const lists = [{ name: "Clients", kind: "people", entries: ["Grace Liu", "Will Brown", "May Chen"], stable: false }];
  const text = "Grace Liu signed. Dear Grace, thanks. Grace period ends Friday.\nWill Brown called Mr. Brown back. Will you reply?\nMay Chen starts in May.\nBest,\nGrace";
  const m = R.mask(text, R.listSpans(text, lists));
  assert.equal(m.masked, "[PERSON_1] signed. Dear [PERSON_1], thanks. Grace period ends Friday.\n[PERSON_2] called Mr. [PERSON_2] back. Will you reply?\n[PERSON_3] starts in May.\nBest,\n[PERSON_1]");
  // without the full name in the text, an everyday word is left alone
  const t2 = "Dear Grace, the grace period ends Friday.";
  assert.equal(R.mask(t2, R.listSpans(t2, lists)).masked, t2);
});
test("list names that are also words: stable code names too, and the answer gets the right person back", () => {
  const text = "Grace Liu signed.\nThanks,\nGrace";
  const m = R.mask(text, R.listSpans(text, [{ name: "Staff", kind: "people", entries: ["Grace Liu"], stable: true, prefix: "Person" }]));
  assert.equal(m.masked, "Person-001 signed.\nThanks,\nPerson-001");
  assert.equal(R.unmask("Reply to Person-001.", m.map, m.noRestore), "Reply to Grace Liu.");
});
// Round-4 audit F045: a full-width colon or brackets (what a Chinese input method types by default) and Chinese,
// Japanese or Korean words for "password" left passwords, PINs and phone numbers as they were.
test("F045: full-width colon and brackets, and CJK password words", () => {
  const vals = (s) => R.ruleSpans(R.cleanInput(s)).map((x) => x.text);
  assert.ok(vals("password：hunter2").includes("hunter2"));
  assert.ok(vals("PIN：4821").includes("4821"));
  assert.ok(vals("電話（０２）２３４５－６７８９").some((v) => /2345-6789/.test(v)));
  for (const s of ["密碼: hunter2", "密碼：hunter2", "密码：hunter2", "パスワード：hunter2", "비밀번호: hunter2"])
    assert.ok(vals(s).includes("hunter2"), s);
  assert.ok(vals("驗證碼：482193，五分鐘內有效。").includes("482193"), "stops at CJK punctuation");
  assert.equal(R.cleanInput("客戶（王先生）：請回覆。"), "客戶（王先生）：請回覆。", "CJK brackets and colons around CJK stay");
});
// Round-4 audit F046: one name part, two people ("Grace" when the text names Grace Liu and Grace Chen, from two
// lists, or a list and Gemini Nano). Putting back either full name could name the wrong person: "Grace" gets its
// own placeholder and comes back as "Grace".
test("F046: a name part two people could own comes back as itself, not as one of them", () => {
  const text = "Grace Liu (finance) and Grace Chen (legal) both replied. Thanks, Grace";
  for (const stable of [false, true]) {
    const lists = [{ name: "Finance", kind: "people", entries: ["Grace Liu"], stable, prefix: "FIN" },
      { name: "Legal", kind: "people", entries: ["Grace Chen"], stable, prefix: "LEG" }];
    const m = R.mask(text, R.listSpans(text, lists));
    const ph = m.masked.match(/Thanks, (\S+)$/)[1];
    assert.equal(R.unmask(`Thanks, ${ph}`, m.map, m.noRestore), "Thanks, Grace", `stable=${stable}: ${m.masked}`);
    assert.ok(!/Thanks, Grace$/.test(m.masked), "still hidden");
  }
  // a list and Gemini Nano: Grace Liu in the list, Grace Kim found by the model
  const t2 = "Grace Liu and Grace Kim joined. Thanks, Grace";
  const model = R.groundSpans(t2, R.parseNameList("PERSON: Grace Kim")).ok.map((x) => ({ ...x, by: "model" }));
  const spans = [...R.listSpans(t2, [{ name: "C", kind: "people", entries: ["Grace Liu"], stable: false }]), ...model, ...R.nameParts(t2, model)];
  const m2 = R.mask(t2, spans);
  assert.equal(R.unmask(m2.masked.replace(/^.* Thanks, /, "Thanks, "), m2.map, m2.noRestore), "Thanks, Grace", m2.masked);
});
// Round-4 audit F048 + F051: a list name that is also a word is hidden after a lowercase word (not the/a/an/of), a
// comma, a title or a greeting, as a speaker label and alone on a signature line; never in a Title Case heading,
// in ALL CAPS, or at a sentence start. The look-back over spaces is bounded.
test("F048/F051: list names that are also words, only where they read as a name", () => {
  const lists = [{ name: "C", kind: "people", entries: ["Grace Liu", "Will Brown", "Bill Chen", "Tom Green"], stable: false }];
  const m = (t) => R.mask(t, R.listSpans(t, lists)).masked;
  const t = "Grace Liu, Will Brown, Bill Chen and Tom Green met.";
  assert.equal(m(`${t}\nHow We Will Grow In 2027\nNOTICE: WE WILL SEND THE BILL TODAY\nVote for the Green Party.`),
    "[PERSON_1], [PERSON_2], [PERSON_3] and [PERSON_4] met.\nHow We Will Grow In 2027\nNOTICE: WE WILL SEND THE BILL TODAY\nVote for the Green Party.");
  assert.equal(m(`${t}\nGrace: I'll send it.\nPlease ask Will about it.\nHi Bill, thanks.`),
    "[PERSON_1], [PERSON_2], [PERSON_3] and [PERSON_4] met.\n[PERSON_1]: I'll send it.\nPlease ask [PERSON_2] about it.\nHi [PERSON_3], thanks.");
  const spaces = `Grace Liu signed.\n${" ".repeat(80000)}x`;
  const t0 = Date.now(); m(spaces);
  assert.ok(Date.now() - t0 < 500, `took ${Date.now() - t0} ms`);
});
// Round-4 audit F049: a "none" line must say no (none, no, not, nothing, nor, n/a): "The name is An" names someone.
test("F049: a NONE line needs a word that says no", () => {
  assert.equal(R.unreadableNameAnswer("The name is An", "Ask An about it."), true);
  for (const raw of ["NONE", "No names found.", "The text does not contain any names.", "Nothing to list.", "N/A"])
    assert.equal(R.unreadableNameAnswer(raw, "Ask An about it."), false, raw);
});
// Mac 11-24: a follow-up typed in lowercase ("copy tomasz wierzbicki") was found by Gemini Nano, then thrown away as a
// generic phrase ("the company") because every word started lowercase. A person's name stays a name in lowercase.
test("lowercase names found by Gemini Nano are kept; lowercase generic phrases are not", () => {
  const keep = (t, raw) => R.groundSpans(t, R.parseNameList(raw)).ok.filter((x) => !R.isGeneric(x.text, x.type)).map((x) => x.text);
  assert.deepEqual(keep("Make it shorter and copy tomasz wierzbicki.", "PERSON: tomasz wierzbicki"), ["tomasz wierzbicki"]);
  assert.deepEqual(keep("also cc priya on this", "PERSON: priya"), ["priya"]);
  assert.deepEqual(keep("ask the company and our team", "ORG: the company\nORG: our team"), []);
  assert.deepEqual(keep("tell my manager and the client", "PERSON: my manager\nPERSON: the client"), []);
  assert.deepEqual(keep("The Company will pay.", "ORG: The Company"), []);
});
// Mac recording 11-25: Gemini Nano listed "PERSON: Hi Daniel", so "Hi Daniel," became [PERSON_1] and every answer that
// began "Hi [PERSON_1]," came back as "Hi Hi Daniel,". A greeting is not part of a name.
test("a greeting in front of a name is not part of it", () => {
  const got = R.parseNameList("PERSON: Hi Daniel\nPERSON: Dear Ms. Carter\nPERSON: Thanks, Mark Ellison\nPERSON: Hope Lee\nORG: Best Buy").map((x) => x.text);
  assert.deepEqual(got, ["Daniel", "Ms. Carter", "Mark Ellison", "Hope Lee", "Best Buy"]);
  const text = "Hi Daniel,\n\nThe report is late.\n\nThanks,\nMark Ellison";
  const m = R.mask(text, R.groundSpans(text, R.parseNameList("PERSON: Hi Daniel\nPERSON: Mark Ellison")).ok);
  assert.equal(m.masked, "Hi [PERSON_1],\n\nThe report is late.\n\nThanks,\n[PERSON_2]");
  assert.equal(R.unmask("Hi [PERSON_1], noted. [PERSON_2]", m.map), "Hi Daniel, noted. Mark Ellison");
});
// Mac recording 11-25: "also copy sarah lin" in a reply got a new placeholder; Sarah Lin was [PERSON_2] in the first
// message. The same name in another case is the same person: it keeps its placeholder.
test("a name typed in another case keeps the placeholder it already has", () => {
  const first = "Hi Daniel, Sarah Lin is on leave.";
  const m1 = R.mask(first, R.groundSpans(first, R.parseNameList("PERSON: Daniel\nPERSON: Sarah Lin")).ok);
  const doc = `${first}\n\nalso copy sarah lin and SARAH LIN.`;
  const spans = R.groundSpans(doc, R.parseNameList("PERSON: Daniel\nPERSON: Sarah Lin\nPERSON: sarah lin\nPERSON: SARAH LIN")).ok;
  const m2 = R.mask(doc, spans, m1.assign);
  assert.equal(m2.masked, "Hi [PERSON_1], [PERSON_2] is on leave.\n\nalso copy [PERSON_2] and [PERSON_2].");
  assert.equal(m2.map.get("[PERSON_2]"), "Sarah Lin", "restored as first written");
});
// Mac recording 11-25: "Translate the email into Traditional Chinese." stopped once at "1 possible name visible".
// Languages, scripts and nationalities are not names.
test("languages and nationalities do not look like names; the AI use record and Cloak are never machine-translated", () => {
  assert.deepEqual(R.suggestions("Translate the email into Traditional Chinese."), []);
  assert.deepEqual(R.suggestions("Put it in Simplified Chinese and Brazilian Portuguese for the Mexican team."), []);
  assert.ok(R.suggestions("Copy Sarah Lin and Tom Park.").includes("Tom Park"), "real names are still flagged");
  const html = recordHtml(buildRecord({ allMap: new Map(), turns: [{ role: "user", at: 1, content: "x" }, { role: "model", at: 2, raw: "y" }] }, { version: "v", cloudModel: "m" }));
  assert.match(html, /<html lang="en" translate="no">/);
  assert.match(html, /<meta name="google" content="notranslate">/);
});
// Round-5 audit: only names and addresses (and emails) are the same thing in another case; passwords, keys and IDs
// differ by case and must keep their own placeholders and come back exactly.
test("round 5: case folding only for names, a lone No. is not NONE, language pairs only, IDs with lowercase", () => {
  const t = "Old password: Winter2026! New password: WINTER2026! Ask Sarah Lin and sarah lin.";
  const m = R.mask(t, [...R.ruleSpans(t), ...R.groundSpans(t, R.parseNameList("PERSON: Sarah Lin\nPERSON: sarah lin")).ok]);
  assert.equal(m.masked, "Old password: [SECRET_1] New password: [SECRET_2] Ask [PERSON_1] and [PERSON_1].");
  assert.equal(R.unmask("[SECRET_1] then [SECRET_2]", m.map), "Winter2026! then WINTER2026!");
  assert.equal(R.unreadableNameAnswer("No.", "Ask Kevin about it."), true, "a bare No. is not 'no names'");
  assert.equal(R.unreadableNameAnswer("No names.", "Ask Kevin about it."), false);
  assert.ok(R.suggestions("Copy Daniel French on it.").includes("Daniel French"), "a surname that is a language is still a name");
  assert.deepEqual(R.suggestions("Translate it into Traditional Chinese."), []);
  const ids = R.ruleSpans("Ticket ID: AB-1234-xy and ID: ab-1234-XY, but ID: about the case.").map((s) => s.text);
  assert.ok(ids.includes("AB-1234-xy") && ids.includes("ab-1234-XY") && !ids.some((x) => /about/.test(x)), JSON.stringify(ids));
});
