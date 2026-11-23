// docs/GUIDE.md -> dist/guide.html. The publish job builds this on the day the repo goes public, so the converter
// must finish on any Markdown (round-3 audit F033: three common forms made it loop for ever) and escape everything.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { guideHtml, guideImages } from "../guide.mjs";

const within = (ms, f) => { const t = Date.now(); const r = f(); assert.ok(Date.now() - t < ms, `took ${Date.now() - t} ms`); return r; };

test("F033: Markdown forms that used to loop for ever finish", () => {
  for (const md of ["# T\n\n--- end of part 1\n", "# T\r\n\r\n## Part\r\ntext\r\n", "a | b\n--- | ---\n1 | 2\n", "#nospace\n", "-item\n", "1.item\n", "  | indented\n"])
    assert.match(within(1000, () => guideHtml(md)), /<\/main>/, JSON.stringify(md));
  assert.match(guideHtml("# T\r\n\r\n## Part\r\n"), /<h2>Part<\/h2>/, "Windows line ends read as headings");
});

test("the real guide converts quickly and every picture it shows exists", () => {
  const md = readFileSync(new URL("../docs/GUIDE.md", import.meta.url), "utf8");
  const html = within(1000, () => guideHtml(md));
  assert.match(html, /<h1>How to use Cloak<\/h1>/);
  const pics = guideImages(md);
  assert.ok(pics.length >= 5);
  for (const f of pics) assert.ok(existsSync(new URL(`../docs/${f}`, import.meta.url)), f);
});

test("F043: links and pictures cannot carry script or break out of their attribute", () => {
  const html = guideHtml('[x](javascript:alert(1)) [y](a"onmouseover="alert(1)) ![a" onerror="alert(1)](x.png) [ok](https://example.com) <i>audit</i>');
  assert.ok(!/href="javascript:/i.test(html), html);
  assert.ok(!/"onmouseover="|" onerror="/.test(html), html);
  assert.match(html, /href="https:\/\/example\.com"/);
  assert.ok(html.includes("&lt;i&gt;audit&lt;/i&gt;"));
});
