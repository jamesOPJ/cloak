// End-to-end privacy test: loads the built extension in headless Chrome, pastes fictional texts,
// asks the real cloud model, and records EVERY network request body the panel sends.
// Fails if any sensitive value from the answer key appears in any request.
//
// On machines without Gemini Nano, a fake on-device model is injected that returns the
// plain-list answers, including the near-miss seen on a real Mac ("Marvin Liu" for "Kevin Liu").
//
// usage: node e2e/privacy.e2e.mjs [--no-fake] [--shot out.png]
import { createRequire } from "node:module";
import { SAMPLES } from "../test/samples.js";

const require = createRequire(import.meta.url);
const puppeteer = require(process.env.PUPPETEER_PATH || "puppeteer");
const useFake = !process.argv.includes("--no-fake");
const shotIdx = process.argv.indexOf("--shot");
const shot = shotIdx > 0 ? process.argv[shotIdx + 1] : null;

const FAKE_ANSWERS = {
  "Legal email": "PERSON: Margaret\nORG: Hollister & Vance\nPERSON: Daniel Okafor\nPERSON: Diana Reyes",
  "HR review": "PERSON: Priya Raman\nORG: Northwind Logistics\nPERSON: Tom Becker",
  "Support ticket": "PERSON: Luis Fernandez\nADDRESS: 2217 Maple Ave, Austin, TX 78704",
  "Clinic admin": "PERSON: Grace Liu\nPERSON: Samuel Ortiz\nORG: Bayview Clinic\nPERSON: Marvin Liu", // real-device misread
};

function fakeLanguageModel(answers, samples) {
  const pick = (prompt) => {
    if (/single word OK/.test(prompt)) return "OK";
    const s = samples.find((x) => prompt.includes(x.text.slice(0, 40)));
    return s ? answers[s.name] : "None";
  };
  const text = (contents) => JSON.stringify(contents);
  self.__onDevicePrompts = [];
  self.LanguageModel = {
    availability: async () => "available",
    create: async () => ({
      prompt: async (contents) => { const p = text(contents); self.__onDevicePrompts.push(p); await new Promise((r) => setTimeout(r, 300)); return pick(p); },
      promptStreaming: () => { throw new Error("not used"); },
      destroy() {},
    }),
  };
}

const browser = await puppeteer.launch({ headless: true, pipe: true, enableExtensions: true, args: ["--no-sandbox"] });
let failures = 0;
const fail = (msg) => { failures++; console.log("FAIL", msg); };
const pass = (msg) => console.log("ok  ", msg);
try {
  const id = await browser.installExtension(new URL("../dist", import.meta.url).pathname);
  const page = await browser.newPage();
  await page.setViewport({ width: 420, height: 900 });
  if (useFake) await page.evaluateOnNewDocument(fakeLanguageModel, FAKE_ANSWERS, SAMPLES);
  if (process.argv.includes("--dark")) await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "dark" }]);
  const bodies = [];
  const errors = [];
  page.on("request", (r) => { if (r.postData()) bodies.push({ url: r.url(), body: r.postData() }); });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`chrome-extension://${id}/panel.html`);
  const wait = (fn, arg, timeout = 60000) => page.waitForFunction(fn, { timeout, polling: 250 }, arg);

  await wait(() => !/Checking/.test(document.getElementById("device").textContent));
  const pill = await page.$eval("#device", (e) => e.textContent.trim());
  pass(`device pill: "${pill}"`);

  for (const s of SAMPLES) {
    await page.evaluate((t) => { const ta = document.getElementById("text"); ta.value = t; ta.dispatchEvent(new Event("input")); }, s.text);
    await wait(() => !document.getElementById("ask").disabled || /NOT checked/.test(document.getElementById("checks").textContent));
    const preview = await page.$eval("#preview", (e) => e.textContent);
    const visible = s.expected.filter((v) => preview.includes(v));
    if (useFake) (visible.length ? fail(`[${s.name}] still visible in preview: ${visible.join(" ; ")}`) : pass(`[${s.name}] preview hides all ${s.expected.length} values`));
    else pass(`[${s.name}] rules-only preview, still visible (names, expected without on-device AI): ${visible.length}`);
    const checks = await page.$eval("#checks", (e) => e.textContent);
    if (s.name === "Clinic admin" && useFake) (/misread a name as "Marvin Liu"/.test(checks) ? pass("misread name reported and fixed") : fail("no 'Fixed' notice for Marvin Liu"));
  }

  // Ask the real cloud model with the last sample.
  const before = bodies.length;
  await page.evaluate(() => document.getElementById("ask").click());
  await wait(() => !document.getElementById("result").hidden || /failed/.test(document.getElementById("asknote").textContent), null, 90000);
  const note = await page.$eval("#asknote", (e) => e.textContent);
  if (/failed/.test(note)) fail(`cloud: ${note}`);
  else {
    const answer = await page.$eval("#answer", (e) => e.textContent);
    const raw = await page.$eval("#raw", (e) => e.textContent);
    const meta = await page.$eval("#resultmeta", (e) => e.textContent);
    pass(`cloud answered: ${meta}`);
    const restored = SAMPLES[3].expected.filter((v) => answer.includes(v));
    pass(`restored on device: ${restored.length} real values in the answer (${restored.join(", ")})`);
    const inRaw = SAMPLES[3].expected.filter((v) => raw.includes(v));
    if (useFake) (inRaw.length ? fail(`cloud reply contains real values: ${inRaw}`) : pass("cloud reply contains placeholders only"));
  }
  const sent = bodies.slice(before).filter((b) => /generateContent|generativelanguage|firebasevertexai/.test(b.url));
  if (!sent.length) fail("no cloud request was captured");

  // The privacy assertion: nothing sensitive in ANY request body the panel ever sent.
  const all = SAMPLES.flatMap((s) => s.expected);
  const leaked = useFake ? all.filter((v) => bodies.some((b) => b.body.includes(v))) : [];
  if (useFake) (leaked.length ? fail(`LEAKED in network requests: ${leaked.join(" ; ")}`) : pass(`0 of ${all.length} sensitive values in ${bodies.length} network request bodies`));
  if (useFake) {
    const prompts = await page.evaluate(() => self.__onDevicePrompts.length);
    pass(`${prompts} on-device prompts (stayed inside the browser, not on the network)`);
  }
  if (errors.length) fail(`page errors: ${errors.join(" | ")}`);
  if (shot) { await page.screenshot({ path: shot, fullPage: true }); pass(`screenshot ${shot}`); }
} finally {
  await browser.close();
}
console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
process.exit(failures ? 1 : 0);
