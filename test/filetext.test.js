import { test } from "node:test";
import assert from "node:assert/strict";
import { linesFromItems, reflow, stripRows, cleanOcr, joinStrips, appendText, fileKind } from "../src/filetext.js";

// a pdf.js text item at (x, y) with a 10pt font
const it = (str, x, y, width, hasEOL = false) => ({ str, transform: [10, 0, 0, 10, x, y], width, hasEOL });

test("wrapped prose is joined, short lines (an address) keep their line breaks, a gap starts a paragraph", () => {
  const items = [
    it("Grace Liu", 72, 700, 45, true),
    it("2217 Maple Ave", 72, 688, 70, true),
    it("Austin, TX 78704", 72, 676, 80, true),
    // paragraph after a bigger gap; two lines run to the right margin, the third is the paragraph's end
    it("Dear Ms. Liu, your MRI results from Bayview Clinic are ready and Dr. Samuel", 72, 640, 400, true),
    it("Ortiz would like to discuss them with you on Monday. Please call us at", 72, 628, 395, true),
    it("555-0142.", 72, 616, 50, true),
  ];
  assert.equal(reflow(linesFromItems(items)),
    "Grace Liu\n2217 Maple Ave\nAustin, TX 78704\n\n" +
    "Dear Ms. Liu, your MRI results from Bayview Clinic are ready and Dr. Samuel Ortiz would like to discuss them with you on Monday. Please call us at 555-0142.");
});

test("a short page where most gaps are paragraph gaps still keeps its paragraphs", () => {
  const items = [
    it("Your next appointment is with Dr. Rafael Moreno on April 14 at 9:30 AM. If you need to", 72, 700, 400, true),
    it("reschedule, please call Laura Kim at least two days before.", 72, 688, 300, true),
    it("Sincerely,", 72, 664, 50, true),
    it("Laura Kim", 72, 640, 50, true),
    it("Patient Services", 72, 628, 80, true),
  ];
  assert.equal(reflow(linesFromItems(items)),
    "Your next appointment is with Dr. Rafael Moreno on April 14 at 9:30 AM. If you need to reschedule, please call Laura Kim at least two days before.\n\n" +
    "Sincerely,\n\nLaura Kim\nPatient Services");
});

test("a word hyphenated at the end of a line is joined back; a number wrapped at its dash keeps the dash", () => {
  const items = [
    it("The settlement covers the full reimburse-", 72, 700, 400, true),
    it("ment of costs, account 4417-", 72, 688, 395, true),
    it("2290 included.", 72, 676, 60, true),
  ];
  assert.equal(reflow(linesFromItems(items)), "The settlement covers the full reimbursement of costs, account 4417-2290 included.");
});

test("items on the same line without an EOL mark are one line; a new y without EOL is a new line", () => {
  const items = [it("Invoice ", 72, 700, 40), it("INV-2291", 112, 700, 40), it("Total: $4,200", 72, 680, 60)];
  assert.deepEqual(linesFromItems(items).map((l) => l.text), ["Invoice INV-2291", "Total: $4,200"]);
});

test("an empty page gives no text", () => {
  assert.equal(reflow(linesFromItems([])), "");
  assert.equal(reflow(linesFromItems([it(" ", 0, 0, 1)])), "");
});

test("strips are cut on empty rows, never through a line of text, and blank strips are skipped", () => {
  // 1000 rows: text lines of 12 rows every 20 rows, blank bottom margin
  const ink = Array.from({ length: 1000 }, (_, y) => (y < 900 && y % 20 < 12 ? 50 : 0));
  const strips = stripRows(ink, 400, 0.75);
  assert.ok(strips.length >= 2);
  for (const [a] of strips.slice(1)) assert.equal(ink[a], 0, `cut at ${a} goes through text`);
  assert.ok(strips.at(-1)[1] <= 1000);
  // every text row is inside some strip
  for (let y = 0; y < 900; y++) if (ink[y]) assert.ok(strips.some(([a, b]) => y >= a && y < b), `row ${y} lost`);
  assert.ok(strips.at(-1)[1] <= 900 + 8, `blank bottom margin is cut off: ${JSON.stringify(strips.at(-1))}`);
  assert.deepEqual(stripRows(ink, 400, "whole"), [[0, 1000]]);
  assert.deepEqual(stripRows(new Array(300).fill(1), 400, 0.75), [[0, 300]]); // short picture: one strip
});

test("what Nano wraps around the text is removed", () => {
  assert.equal(cleanOcr("```\nGrace Liu\n```"), "Grace Liu");
  assert.equal(cleanOcr("Here is the text from the image:\nGrace Liu"), "Grace Liu");
  assert.equal(cleanOcr("NONE"), "");
  assert.equal(cleanOcr("a  \n\n\n\nb"), "a\n\nb");
  assert.equal(joinStrips(["Dear Ms. Liu,", "", " your results "]), "Dear Ms. Liu,\nyour results");
});

test("file text is added after the existing text, never replacing it", () => {
  assert.equal(appendText("", " Hello "), "Hello");
  assert.equal(appendText("Note:\n", "Hello"), "Note:\n\nHello");
  assert.equal(appendText("Note", "  "), "Note");
});

test("file kinds", () => {
  assert.equal(fileKind("a.PDF", ""), "pdf");
  assert.equal(fileKind("scan", "application/pdf"), "pdf");
  assert.equal(fileKind("Screenshot 2026-11-21.png", "image/png"), "picture");
  assert.equal(fileKind("photo.heic", "image/heic"), null);
  assert.equal(fileKind("notes.docx", ""), null);
});
