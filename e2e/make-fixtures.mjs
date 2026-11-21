// Builds test/fixtures/ from test/files.js: a PDF with text, an email screenshot, and a scanned PDF (picture only).
// usage: PUPPETEER_PATH=... node e2e/make-fixtures.mjs
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { FILES, toHtml } from "../test/files.js";

const require = createRequire(import.meta.url);
const puppeteer = require(process.env.PUPPETEER_PATH || "puppeteer");
const dir = new URL("../test/fixtures/", import.meta.url).pathname;
mkdirSync(dir, { recursive: true });
const browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox"] });
try {
  const page = await browser.newPage();
  for (const f of FILES) {
    if (f.kind === "text-pdf") {
      await page.setContent(toHtml(f));
      writeFileSync(dir + f.file, await page.pdf({ format: "Letter", margin: { top: 0, bottom: 0, left: 0, right: 0 } }));
    } else if (f.kind === "screenshot") {
      await page.setViewport({ width: 790, height: 400, deviceScaleFactor: 2 }); // a Retina screenshot
      await page.setContent(toHtml(f));
      await page.screenshot({ path: dir + f.file, fullPage: true });
    } else {
      // a scan: a 150-dpi picture of the page, slightly tilted, with paper noise, wrapped in a PDF with no text
      await page.setViewport({ width: 800, height: 1000, deviceScaleFactor: 1.6 });
      await page.setContent(toHtml(f, true));
      const png = "/tmp/cloak-scan.png";
      await page.screenshot({ path: png, fullPage: true });
      execFileSync("python3", ["-c", `
import random, sys
from PIL import Image, ImageFilter
random.seed(7)
im = Image.open(sys.argv[1]).convert("L")
im = im.rotate(0.7, resample=Image.BICUBIC, expand=True, fillcolor=255).filter(ImageFilter.GaussianBlur(0.5))
px = im.load()
w, h = im.size
for _ in range(w * h // 60):
    x, y = random.randrange(w), random.randrange(h)
    px[x, y] = max(0, min(255, px[x, y] + random.randint(-70, 40)))
im.convert("RGB").save(sys.argv[2], "PDF", resolution=150)
`, png, dir + f.file]);
    }
    console.log("made", f.file);
  }
} finally {
  await browser.close();
}
