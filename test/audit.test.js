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
  assert.equal(R.unreadableNameAnswer("", text), false);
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
