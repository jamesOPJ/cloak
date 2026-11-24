// End-to-end test for step 1's "Open a PDF or picture": loads the built extension in headless Chrome with a stand-in
// for Gemini Nano, opens the fictional files in test/fixtures (button, paste, drop), and checks that
//  - a PDF with text comes out as the same text, with short lines (addresses) kept and wrapped lines joined;
//  - pictures and scanned pages go ONLY to the on-device model, and nothing leaves the computer while reading;
//  - text is added after what is there, never replacing it;
//  - after asking the real cloud model, no private value from the files is in any network request.
// usage: PUPPETEER_PATH=... node e2e/files.e2e.mjs   (run node e2e/make-fixtures.mjs first if test/fixtures is empty)
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { FILES } from "../test/files.js";

const require = createRequire(import.meta.url);
const puppeteer = require(process.env.PUPPETEER_PATH || "puppeteer");
const fx = (f) => new URL(`../test/fixtures/${f}`, import.meta.url).pathname;
const [LETTER, SHOT, SCAN] = FILES;
const textOf = (f) => f.pages.join("\n\n");

// What the stand-in "finds" as names: every listed value that is in the prompt's text.
const NAMES = ["PERSON: Helen Carter", "PERSON: Rafael Moreno", "PERSON: Laura Kim", "ORG: Northgate Family Practice",
  "ADDRESS: 1450 Willow Lane, Apt 3B", "ADDRESS: 88 Harbor Street, Portland, OR 97204",
  "PERSON: Daniel Brooks", "PERSON: Megan Ellis", "PERSON: Megan", "ADDRESS: 2290 Riverside Drive", "ORG: Summit Federal Bank",
  "ORG: Harlow Partners Realty", "PERSON: Victor Huang", "ADDRESS: 77 Cedar Court, Mapleton, IL 62199"];

function fakeNano(names) {
  self.__onDevicePrompts = [];
  self.__images = [];          // { width, height } of every picture the on-device model was given
  self.__ocrAnswers = [];      // what the stand-in "reads" from the next pictures, in order
  self.__ocrDelay = 300;
  self.__pictureState = "available";
  let state = "available";
  const wantsImage = (o) => (o?.expectedInputs || []).some((i) => i.type === "image");
  self.LanguageModel = {
    availability: async (o) => (wantsImage(o) ? self.__pictureState : state),
    create: async (opts = {}) => {
      if (wantsImage(opts) && self.__pictureState !== "available") {
        self.__pictureState = "downloading";
        const m = new EventTarget();
        opts.monitor?.(m);
        for (const loaded of [0.3, 1]) {
          await new Promise((r) => setTimeout(r, 300));
          const ev = new Event("downloadprogress"); ev.loaded = loaded; m.dispatchEvent(ev);
        }
        self.__pictureState = "available";
      }
      return {
        prompt: async (contents) => {
          const parts = contents.flatMap((c) => c.content || []);
          const img = parts.find((p) => p.type === "image");
          const text = parts.filter((p) => p.type === "text").map((p) => p.value).join("\n");
          self.__onDevicePrompts.push({ text, image: !!img });
          if (img) {
            self.__images.push({ width: img.value.width, height: img.value.height });
            await new Promise((r) => setTimeout(r, self.__ocrDelay));
            return self.__ocrAnswers.shift() ?? "NONE";
          }
          await new Promise((r) => setTimeout(r, 150));
          if (/single word OK/.test(text)) return "OK";
          if (/private topics/.test(text)) return /cholesterol/.test(text) ? "HEALTH: cholesterol is slightly high" : "NONE";
          const body = text.split("TEXT:\n").pop();
          const found = names.filter((n) => body.includes(n.split(": ")[1]));
          return found.length ? found.join("\n") : "None";
        },
        // Nano writes a picture's text a few words at a time; the panel shows them as they come
        promptStreaming: (contents) => {
          const parts = contents.flatMap((c) => c.content || []);
          const img = parts.find((p) => p.type === "image");
          self.__onDevicePrompts.push({ text: parts.filter((p) => p.type === "text").map((p) => p.value).join("\n"), image: !!img, streamed: true });
          if (img) self.__images.push({ width: img.value.width, height: img.value.height });
          const answer = img ? (self.__ocrAnswers.shift() ?? "NONE") : "None";
          const words = answer.match(/\S+\s*/g) || [answer];
          const each = Math.max(5, self.__ocrDelay / words.length);
          return new ReadableStream({
            async pull(ctl) {
              const w = words.shift();
              if (w === undefined) return ctl.close();
              await new Promise((r) => setTimeout(r, each));
              ctl.enqueue(w);
            },
          });
        },
        destroy() {},
      };
    },
  };
}

const browser = await puppeteer.launch({ headless: true, pipe: true, enableExtensions: true, args: ["--no-sandbox"] });
let failures = 0;
const fail = (msg) => { failures++; console.log("FAIL", msg); };
const pass = (msg) => console.log("ok  ", msg);
const check = (ok, good, bad) => (ok ? pass(good) : fail(bad));
try {
  const id = await browser.installExtension(new URL("../dist", import.meta.url).pathname);
  // installing opens Cloak in its own tab; if that tab appeared after ours, it would push ours into the background
  // (no animation frames there, so clicks and scrolling stall). Close it first.
  const auto = await browser.waitForTarget((t) => t.url().endsWith(`${id}/panel.html`), { timeout: 5000 }).catch(() => null);
  await (await auto?.page())?.close();
  const page = await browser.newPage();
  await page.setViewport({ width: 1100, height: 900 });
  await page.evaluateOnNewDocument(fakeNano, NAMES);
  const requests = []; // every request, with or without a body
  const errors = [];
  page.on("request", (r) => requests.push({ url: r.url(), body: r.postData() || "" }));
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto(`chrome-extension://${id}/panel.html`);
  await page.bringToFront();
  const wait = (fn, arg, timeout = 30000) => page.waitForFunction(fn, { timeout, polling: 200 }, arg);
  await wait(() => !document.getElementById("app").hidden);
  const status = () => page.$eval("#filemsg", (e) => (e.closest("#filestatus").checkVisibility() ? e.textContent : ""));
  const value = () => page.$eval("#text", (e) => e.value);
  const idle = () => wait(() => document.getElementById("filestop").hidden && !document.getElementById("filestatus").hidden, null, 60000)
    .catch(async (e) => { console.log("still reading:", await status(), "| errors:", errors.join(" | ")); throw e; });
  // While a file is read, Firebase may still be starting up in the background (App Check, Remote Config):
  // that traffic carries no text. What must not happen: any AI call, or any request carrying the file's content.
  const offline = (from, what, f) => {
    const during = requests.slice(from).filter((r) => !/^(chrome-extension|data|blob):/.test(r.url));
    const bad = during.filter((r) => /generateContent|generativelanguage|firebasevertexai|firebaseml/.test(r.url) ||
      f.keys.some((k) => r.body.includes(k)) || f.pages.some((p) => r.body.includes(p.slice(0, 30))));
    check(!bad.length, `${what}: no AI call and none of its text left the computer while reading (${during.length} Firebase start-up request(s))`,
      `${what}: sent while reading: ${bad.map((r) => r.url.slice(0, 80)).join(", ")}`);
  };
  // put a file into the page as a File object (for paste / drop)
  const fileInPage = (path, name, type) => readFileSync(path).toString("base64");
  const send = (kind, path, name, type) => page.evaluate(async (k, b64, n, t) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], n, { type: t }));
    if (k === "paste") document.getElementById("text").dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    else {
      document.getElementById("rows").dispatchEvent(new DragEvent("dragover", { dataTransfer: dt, bubbles: true, cancelable: true }));
      document.getElementById("rows").dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
    }
  }, kind, fileInPage(path), name, type);

  // 1. a PDF with text, through the button
  let from = requests.length;
  await (await page.$("#file")).uploadFile(fx(LETTER.file));
  await idle();
  offline(from, "PDF with text", LETTER);
  const got = await value();
  check(got === textOf(LETTER), "the PDF's text comes out exactly (2 pages, address lines kept, wrapped lines joined)",
    `PDF text differs:\n--- got\n${got}\n--- want\n${textOf(LETTER)}`);
  const st1 = await status();
  check(/^Added [\d,]+ characters from clinic-letter\.pdf \(2 pages\)\.$/.test(st1), `status: "${st1}"`, `status after PDF: "${st1}"`);
  check(await page.evaluate(() => !self.__onDevicePrompts.some((p) => p.image)), "a PDF with text never goes to the AI as a picture", "PDF with text was sent as a picture");
  // chat layout: the text box stays open and "What the cloud will see" shows the hidden version under it
  check(await page.evaluate(() => document.getElementById("text").checkVisibility() && document.getElementById("firstbox").checkVisibility()),
    "the read text is in the box, with “What the cloud will see” under it", "no preview under the box after reading");
  await wait(() => /\[PERSON_\d+\]/.test([...document.querySelectorAll("#rows .pv")].map((e) => e.textContent).join("")));
  const pv = await page.evaluate(() => [...document.querySelectorAll("#rows .pv")].map((e) => e.textContent).join("\n"));
  const shownLetter = LETTER.keys.filter((k) => pv.includes(k));
  check(!shownLetter.length, "every private value from the PDF is hidden in the cloud preview", `visible in preview: ${shownLetter.join(", ")}`);

  // 2. a screenshot, pasted: read on this computer, ADDED after the PDF's text
  await page.evaluate((t) => { self.__ocrAnswers = [t]; }, textOf(SHOT));
  from = requests.length;
  await send("paste", fx(SHOT.file), "Screenshot 2026-11-21 at 10.02.11.png", "image/png");
  await idle();
  offline(from, "pasted screenshot", SHOT);
  const v2 = await value();
  const want2 = textOf(LETTER) + "\n\n" + textOf(SHOT);
  const at = [...want2].findIndex((c, i) => v2[i] !== c);
  check(v2 === want2, "a pasted screenshot is read and added after the PDF's text (nothing replaced)",
    `after paste, first difference at ${at}: got ${JSON.stringify(v2.slice(at - 30, at + 60))} want ${JSON.stringify(want2.slice(at - 30, at + 60))} (lengths ${v2.length}/${want2.length})`);
  const imgs = await page.evaluate(() => self.__images);
  check(imgs.length === 1 && imgs[0].width <= 1536, `the screenshot went to the on-device model as 1 picture (${JSON.stringify(imgs)})`, `pictures given: ${JSON.stringify(imgs)}`);
  const st2 = await status();
  check(/read from Screenshot .*by on-device AI in \d+ s\./.test(st2) && /can misread or skip words/.test(st2), `status: "${st2}"`, `status after screenshot: "${st2}"`);
  // added below earlier text: the page does not jump, a button takes you to the new rows
  await page.click("#fileshow");
  await wait(() => { const r = document.querySelector("#rows .crow.fresh")?.getBoundingClientRect(); return r && r.top >= 0 && r.bottom <= innerHeight; }, null, 5000)
    .then(() => pass("'Show new text' scrolls to the new rows, which light up"), () => fail("'Show new text' did not bring the new rows into view"));
  await page.evaluate(() => scrollTo(0, 0));

  // 3. a scanned PDF (only a picture), dropped on the page: the page is rendered and read by the on-device model
  await page.evaluate((t) => { self.__ocrAnswers = [t]; self.__images = []; }, textOf(SCAN));
  from = requests.length;
  // ... while the Cloak tab is in the BACKGROUND (pdf.js once waited for screen repaints there and hung forever)
  const other = await browser.newPage();
  await other.bringToFront();
  await send("drop", fx(SCAN.file), SCAN.file, "application/pdf");
  await idle();
  pass("a scanned page is read while the Cloak tab is in the background");
  await page.bringToFront();
  await other.close();
  offline(from, "dropped scanned PDF", SCAN);
  check((await value()).endsWith("\n\n" + textOf(SCAN)), "a dropped scanned PDF is read by the on-device model and added", `after drop: ${(await value()).slice(-300)}`);
  const scanImgs = await page.evaluate(() => self.__images);
  check(scanImgs.length === 1, `blank space below the text is skipped: ${scanImgs.length} picture(s) for a page with text only at the top`, `scan pictures: ${JSON.stringify(scanImgs)}`);
  const st3 = await status();
  check(/1 page was a picture, read by on-device AI/.test(st3), `status: "${st3}"`, `status after scan: "${st3}"`);
  // the same file again, slowly, in the foreground: what the user sees while Nano reads
  await page.evaluate((t) => { self.__ocrAnswers = [t]; self.__ocrDelay = 4000; }, textOf(SCAN));
  const lenBefore = (await value()).length;
  await send("drop", fx(SCAN.file), SCAN.file, "application/pdf");
  await wait(() => (document.getElementById("rlive").textContent.match(/\S+/g) || []).length >= 3);
  const card = await page.evaluate(() => ({
    card: document.getElementById("reading").checkVisibility(),
    thumb: !!document.querySelector("#rthumb canvas")?.width,
    band: document.getElementById("rband").checkVisibility(),
    step: document.getElementById("rstep").textContent,
    bar: parseFloat(document.getElementById("rbarfill").style.width),
    live: document.getElementById("rlive").textContent,
    kind: document.getElementById("rkind").textContent,
    status: document.getElementById("filestatus").checkVisibility(),
  }));
  check(card.card && card.thumb && card.band && card.kind === "PDF" && !card.status,
    `while reading: a card with a picture of the page and the part being read (${JSON.stringify({ step: card.step, bar: card.bar })})`, `reading card: ${JSON.stringify(card)}`);
  check(/^On-device AI is reading page 1 of 1/.test(card.step) && card.bar > 0 && card.bar < 100, `step "${card.step}", bar ${card.bar}%`, `step/bar: ${JSON.stringify(card)}`);
  check(SCAN.pages[0].startsWith(card.live.trim()) && card.live.trim().length < SCAN.pages[0].length,
    `the words appear while Nano writes them ("${card.live.trim().slice(0, 40)}…")`, `live text: ${JSON.stringify(card.live)}`);
  await page.screenshot({ path: "/tmp/cloak-reading.png" });
  await idle();
  const fresh = await page.evaluate(() => [...document.querySelectorAll("#rows .crow.fresh .orig")].map((e) => Number(e.dataset.start)));
  check(fresh.length > 0 && fresh.every((st) => st >= lenBefore), `after reading, the ${fresh.length} new rows light up (and only those)`, `fresh rows: ${JSON.stringify(fresh)} (new text from ${lenBefore})`);
  await page.$eval("#text", (e, n) => { e.value = e.value.slice(0, n); e.dispatchEvent(new Event("input")); }, lenBefore);
  await page.evaluate(() => { self.__ocrDelay = 300; });
  // dragging a file over the page shows the drop overlay; leaving hides it
  const over = await page.evaluate(() => {
    const dt = new DataTransfer(); dt.items.add(new File(["x"], "a.pdf", { type: "application/pdf" }));
    document.getElementById("rows").dispatchEvent(new DragEvent("dragover", { dataTransfer: dt, bubbles: true, cancelable: true }));
    const shown = document.getElementById("dropzone").checkVisibility();
    document.dispatchEvent(new DragEvent("dragleave", { dataTransfer: dt, bubbles: true, relatedTarget: null }));
    return { shown, after: document.getElementById("dropzone").checkVisibility() };
  });
  check(over.shown && !over.after, "dragging a file over the page shows the big drop area, leaving hides it", `drop area: ${JSON.stringify(over)}`);

  // 4. picture support not downloaded yet: a button, then the same file is read after the download
  await page.evaluate((t) => { self.__pictureState = "downloadable"; self.__ocrAnswers = [t]; }, "Hello from a second screenshot.");
  await (await page.$("#file")).uploadFile(fx(SHOT.file));
  await wait(() => document.getElementById("fileenable").checkVisibility());
  pass(`picture support missing: "${await status()}" + button "Turn on picture reading"`);
  await page.click("#fileenable");
  await idle();
  check((await value()).endsWith("Hello from a second screenshot."), "after 'Turn on picture reading' the same picture is read", `after download: ${(await value()).slice(-120)}`);

  // 5. Stop while reading a picture keeps what was read
  await page.evaluate(() => { self.__ocrDelay = 2500; self.__ocrAnswers = ["Partial text kept."]; });
  await send("paste", fx(SHOT.file), "shot.png", "image/png");
  await wait(() => document.getElementById("filestop").checkVisibility());
  await page.click("#filestop");
  await idle();
  const st5 = await status();
  check(/Stopped: kept what was read so far\./.test(st5), `Stop: "${st5}"`, `after Stop: "${st5}"`);
  await page.evaluate(() => { self.__ocrDelay = 300; });

  // 6. files Cloak can't read get a clear message, and the text stays as it was
  const before = await value();
  await (await page.$("#file")).uploadFile(new URL("../README.md", import.meta.url).pathname);
  await idle();
  const st6 = await status();
  check(/Cloak reads PDFs and pictures/.test(st6) && (await value()) === before, `other files: "${st6}"`, `other file: "${st6}"`);
  await page.click("#fileok");
  check(!(await page.$eval("#filestatus", (e) => e.checkVisibility())), "OK closes the message",
    `message still shown after OK: ${await page.evaluate(() => { const b = document.getElementById("fileok").getBoundingClientRect(); const at = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2); return JSON.stringify({ msg: document.getElementById("filemsg").textContent.slice(0, 60), at: at?.id || at?.className, b: [b.x, b.y, b.width] }); })}`);

  // 7. ask the real cloud model; nothing from the files may be in any request
  await page.$eval("#text", (e) => { e.value = e.value.replace(/\n\nHello from a second screenshot\.(\n\nPartial text kept\.)?$/, ""); e.dispatchEvent(new Event("input")); });
  await page.type("#task", "List the dates and amounts in this text.");
  await wait(() => !document.getElementById("ask").disabled, null, 90000).catch(async (e) => {
    console.log("ask stays disabled:", await page.evaluate(() => [document.getElementById("ask").textContent, document.getElementById("asknote").textContent,
      document.getElementById("checks").textContent].join(" | ")));
    throw e;
  });
  from = requests.length;
  await page.click("#ask");
  await new Promise((r) => setTimeout(r, 800));
  // words that look like names still visible: the first press only points at them, the second sends
  const gated = await page.evaluate(() => [document.getElementById("ask").textContent, document.getElementById("asknote").textContent]);
  if (/Send anyway/.test(gated[0])) {
    check(!requests.slice(from).some((r) => /generateContent/.test(r.url)), `possible names visible: the first press sent nothing ("${gated[0]}")`, "the first press sent the text");
    await page.click("#ask");
  }
  await wait(() => document.querySelector("#thread .bubble.ai:not(.typing)"), null, 90000);
  const cloud = requests.slice(from).filter((r) => /generateContent/.test(r.url));
  const keys = FILES.flatMap((f) => f.keys);
  const leaked = keys.filter((k) => requests.some((r) => r.body.includes(k)));
  check(cloud.length >= 1 && !leaked.length, `0 of ${keys.length} private values from the 3 files in ${requests.filter((r) => r.body).length} request bodies (${cloud.length} cloud call)`,
    `LEAKED: ${leaked.join(" ; ")} (cloud calls: ${cloud.length})`);
  const ocrPrompt = "Copy all the text in this image";
  check(!requests.some((r) => r.body.includes(ocrPrompt)), "the picture-reading prompt never went over the network", "picture prompt found in a request");
  const answer = await page.$eval("#thread .bubble.ai:not(.typing) .content", (e) => e.textContent);
  check(/186\.40|612,000|75\.00/.test(answer), `the answer is restored with the real values ("${answer.slice(0, 90).replace(/\n/g, " ")}…")`, `answer: ${answer.slice(0, 200)}`);

  const shown = await page.evaluate(() => [...document.querySelectorAll("[hidden]")].filter((e) => e.checkVisibility()).map((e) => e.id || e.className));
  check(!shown.length, "everything marked hidden is off screen", `hidden but shown: ${shown.join(", ")}`);
  const real = errors.filter((e) => !/Failed to load resource|favicon/.test(e));
  check(!real.length, "no page errors", `page errors: ${real.join(" | ")}`);
  if (process.argv.includes("--shot")) await page.screenshot({ path: process.argv[process.argv.indexOf("--shot") + 1], fullPage: true });
} finally {
  await browser.close();
}
console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
process.exit(failures ? 1 : 0);
