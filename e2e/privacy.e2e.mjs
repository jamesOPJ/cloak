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
  // real-device output format (11-14): "TYPE: ORG, name" and items joined with "|"
  "Purchasing email": "TYPE: PERSON, Zhihao\nTYPE: ORG, Chengguang Semiconductor\nTYPE: ORG, HR Division\nTYPE: ADDRESS, Ext. 2216 | zhihao.lin@hengyuan.example\nTYPE: PERSON, Mei Chen\nTYPE: ORG, Hengyuan Electronics",
  // what Nano found in the user's own test letter: full names only, no "Dear Yi-Wen"
  "HR letter": "ORG: Hengyuan Technology Co., Ltd\nPERSON: Yi-Wen Chen\nADDRESS: 4F, No. 6, Lane 188, Sec. 1, Wenhua Rd., Banqiao Dist., New Taipei City\n" +
    "ORG: Shuguang Commercial Bank, Banqiao Branch\nPERSON: Chen, Yi-Wen\nORG: Taipei Heng-An Hospital\nORG: Chengguang Semiconductor\nPERSON: Chih-Hao Lin\nORG: Project Blue Whale",
  // rule-pack samples: everything private in them is a fixed format, so the names model finds nothing
  "Developer paste": "None", "Payment details": "None", "ID numbers": "None",
  // sensitive-topic prompt answers (real-model quirks: an invented phrase, a phrase that is partly a name)
  __clues: ["CLUE: the only pediatric cardiologist at [ORG_1]", "CLUE: her car accident on Route 9 last Friday"],
  __topics: {
    "HR letter": "HEALTH: lumbar disc herniation\nHEALTH: back pain\nDEAL: negotiating to acquire Chengguang Semiconductor",
    "Legal email": "LEGAL: Hollister & Vance settlement",
    "Clinic admin": "HEALTH: an MRI",
  },
};

function fakeLanguageModel(answers, samples, startState) {
  const pick = (prompt) => {
    if (/single word OK/.test(prompt)) return "OK";
    if (/zz unchecked fern/.test(prompt) && !/private topics/.test(prompt)) return ""; // a failed check (blank answer)
    // the chat-layout block: a first message with its own instruction, and a reply that names someone new
    if (/Jonas Becker/.test(prompt) && !/private topics|could still work out who/.test(prompt)) return "PERSON: Marta\nPERSON: Jonas Becker\nPERSON: Leona Park";
    if (/Ines Varga/.test(prompt) && !/private topics|could still work out who/.test(prompt)) return "PERSON: Ines Varga";
    if (/could still work out who/.test(prompt)) // indirect clues: runs on the HIDDEN version
      return answers.__clues.filter((c) => prompt.includes(c.replace(/^CLUE:\s*/, "").replace(/\s*\[[A-Z]+_\d+\]$/, "").replace(/ at$/, ""))).join("\n") || "NONE";
    if (prompt.includes("Selma Ortiz") && !/private topics/.test(prompt)) return "PERSON: Selma Ortiz\nORG: Bayview Children's Clinic";
    if (prompt.includes("Rachel Moore") && !samples.some((x) => prompt.includes(JSON.stringify(x.text.slice(0, 40)).slice(1, -1)))) return "PERSON: Rachel Moore";
    // prompts arrive JSON-encoded (newlines escaped), so compare against the encoded form of each sample
    const s = samples.find((x) => prompt.includes(JSON.stringify(x.text.slice(0, 40)).slice(1, -1)));
    if (/private topics/.test(prompt)) return (s && answers.__topics[s.name]) || "NONE";
    return s ? answers[s.name] : "None";
  };
  const text = (contents) => JSON.stringify(contents);
  self.__onDevicePrompts = [];
  self.__createCalls = 0;
  let state = startState;
  self.LanguageModel = {
    availability: async () => state,
    create: async (opts = {}) => {
      self.__createCalls++;
      if (state === "downloadable" || state === "downloading") {
        state = "downloading";
        const m = new EventTarget();
        opts.monitor?.(m);
        for (const loaded of [0.1, 0.4, 0.75, 1]) {
          await new Promise((r) => setTimeout(r, 400));
          const ev = new Event("downloadprogress"); ev.loaded = loaded; m.dispatchEvent(ev);
        }
        state = "available";
      }
      return {
      prompt: async (contents) => { const p = text(contents); self.__onDevicePrompts.push(p); await new Promise((r) => setTimeout(r, 300)); return pick(p); },
      promptStreaming: () => { throw new Error("not used"); },
      destroy() {},
      };
    },
  };
}

const browser = await puppeteer.launch({ headless: true, pipe: true, enableExtensions: true, args: ["--no-sandbox"] });
let failures = 0;
const fail = (msg) => { failures++; console.log("FAIL", msg); };
const pass = (msg) => console.log("ok  ", msg);
try {
  const id = await browser.installExtension(new URL("../dist", import.meta.url).pathname);
  const narrow = process.argv.includes("--narrow");
  await browser.waitForTarget((t) => t.url().endsWith(`${id}/panel.html`), { timeout: 5000 })
    .then(() => pass("installing opens Cloak in a tab"), async () => fail(`no Cloak tab after install: ${(await browser.pages()).map((p) => p.url()).join(", ")}`));
  const page = await browser.newPage();
  await page.setViewport({ width: narrow ? 420 : 1280, height: 900 });
  const startDownload = process.argv.includes("--download");
  if (useFake) await page.evaluateOnNewDocument(fakeLanguageModel, FAKE_ANSWERS, SAMPLES, startDownload ? "downloadable" : "available");
  if (process.argv.includes("--dark")) await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "dark" }]);
  const bodies = [];
  const errors = [];
  page.on("request", (r) => { if (r.postData()) bodies.push({ url: r.url(), body: r.postData() }); });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`chrome-extension://${id}/panel.html`);
  const wait = (fn, arg, timeout = 60000) => page.waitForFunction(fn, { timeout, polling: 250 }, arg);
  const PV = () => page.evaluate(() => [...document.querySelectorAll("#rows .pv")].map((e) => e.textContent).join(""));
  // step 4 diff table: left / right column text (sentence rows joined)
  // step 4 is a conversation: the newest answer bubble, and a click on one of its buttons
  const ANS = () => page.evaluate(() => [...document.querySelectorAll("#thread .bubble.ai:not(.typing)")].pop()?.querySelector(".content").textContent || "");
  const lastAiClick = (label) => page.evaluate((l) => [...[...document.querySelectorAll("#thread .bubble.ai:not(.typing)")].pop().querySelectorAll(".btools button")].find((b) => b.textContent === l).click(), label);
  // Check what is ON SCREEN, not just the hidden flag (a CSS display rule once kept "hidden" menus visible).
  const visible = (id) => page.evaluate((i) => document.getElementById(i).checkVisibility(), id);
  const hiddenButShown = () => page.evaluate(() => [...document.querySelectorAll("[hidden]")].filter((e) => e.checkVisibility()).map((e) => e.id || e.className));
  // Every visible button / chip must be readable: text vs. its real (composited) background >= 3:1.
  // Two "white on white" buttons slipped through before (label chips, then "Keep hidden").
  const checkContrast = async (where) => {
    const bad = await page.evaluate(() => {
      const cv = document.createElement("canvas"); cv.width = cv.height = 1;
      const cx = cv.getContext("2d", { willReadFrequently: true });
      const rgba = (c) => { cx.clearRect(0, 0, 1, 1); cx.fillStyle = "#000"; cx.fillStyle = c; cx.fillRect(0, 0, 1, 1); const d = cx.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
      const over = (t, b) => [0, 1, 2].map((i) => t[i] * t[3] + b[i] * (1 - t[3])).concat(1);
      const bgOf = (el) => {
        const layers = [];
        for (let e = el; e; e = e.parentElement) {
          const c = rgba(getComputedStyle(e).backgroundColor);
          if (c[3] > 0) { layers.push(c); if (c[3] >= 1) break; }
        }
        let base = [255, 255, 255, 1];
        for (let i = layers.length - 1; i >= 0; i--) base = over(layers[i], base);
        return base;
      };
      const lum = ([r, g, b]) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
      const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
      const out = [];
      for (const el of document.querySelectorAll("button, .ph, summary, select, .pill span, .drow .dt, #rows .pv")) {
        if (!el.checkVisibility() || !el.textContent.trim()) continue;
        const bg = bgOf(el), r = ratio(over(rgba(getComputedStyle(el).color), bg), bg);
        if (r < (el.disabled ? 1.5 : 3)) out.push(`${el.id || el.className || el.tagName} "${el.textContent.trim().slice(0, 18)}" ${r.toFixed(2)}:1`);
      }
      return out;
    });
    bad.length ? fail(`${where}: hard to read: ${bad.slice(0, 6).join(" | ")}`) : pass(`${where}: every visible button and chip is readable (>= 3:1)`);
  };
  const checkHiddenInvariant = async (where) => {
    const bad = await hiddenButShown();
    bad.length ? fail(`${where}: marked hidden but still on screen: ${bad.join(", ")}`) : pass(`${where}: everything marked hidden is off screen`);
  };

  await wait(() => !/Checking/.test(document.getElementById("device").textContent) &&
    (document.getElementById("gate").hidden || !/Checking/.test(document.getElementById("gtitle").textContent)));
  const pill = await page.$eval("#device", (e) => e.textContent.trim());
  pass(`device pill: "${pill}"`);
  await checkHiddenInvariant("after load");
  await checkContrast("after load");
  const appState = () => page.evaluate(() => ({ appHidden: document.getElementById("app").hidden, inert: document.getElementById("app").inert,
    gateHidden: document.getElementById("gate").hidden, title: document.getElementById("gtitle").textContent,
    btn: document.getElementById("gbtn").hidden ? null : document.getElementById("gbtn").textContent }));

  if (!useFake) {
    // No on-device AI on this machine: the app must stay locked and nothing may reach the cloud.
    const g = await appState();
    (g.appHidden && g.inert && !g.gateHidden && /can't run/.test(g.title)) ? pass(`locked: "${g.title}"`) : fail(`app not locked: ${JSON.stringify(g)}`);
    await new Promise((r) => setTimeout(r, 1500));
    const cloud = bodies.filter((b) => /generateContent/.test(b.url));
    cloud.length ? fail(`${cloud.length} cloud requests while locked`) : pass("no cloud request while locked");
    if (shot) { await page.screenshot({ path: shot, fullPage: true }); pass(`screenshot ${shot}`); }
    await browser.close();
    console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
    process.exit(failures ? 1 : 0);
  }
  if (startDownload) {
    const g = await appState();
    (g.appHidden && g.inert && g.btn === "Download Gemini Nano") ? pass("consent screen shown, app locked") : fail(`no consent screen: ${JSON.stringify(g)}`);
    await new Promise((r) => setTimeout(r, 1500));
    const calls = await page.evaluate(() => self.__createCalls);
    calls === 0 ? pass("nothing downloaded before consent") : fail(`${calls} create() calls before consent`);
    if (shot) await page.screenshot({ path: shot.replace(/\.png$/, "-consent.png"), fullPage: true });
    await page.evaluate(() => document.getElementById("gbtn").click());
    await wait(() => /\d+% downloaded/.test(document.getElementById("gpct").textContent), null, 10000);
    pass(`download progress shown: "${await page.$eval("#gpct", (e) => e.textContent)}"`);
    if (shot) await page.screenshot({ path: shot.replace(/\.png$/, "-downloading.png"), fullPage: true });
    await wait(() => !document.getElementById("app").hidden, null, 20000);
    pass("app unlocked after the download finished");
  } else {
    const g = await appState();
    (!g.appHidden && !g.inert && g.gateHidden) ? pass("model already on device: app open") : fail(`app locked although model is available: ${JSON.stringify(g)}`);
  }

  // Chat layout: the sentence-by-sentence table sits behind "Compare sentence by sentence"; open it where a test uses it.
  const openCompare = () => page.evaluate(() => { if (document.getElementById("cmpwrap").hidden) document.getElementById("cmptoggle").click(); });
  // No built-in instructions: the box starts empty, there are no preset buttons; the first message carries its own instruction.
  const setTask = (t) => page.evaluate((v) => { const i = document.getElementById("task"); i.value = v; i.dispatchEvent(new Event("input")); }, t);
  {
    await page.evaluate((t) => { const ta = document.getElementById("text"); ta.value = t; ta.dispatchEvent(new Event("input")); }, SAMPLES[0].text);
    await wait(() => !/Waiting|checking/.test(document.getElementById("ask").textContent + document.getElementById("checks").textContent), null, 30000);
    const st0 = await page.evaluate(() => ({ task: document.getElementById("task").value, presets: document.querySelectorAll("#presets, [data-task]").length,
      disabled: document.getElementById("ask").disabled, label: document.getElementById("ask").textContent }));
    (st0.task === "" && st0.presets === 0 && !st0.disabled && /^Send/.test(st0.label))
      ? pass(`no preset instructions; the first message can be sent as written, with its own instruction ("${st0.label}")`) : fail(`presets/instruction: ${JSON.stringify(st0)}`);
    await setTask("Rewrite this to be more polite. Keep every detail.");
  }

  // Diff-style rows: a long, multi-paragraph text stays aligned sentence by sentence.
  {
    const LONG = SAMPLES.map((x) => x.text).join("\n\n").repeat(2);
    await page.evaluate((t) => { const ta = document.getElementById("text"); ta.value = t; ta.dispatchEvent(new Event("input")); }, LONG);
    await wait(() => !/Waiting|checking/.test(document.getElementById("ask").textContent + document.getElementById("checks").textContent), null, 30000);
    const R = await page.evaluate(() => [...document.querySelectorAll("#rows .crow")].map((row) => {
      const o = row.querySelector(".orig"), v = row.querySelector(".pv");
      const ob = o.getBoundingClientRect(), vb = v.getBoundingClientRect();
      // wide: both cells start level; narrow: the cloud version sits right under its original, inside the same row
      return { top: innerWidth > 880 ? Math.abs(ob.top - vb.top) : (vb.top >= ob.bottom - 1 && vb.top - ob.bottom < 4 ? 0 : 99),
        was: o.querySelectorAll(".was").length, ph: v.querySelectorAll(".ph").length, text: o.textContent };
    }));
    const misaligned = R.filter((r) => r.top > 1).length, mismatch = R.filter((r) => r.was !== r.ph);
    (R.length >= 20 && !misaligned && !mismatch.length)
      ? pass(`${R.length} rows: every row lines up (${narrow ? "original above cloud" : "level on both sides"}), and hidden words on the left match placeholders on the right`)
      : fail(`rows: ${R.length}, misaligned ${misaligned}, mismatched ${JSON.stringify(mismatch.slice(0, 2))}`);
    if (shot) await page.screenshot({ path: shot.replace(/\.png$/, "-rows.png"), clip: { x: 0, y: 0, width: narrow ? 420 : 1280, height: 1100 } });
    if (useFake) {
      const kinds = () => page.evaluate(() => self.__onDevicePrompts.map((p) => (/private topics/.test(p) ? "topics" : "names")));
      const k0 = await kinds();
      await page.evaluate((t) => { const ta = document.getElementById("text"); ta.value = t; ta.dispatchEvent(new Event("input")); }, LONG + " Thanks again.");
      await wait(() => !/Waiting|checking/.test(document.getElementById("ask").textContent + document.getElementById("checks").textContent), null, 30000);
      const added = (await kinds()).slice(k0.length);
      added.join() === "names,topics" ? pass("editing the end of a long text re-checks only that part (1 names call + 1 topics call)")
        : fail(`re-checked after a one-word edit: ${added.join(", ") || "nothing"}`);
    }
  }
  for (const s of SAMPLES) {
    await page.evaluate((t) => { const ta = document.getElementById("text"); ta.value = t; ta.dispatchEvent(new Event("input")); }, s.text);
    await wait(() => !document.getElementById("ask").disabled || /NOT checked/.test(document.getElementById("checks").textContent));
    const preview = await PV();
    const visible = s.expected.filter((v) => preview.includes(v));
    visible.length ? fail(`[${s.name}] still visible in preview: ${visible.join(" ; ")}`) : pass(`[${s.name}] preview hides all ${s.expected.length} values`);
    const checks = await page.$eval("#checks", (e) => e.textContent);
    if (s.name === "Clinic admin") (/Fixed: 1 misread name/.test(checks) ? pass("misread name fixed, reported as a count") : fail(`no compact 'Fixed' line: ${checks}`));
    if (s.name === "Purchasing email") (!/Fixed/.test(checks) ? pass("'TYPE: ORG, …' output parsed: no bogus 'Fixed' lines") : fail(`bogus fixes: ${checks}`));
    if (/Marvin|Kevin|Zhihao|Chengguang/.test(checks)) fail("checks list hidden words");
  }

  // Sensitive topics: offered for hiding (purple), never hidden on their own; "Hide them" / "Keep" decide.
  {
    const setAndWait = async (t) => {
      await page.evaluate((v) => { const ta = document.getElementById("text"); ta.value = v; ta.dispatchEvent(new Event("input")); }, t);
      await wait(() => /Sensitive/.test(document.getElementById("checks").textContent) && !/checking/.test(document.getElementById("checks").textContent));
    };
    const HR = SAMPLES.find((x) => x.name === "HR letter");
    await setAndWait(HR.text);
    let checks = await page.$eval("#checks", (e) => e.textContent);
    const marks = await page.$$eval("#rows .pv .topic", (es) => es.map((e) => e.textContent));
    /Sensitive: 5 health details, 1 unannounced business detail visible/.test(checks)
      ? pass(`topics flagged, not hidden: "${checks.match(/Sensitive:[^H]*/)[0].trim()}"`) : fail(`topic line wrong: ${checks}`);
    marks.includes("lumbar disc herniation") && marks.includes("M51.26") && !marks.includes("back pain")
      ? pass(`purple marks on visible topic phrases: ${marks.join(" | ")} (invented "back pain" dropped)`) : fail(`topic marks: ${marks.join(" | ")}`);
    (await PV()).includes("lumbar disc herniation") ? pass("a sensitive topic stays visible until you choose") : fail("topic hidden without asking");
    await page.evaluate(() => document.getElementById("hidetopics").click());
    const pv = await PV();
    checks = await page.$eval("#checks", (e) => e.textContent);
    const still = ["lumbar disc herniation", "M51.26", "negotiating to acquire", "sick leave", "Sick Leave", "medical certificate"].filter((v) => pv.includes(v));
    !still.length && /\[HEALTH_1\]/.test(pv) && /\[DEAL_1\]/.test(pv) && /Sensitive topics: 6 hidden/.test(checks)
      ? pass("'Hide them' hides every flagged phrase as [HEALTH_n] / [DEAL_n]") : fail(`after Hide them: still ${still.join(", ")} / ${checks}`);
    const LEGAL = SAMPLES.find((x) => x.name === "Legal email");
    await setAndWait(LEGAL.text);
    const askText = await page.$eval("#ask", (e) => e.textContent);
    /\(1 sensitive detail visible\)/.test(askText) ? pass(`Ask button says so: "${askText}"`) : fail(`ask label: ${askText}`);
    await page.evaluate(() => document.getElementById("keeptopics").click());
    checks = await page.$eval("#checks", (e) => e.textContent);
    /Sensitive: 1 kept visible/.test(checks) && (await PV()).includes("settlement") && !/sensitive/.test(await page.$eval("#ask", (e) => e.textContent))
      ? pass("'Keep' leaves the phrase visible and stops the warning") : fail(`after Keep: ${checks}`);
  }

  // Edit the original right in the comparison: click a sentence, change it, Enter saves, Esc cancels.
  {
    const CLINIC = SAMPLES.find((x) => x.name === "Clinic admin");
    await page.evaluate((t) => { const ta = document.getElementById("text"); ta.value = t; ta.dispatchEvent(new Event("input")); }, CLINIC.text);
    await wait(() => !/checking|Waiting/.test(document.getElementById("checks").textContent + document.getElementById("ask").textContent));
    await openCompare(); await new Promise((r) => setTimeout(r, 300));
    const rowOf = (needle) => page.evaluate((n) => [...document.querySelectorAll("#rows .crow .orig")].findIndex((c) => c.textContent.includes(n)), needle);
    const clickRow = (i) => page.evaluate((k) => document.querySelectorAll("#rows .crow .orig")[k].click(), i);
    let i = await rowOf("to confirm the time");
    await clickRow(i);
    const box = await page.evaluate(() => { const b = document.querySelector("#rows .rowedit"); return b ? { val: b.value, focused: document.activeElement === b } : null; });
    box && box.focused && /Kevin Liu to confirm the time/.test(box.val) ? pass("clicking a sentence in your text opens it for editing, in place") : fail(`no in-place editor: ${JSON.stringify(box)}`);
    await page.evaluate(() => { const b = document.querySelector("#rows .rowedit"); b.value = b.value.replace("the time", "the appointment"); b.dispatchEvent(new Event("input")); });
    await page.keyboard.press("Enter");
    await wait(() => !document.querySelector("#rows .rowedit") && !/checking|Waiting/.test(document.getElementById("checks").textContent + document.getElementById("ask").textContent));
    const after = await page.evaluate(() => ({ text: document.getElementById("text").value, pv: [...document.querySelectorAll("#rows .pv")].map((e) => e.textContent).join("") }));
    (after.text.endsWith("Please call her husband Kevin Liu to confirm the appointment.") && after.pv.includes("to confirm the appointment") && !after.pv.includes("Kevin Liu"))
      ? pass("Enter saves the edit: the text, the cloud version and the checks all update (names stay hidden)") : fail(`after edit: ${JSON.stringify(after)}`);
    i = await rowOf("to confirm the appointment");
    await clickRow(i);
    await page.evaluate(() => { const b = document.querySelector("#rows .rowedit"); b.value = "Something else entirely."; b.dispatchEvent(new Event("input")); });
    await page.keyboard.press("Escape");
    const esc = await page.evaluate(() => ({ editing: !!document.querySelector("#rows .rowedit"), text: document.getElementById("text").value }));
    !esc.editing && esc.text.endsWith("to confirm the appointment.") ? pass("Esc cancels an edit") : fail(`esc: ${JSON.stringify(esc)}`);
    // chat layout: the text box is the chat box and stays open (no fold bar), and the table closes on request
    await page.evaluate(() => { document.getElementById("text").focus(); document.getElementById("text").blur(); });
    const fold = await page.evaluate(() => ({ box: document.getElementById("text").checkVisibility(), bar: document.getElementById("textbar").checkVisibility(),
      preview: document.getElementById("firstbox").checkVisibility() }));
    await page.evaluate(() => document.getElementById("cmpclose").click());
    const closed = await page.evaluate(() => !document.getElementById("cmpwrap").checkVisibility());
    (fold.box && !fold.bar && fold.preview && closed)
      ? pass("the text box stays open with “What the cloud will see” under it; the comparison closes on request") : fail(`chat box: ${JSON.stringify({ fold, closed })}`);
    if (shot) await page.screenshot({ path: shot.replace(/\.png$/, "-edit.png"), clip: { x: 0, y: 0, width: narrow ? 420 : 1280, height: 900 } });
  }

  // Side panel: everything hidden in one place, what is left to check on top, click to jump to it.
  {
    const HR = SAMPLES.find((x) => x.name === "HR letter");
    await page.evaluate((t) => { const ta = document.getElementById("text"); ta.value = t; ta.dispatchEvent(new Event("input")); }, HR.text);
    await wait(() => !/checking|Waiting/.test(document.getElementById("checks").textContent + document.getElementById("ask").textContent));
    await openCompare(); // the following blocks work in the sentence-by-sentence table (it stays open until a conversation starts)
    const side = () => page.evaluate(() => ({ shown: document.getElementById("side").checkVisibility(), sum: document.getElementById("sidesum").textContent,
      check: [...document.querySelectorAll("#sidecheck .ckrow .ckt")].map((e) => e.textContent),
      groups: [...document.querySelectorAll("#sidegroups details > summary")].map((e) => e.textContent),
      rows: [...document.querySelectorAll("#sidegroups .srow")].map((r) => r.querySelector(".ph").textContent + "=" + r.querySelector(".sval").textContent) }));
    const s1 = await side();
    const phInPreview = await page.evaluate(() => new Set([...document.querySelectorAll("#rows .pv .ph")].map((b) => b.textContent)).size);
    (s1.shown && s1.groups.some((g) => /^People \(\d+\)$/.test(g)) && s1.rows.some((r) => r === "[PERSON_1]=Yi-Wen Chen") && s1.rows.length === phInPreview && s1.check.includes("lumbar disc herniation"))
      ? pass(`side panel lists all ${s1.rows.length} hidden values by kind (${s1.groups.join(", ")}) and ${s1.check.length} to check`) : fail(`side panel: ${JSON.stringify(s1).slice(0, 400)} / preview ${phInPreview}`);
    // (before any smooth scrolling: a background tab resumes it on the first real mouse event)
    // drag the panel by its "⠿ Move" button: it floats where it is dropped and the table takes the full width.
    // Pressing on a row and moving does NOT move it (only the button drags; text stays selectable).
    await page.bringToFront(); // real mouse input is hit-tested against what is painted; a background tab is not repainted
    await page.evaluate(() => document.getElementById("sidegrip").scrollIntoView({ block: "center" }));
    // the pinned panel is re-placed on the next frame after a scroll: measure only after that
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const rowPt = await page.evaluate(() => { const r = document.querySelector("#sidegroups .srow .sval").getBoundingClientRect(); return { x: r.left + 8, y: r.top + r.height / 2 }; });
    await page.mouse.move(rowPt.x, rowPt.y); await page.mouse.down(); await page.mouse.move(rowPt.x - 200, rowPt.y + 40, { steps: 5 }); await page.mouse.up();
    const stayed = await page.evaluate(() => !document.getElementById("side").classList.contains("floating"));
    await page.evaluate(() => getSelection().removeAllRanges());
    // that press on a row is a click: it jumps (smooth scroll). On a narrow window the panel is in the page flow and
    // moves with it, so wait for the scroll to end and bring the Move button back before measuring it.
    await new Promise((r) => setTimeout(r, 1200));
    await page.evaluate(() => document.getElementById("sidegrip").scrollIntoView({ block: "center", behavior: "instant" }));
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const h = await page.evaluate(() => { const g = document.getElementById("sidegrip").getBoundingClientRect(), p = document.getElementById("side").getBoundingClientRect();
      return { x: g.left + g.width / 2, y: g.top + g.height / 2, offX: g.left + g.width / 2 - p.left, at: document.elementFromPoint(g.left + g.width / 2, g.top + g.height / 2)?.id }; });
    await page.mouse.move(h.x, h.y);
    await page.mouse.down();
    const dx = narrow ? -40 : -300; // a narrow window has little room
    await page.mouse.move(h.x + dx, h.y + 60, { steps: 8 });
    await page.mouse.up();
    const fl = await page.evaluate(() => { const s = document.getElementById("side"), r = s.getBoundingClientRect();
      return { floating: s.classList.contains("floating"), free: !document.body.classList.contains("sidedock"), x: Math.round(r.left), y: Math.round(r.top),
        pos: getComputedStyle(s).position, sel: getSelection().toString() }; });
    const wantX = Math.max(0, Math.min(h.x + dx - h.offX, (narrow ? 420 : 1280) - 80));
    (stayed && fl.floating && fl.free && fl.pos === "fixed" && Math.abs(fl.x - wantX) < 30 && !fl.sel)
      ? pass(`only the "⠿ Move" button drags the panel (dropped at ${fl.x}, ${fl.y}); dragging on a row does not move it`) : fail(`drag: ${JSON.stringify({ stayed, fl, h, wantX })}`);
    await page.evaluate(() => { document.getElementById("sidegrip").focus(); });
    await page.keyboard.press("ArrowDown");
    const ky = await page.evaluate(() => Math.round(document.getElementById("side").getBoundingClientRect().top));
    Math.abs(ky - fl.y - 20) <= 2 ? pass("arrow keys on the Move button move the panel too") : fail(`keyboard move: ${fl.y} -> ${ky}`);
    // a plain click on a row still jumps to it
    const row = await page.evaluate(() => { const v = document.querySelector("#sidegroups .srow .sval"); v.scrollIntoView({ block: "nearest" });
      const r = v.getBoundingClientRect(); return { x: r.left + 8, y: r.top + r.height / 2 }; });
    await page.mouse.click(row.x, row.y);
    const jumped = await page.evaluate(() => document.querySelectorAll("#rows .ph.hl").length);
    const fits = await page.evaluate(() => document.getElementById("side").getBoundingClientRect().bottom <= innerHeight);
    jumped > 0 && fits ? pass("a click without moving still jumps to the row, and the floating panel never runs past the bottom of the window")
      : fail(`row click / fit: jumped=${jumped} fits=${fits} at ${JSON.stringify(row)}`);
    await page.evaluate(() => document.getElementById("sidemin").click());
    const folded = await page.evaluate(() => !document.getElementById("sidebody").checkVisibility());
    await page.evaluate(() => document.getElementById("sidemin").click());
    const other = await browser.newPage();
    if (useFake) await other.evaluateOnNewDocument(fakeLanguageModel, FAKE_ANSWERS, SAMPLES, "available");
    await other.goto(`chrome-extension://${id}/panel.html`);
    const remembered = await other.evaluate(() => document.getElementById("side").classList.contains("floating"));
    await other.close();
    await page.evaluate(() => document.getElementById("sidedock").click());
    const docked = await page.evaluate(() => { const s = document.getElementById("side"); return !s.classList.contains("floating") && (innerWidth <= 900 ? getComputedStyle(s).position === "static" : s.classList.contains("pinned")); });
    (folded && remembered && docked) ? pass("the panel folds, its place is remembered in a new tab, and ⇥ puts it back on the right") : fail(`fold/remember/dock: ${JSON.stringify({ folded, remembered, docked })}`);
    // click a hidden value: the table jumps to it and outlines it
    await page.evaluate(() => [...document.querySelectorAll("#sidegroups .srow")].find((r) => /Chih-Hao Lin/.test(r.textContent)).click());
    const j = await page.evaluate(() => ({ flash: [...document.querySelectorAll("#rows .crow.flash")].map((r) => r.textContent.slice(0, 40)), hl: [...document.querySelectorAll("#rows .ph.hl")].map((b) => b.textContent) }));
    (j.flash.length === 1 && j.hl.length >= 1 && j.hl.every((t) => t === j.hl[0])) ? pass(`clicking a hidden value jumps to its row and outlines it (${j.hl[0]})`) : fail(`jump: ${JSON.stringify(j)}`);
    // To check: a decision stays listed there (marked, with Undo) and does not move into a kind below
    const ckRow = (t) => `[...document.querySelectorAll("#sidecheck .ckrow")].find((r) => r.querySelector(".ckt").textContent === ${JSON.stringify(t)})`;
    const ckState = () => page.evaluate(() => ({ head: document.querySelector("#sidecheck summary")?.textContent || "",
      rows: [...document.querySelectorAll("#sidecheck .ckrow")].map((r) => `${r.querySelector(".ckt").textContent}|${r.classList.contains("hidden") ? "hidden" : r.classList.contains("kept") ? "kept" : "open"}`),
      groups: [...document.querySelectorAll("#sidegroups details > summary")].map((e) => e.textContent), sum: document.getElementById("sidesum").textContent }));
    const order0 = (await ckState()).rows.map((r) => r.split("|")[0]);
    await page.evaluate((js) => eval(js).querySelector("button").click(), ckRow("lumbar disc herniation"));
    const s2 = await ckState();
    const order1 = s2.rows.map((r) => r.split("|")[0]);
    JSON.stringify(order0) === JSON.stringify(order1) ? pass(`a decided item stays in its place in To check (${order1.length} items, same order)`)
      : fail(`To check order changed: ${JSON.stringify({ order0, order1 })}`);
    (s2.rows.includes("lumbar disc herniation|hidden") && !s2.groups.some((g) => /^Health/.test(g)) && !(await PV()).includes("lumbar disc herniation"))
      ? pass(`'Hide' in To check hides it and it stays listed there as hidden ("${s2.head}"), not moved into a kind`) : fail(`hide one: ${JSON.stringify(s2).slice(0, 400)}`);
    await page.evaluate((js) => eval(js).querySelector(".undo").click(), ckRow("lumbar disc herniation"));
    const s2b = await ckState();
    (s2b.rows.includes("lumbar disc herniation|open") && (await PV()).includes("lumbar disc herniation")) ? pass("Undo puts it back to be checked (visible again)") : fail(`undo: ${JSON.stringify(s2b).slice(0, 300)}`);
    // To check folds like the kinds below
    await page.evaluate(() => document.querySelector("#sidecheck summary").click());
    const foldedCk = await page.evaluate(() => !document.querySelector("#sidecheck .ckrow").checkVisibility());
    await page.evaluate(() => document.querySelector("#sidecheck summary").click());
    foldedCk ? pass("To check folds and opens like the other sections") : fail("To check did not fold");
    // Keep all, then undo one and Hide all
    await page.evaluate(() => document.getElementById("keepallcheck").click());
    const s3 = await ckState();
    (s3.rows.length && s3.rows.every((r) => /\|(kept|open)$/.test(r)) && s3.rows.some((r) => r.endsWith("|kept")) && (await PV()).includes("lumbar disc herniation"))
      ? pass(`'Keep all' keeps every open item visible and marks it kept ("${s3.head}")`) : fail(`keep all: ${JSON.stringify(s3).slice(0, 400)}`);
    await page.evaluate((js) => eval(js).querySelector(".undo").click(), ckRow("lumbar disc herniation"));
    await page.evaluate(() => document.getElementById("hideallcheck")?.click());
    const s4 = await ckState();
    (/To check \(0\)/.test(s4.head) && s4.rows.includes("lumbar disc herniation|hidden") && /nothing left to check/.test(s4.sum))
      ? pass(`'Hide all' hides what is still open; nothing left to check: "${s4.sum}"`) : fail(`hide all: ${JSON.stringify(s4).slice(0, 400)}`);
    // select text -> quick "Hide" hides it at once
    await page.evaluate(() => {
      const cell = [...document.querySelectorAll("#rows .pv")].find((c) => /Human Resources Division/.test(c.textContent));
      const node = [...cell.childNodes].find((n) => n.nodeType === 3 && n.textContent.includes("Human Resources Division"));
      const i = node.textContent.indexOf("Human Resources Division");
      const r = document.createRange(); r.setStart(node, i); r.setEnd(node, i + "Human Resources Division".length);
      getSelection().removeAllRanges(); getSelection().addRange(r);
      cell.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    });
    await wait(() => document.getElementById("hidequick").checkVisibility(), null, 5000).catch(() => {});
    await page.evaluate(() => document.getElementById("hidequick").click());
    const q = await PV();
    !q.includes("Human Resources Division") ? pass("selecting text then 'Hide' hides it right away") : fail("quick hide did not hide");
    await checkContrast("with the side panel");
    // search and sort inside the panel
    await page.evaluate(() => { const f = document.getElementById("sidefind"); f.value = "chen"; f.dispatchEvent(new Event("input")); });
    const fs = await page.$$eval("#sidegroups .srow", (r) => r.map((x) => x.textContent.toLowerCase()));
    await page.evaluate(() => { const f = document.getElementById("sidefind"); f.value = ""; f.dispatchEvent(new Event("input"));
      const s = document.getElementById("sidesort"); s.value = "count"; s.dispatchEvent(new Event("change")); });
    const counts = await page.$$eval("#sidegroups .srow .smeta", (m) => m.map((x) => Number(x.textContent.match(/×(\d+)/)[1])));
    (fs.length >= 1 && fs.every((t) => t.includes("chen")) && counts.length > 5 && counts.every((c, k) => k === 0 || counts[k - 1] >= c))
      ? pass(`panel search ("chen" -> ${fs.length}) and "Most used" sort (${counts.slice(0, 4).join(", ")}…)`) : fail(`panel search/sort: ${JSON.stringify({ fs, counts })}`);
    await page.evaluate(() => { const s = document.getElementById("sidesort"); s.value = "kind"; s.dispatchEvent(new Event("change")); });
    // after jumping to the LAST hidden value, the panel's title bar must still be on screen (it used to slide away)
    await page.evaluate(() => document.querySelector("#rows .crow:last-child").scrollIntoView({ block: "end" }));
    await new Promise((r) => setTimeout(r, 300));
    const head = await page.evaluate(() => { const r = document.getElementById("sidehead").getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), vh: innerHeight }; });
    (narrow || (head.top >= 0 && head.bottom <= head.vh)) ? pass(`at the end of a long text the panel's title bar is still on screen (top ${head.top}px)`) : fail(`panel title bar off screen at the end: ${JSON.stringify(head)}`);
    if (shot) await page.screenshot({ path: shot.replace(/\.png$/, "-side.png"), clip: { x: 0, y: 0, width: narrow ? 420 : 1280, height: 900 } });
  }

  // User rules: a project code name that no model would recognise as private.
  const RULE_SECRETS = ["Falcon"];
  await page.evaluate(() => {
    document.getElementById("rulesbtn").click();
    document.getElementById("addrule").click();
    const r = document.querySelector("#rulelist .rule:last-child");
    const rep = r.querySelector(".r-replace"); rep.value = "Project X"; rep.dispatchEvent(new Event("input"));
    const w = r.querySelector(".r-words"); w.value = "Project Falcon, Falcon"; w.dispatchEvent(new Event("input"));
  });
  await page.evaluate((t) => { const ta = document.getElementById("text"); ta.value = t; ta.dispatchEvent(new Event("input")); },
    SAMPLES[3].text + " Re: Project Falcon. The Falcon budget is tight.");
  await wait(() => !document.getElementById("ask").disabled, null, 30000);
  const pv = await PV();
  (!pv.includes("Falcon") && pv.includes("Project X") && /Your rules: /.test(await page.$eval("#checks", (e) => e.textContent)))
    ? pass("user rule: 'Project Falcon' / 'Falcon' shown to the cloud as 'Project X'") : fail(`user rule not applied: ${pv.slice(-120)}`);
  const saved = await browser.newPage();
  if (useFake) await saved.evaluateOnNewDocument(fakeLanguageModel, FAKE_ANSWERS, SAMPLES, "available");
  await saved.goto(`chrome-extension://${id}/panel.html`);
  await saved.waitForFunction(() => /\(1\)/.test(document.getElementById("rulesbtn").textContent), { polling: 250, timeout: 10000 })
    .then(() => pass("rule saved and loaded again in a new panel"), () => fail("rule was not saved"));
  await saved.close();

  // Non-English text cannot be checked on-device: the user must cover it with a rule (or confirm explicitly).
  const FOREIGN_SECRETS = ["王小明"];
  const MIXED = SAMPLES[3].text + " Re: Project Falcon. The Falcon budget is tight. Please cc 王小明.";
  const setText = (t) => page.evaluate((v) => { const ta = document.getElementById("text"); ta.value = v; ta.dispatchEvent(new Event("input")); }, t);
  const askState = () => page.evaluate(() => ({ disabled: document.getElementById("ask").disabled,
    confirm: document.getElementById("confirmwrap").checkVisibility(), checks: document.getElementById("checks").textContent }));
  const settle = () => wait(() => !/Waiting|checking/.test(document.getElementById("ask").textContent + document.getElementById("checks").textContent), null, 30000);
  await setText(MIXED); await settle();
  let st = await askState();
  const red = await page.$$eval("#rows .foreign", (els) => els.map((e) => e.textContent));
  (/Not English/.test(st.checks) && !/王小明/.test(st.checks) && red.includes("王小明") && st.disabled && st.confirm)
    ? pass("mixed text: '王小明' flagged as not checkable, sending locked") : fail(`mixed text not locked: ${JSON.stringify(st).slice(0, 300)}`);
  if (shot) await page.screenshot({ path: shot.replace(/\.png$/, "-foreign.png"), fullPage: true });
  await page.evaluate(() => [...document.querySelectorAll("#checks button")].find((b) => /Open Your rules/.test(b.textContent)).click());
  await page.evaluate(() => {
    const r = document.querySelector("#rulelist .rule:last-child");
    const rep = r.querySelector(".r-replace"); rep.value = "Client W"; rep.dispatchEvent(new Event("input"));
  });
  await settle();
  st = await askState();
  (!/Not English/.test(st.checks) && !st.disabled && !st.confirm)
    ? pass("after adding '王小明' to Your rules: warning gone, sending allowed") : fail(`still locked after rule: ${JSON.stringify(st).slice(0, 300)}`);
  await setText("王小明的電話是 0912-345-678,請他明天回電。"); await settle();
  st = await askState();
  if (st.disabled && st.confirm) {
    await page.evaluate(() => document.getElementById("confirm").click());
    const after = await askState();
    !after.disabled ? pass("all-Chinese text: locked until the user confirms") : fail("confirm did not unlock");
  } else fail(`all-Chinese text not locked: ${JSON.stringify(st).slice(0, 200)}`);
  await setText(MIXED); await settle();

  // Select text in the preview -> menu: hide once / one of your words / a new word.
  const selectInPreview = (word) => page.evaluate((w) => {
    const box = document.getElementById("rows");
    for (const cell of box.querySelectorAll(".pv")) {
      const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
      let n;
      while ((n = walker.nextNode())) {
        const i = n.data.indexOf(w);
        if (i < 0) continue;
        const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + w.length);
        const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
        box.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
        return true;
      }
    }
    return false;
  }, word);
  // Selecting shows a small "Hide…" button and keeps the selection (so Cmd+C still copies); the button opens the menu.
  const menuOpen = async () => {
    const chip = await wait(() => document.getElementById("hidechip").checkVisibility(), null, 5000).then(() => true, () => false);
    if (!chip) return false;
    await page.evaluate(() => document.getElementById("hidechip").click());
    return wait(() => document.getElementById("hidemenu").checkVisibility(), null, 5000).then(() => true, () => false);
  };
  await setText(SAMPLES[0].text); await settle();
  const copyBusy = await page.evaluate(async () => {
    const ta = document.getElementById("text"); ta.value += " "; ta.dispatchEvent(new Event("input"));
    return document.getElementById("copyprev").disabled;
  });
  copyBusy ? pass("Copy is disabled while the name check runs") : fail("Copy enabled before the check finished");
  await settle();
  await selectInPreview("March 3");
  await wait(() => !document.getElementById("hidechip").hidden, null, 5000).catch(() => {});
  const selState = await page.evaluate(() => ({ sel: getSelection().toString(), chip: !document.getElementById("hidechip").hidden,
    menu: !document.getElementById("hidemenu").hidden, focus: document.activeElement?.id || document.activeElement?.tagName }));
  (selState.sel === "March 3" && selState.chip && !selState.menu && selState.focus !== "menunew")
    ? pass("selecting keeps the selection (copyable) and only shows 'Hide…'") : fail(`selection disturbed: ${JSON.stringify(selState)}`);
  if (shot) await page.screenshot({ path: shot.replace(/\.png$/, "-chip.png"), clip: { x: 0, y: 260, width: 420, height: 260 } });
  await page.evaluate(() => document.getElementById("hidechip").click());
  await wait(() => !document.getElementById("hidemenu").hidden, null, 5000).then(() => pass("'Hide…' opens the menu"), () => fail("'Hide…' did not open the menu"));
  await page.evaluate(() => document.getElementById("menuclose").click());
  // Near the bottom of the window: opening the menu must not scroll the page or lose the word.
  {
    await page.evaluate(() => {
      const cell = [...document.querySelectorAll("#rows .pv")].find((c) => c.textContent.includes("March 3"));
      scrollBy(0, cell.getBoundingClientRect().top - innerHeight * 0.85);
    });
    await selectInPreview("March 3");
    await wait(() => document.getElementById("hidechip").checkVisibility(), null, 5000).catch(() => {});
    const y0 = await page.evaluate(() => scrollY);
    await page.evaluate(() => document.getElementById("hidechip").click());
    await wait(() => document.getElementById("hidemenu").checkVisibility(), null, 5000).catch(() => {});
    const m = await page.evaluate(() => {
      const menu = document.getElementById("hidemenu"), b = menu.getBoundingClientRect();
      const hl = globalThis.CSS?.highlights?.get("cloak-pending");
      return { scrollY, top: b.top, bottom: b.bottom, h: innerHeight, marked: hl ? [...hl][0]?.toString() : null, inPanel: !!menu.closest("#side"),
        focus: document.activeElement?.id || document.activeElement?.tagName };
    });
    // beside the table the choices open at the top of the side panel (no pop-up); in a narrow window they are a pop-up next to the text
    const placed = narrow ? m.top >= 0 && m.bottom <= m.h && !m.inPanel : m.inPanel && m.top >= 0 && m.top < m.h - 150;
    (m.scrollY === y0 && placed && m.marked === "March 3" && m.focus !== "menunew")
      ? pass(narrow ? "narrow window: the choices pop up next to the text, the page doesn't jump, the word stays highlighted"
        : "the hide choices open at the top of the side panel (not a pop-up), the page doesn't jump, the word stays highlighted")
      : fail(`menu placement: ${JSON.stringify({ ...m, y0 })}`);
    await page.evaluate(() => document.getElementById("menuclose").click());
    const after = await page.evaluate(() => !!globalThis.CSS?.highlights?.get("cloak-pending"));
    !after ? pass("closing the menu removes the highlight") : fail("highlight left behind");
  }
  await selectInPreview("March 3"); await menuOpen();
  await page.evaluate(() => document.getElementById("menuclose").click());
  !(await visible("hidemenu")) ? pass("× closes the menu (off screen)") : fail("× did not close the menu on screen");
  await checkHiddenInvariant("after closing the menu");
  await selectInPreview("March 3"); await menuOpen();
  await page.keyboard.press("Escape");
  !(await visible("hidemenu")) ? pass("Esc closes the menu (off screen)") : fail("Esc did not close the menu on screen");
  await selectInPreview("March 3"); await menuOpen();
  await page.evaluate(() => document.querySelector("#menutypes button.guess").click());
  await settle();
  !(await PV()).includes("March 3") ? pass("'Hide it' hides the selection") : fail("selection not hidden");
  await selectInPreview("settlement"); await menuOpen();
  if (shot) await page.screenshot({ path: shot.replace(/\.png$/, "-menu.png"), clip: { x: 0, y: 0, width: 420, height: 900 } });
  await page.evaluate(() => [...document.querySelectorAll("#menuwords button")].find((b) => b.textContent === "Project X").click());
  await settle();
  const pv2 = await PV();
  (!pv2.includes("settlement") && /Project X/.test(pv2)) ? pass("selection added to an existing word (Project X)") : fail(`existing word not applied: ${pv2.slice(0, 160)}`);
  await selectInPreview("following"); await menuOpen();
  await page.evaluate(() => { const i = document.getElementById("menunew"); i.value = "Thing Z"; i.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
  await settle();
  const pv3 = await PV();
  (!pv3.includes("following") && pv3.includes("Thing Z")) ? pass("selection saved as a new word (Thing Z)") : fail(`new word not applied: ${pv3.slice(0, 160)}`);
  // Same as a label already in the text, or a new label of a chosen type.
  await selectInPreview("payment"); await menuOpen();
  await checkContrast("hide menu open");
  const sameList = await page.$$eval("#menusame button", (b) => b.map((x) => x.firstChild.textContent));
  sameList.length >= 6 ? pass(`menu offers the ${sameList.length} labels already in the text (${sameList.slice(0, 4).join(" ")} …)`) : fail(`few labels offered: ${sameList}`);
  // the list is grouped by kind, searchable and sortable (a long letter gave one jumbled list)
  const grouped = await page.evaluate(() => [...document.querySelectorAll("#menusame .sgroup")].map((e) => e.textContent));
  await page.evaluate(() => { const f = document.getElementById("samefind"); f.value = "185"; f.dispatchEvent(new Event("input")); });
  const found = await page.$$eval("#menusame button", (b) => b.map((x) => x.dataset.value));
  await page.evaluate(() => { const s = document.getElementById("samesort"); s.value = "az"; s.dispatchEvent(new Event("change"));
    const f = document.getElementById("samefind"); f.value = ""; f.dispatchEvent(new Event("input")); });
  const az = await page.evaluate(() => ({ heads: document.querySelectorAll("#menusame .sgroup").length, vals: [...document.querySelectorAll("#menusame button")].map((b) => b.dataset.value) }));
  const sorted = [...az.vals].sort((a, b) => a.localeCompare(b));
  (grouped.length >= 2 && grouped.includes("Money") && found.length === 1 && found[0] === "$185,000" && az.heads === 0 && JSON.stringify(az.vals) === JSON.stringify(sorted))
    ? pass(`"same as" list: grouped by kind (${grouped.join(", ")}), search finds $185,000, A–Z sorts`) : fail(`same-as list: ${JSON.stringify({ grouped, found, az })}`);
  await page.evaluate(() => { const s = document.getElementById("samesort"); s.value = "kind"; s.dispatchEvent(new Event("change")); });
  await page.evaluate(() => [...document.querySelectorAll("#menusame button")].find((b) => b.dataset.value === "$185,000").click());
  await settle();
  const pv5 = await PV();
  (!pv5.includes("payment") && /\[MONEY_1\] reaches/.test(pv5)) ? pass("'payment' now shares [MONEY_1] with $185,000") : fail(`same-as failed: ${pv5.slice(0, 200)}`);
  await selectInPreview("account"); await menuOpen();
  await page.evaluate(() => document.querySelector('#menutypes button[data-type="ID"]').click());
  await settle();
  const pv6 = await PV();
  (!/\baccount\b/.test(pv6) && /\[ID_\d+\] \[ACCOUNT_1\]/.test(pv6)) ? pass("'account' hidden as a new [ID_n] label of the chosen type") : fail(`typed label failed: ${pv6.slice(0, 200)}`);

  // "Use" with an empty box explains itself; with "Remember" off the word applies to this text only.
  const rulesBefore = await page.$eval("#rulesbtn", (e) => e.textContent);
  await selectInPreview("accept"); await menuOpen();
  const emptyErr = await page.evaluate(() => { document.getElementById("menuadd").click(); return document.getElementById("menuerr").hidden ? null : document.getElementById("menuerr").textContent; });
  emptyErr ? pass(`empty 'Use' explains: "${emptyErr}"`) : fail("empty 'Use' did nothing visible");
  await page.evaluate(() => {
    document.getElementById("menuremember").click(); // uncheck
    document.getElementById("menunew").value = "Word Q";
    document.getElementById("menuadd").click();
  });
  await settle();
  const pv4 = await PV();
  const rulesAfter = await page.$eval("#rulesbtn", (e) => e.textContent);
  (!pv4.includes("accept") && pv4.includes("Word Q") && rulesAfter === rulesBefore)
    ? pass("own word with 'Remember' off: applied to this text, not saved") : fail(`this-text-only word wrong: ${rulesBefore} -> ${rulesAfter}; ${pv4.slice(0, 160)}`);
  const copied = await page.evaluate(async () => {
    let got = null;
    Object.defineProperty(navigator.clipboard, "writeText", { value: async (t) => { got = t; }, configurable: true });
    document.getElementById("copyprev").click();
    await new Promise((r) => setTimeout(r, 200));
    return { got, shown: [...document.querySelectorAll("#rows .pv")].map((e) => e.textContent).join("") };
  });
  (copied.got && copied.got.replace(/\n/g, "") === copied.shown && !SAMPLES[0].expected.some((v) => copied.got.includes(v)))
    ? pass("Copy gives exactly the preview box, with no private values") : fail(`copy mismatch: ${JSON.stringify(copied).slice(0, 200)}`);
  // Clicking a placeholder only shows what it hides; sending the real value needs a second, explicit click.
  const firstChip = () => page.evaluate(() => { const c = document.querySelector("#rows .pv .ph"); c.click(); return c.textContent; });
  const label = await firstChip();
  await checkContrast("reveal popover open");
  const rv = await page.evaluate(() => ({ shown: document.getElementById("revealmenu").checkVisibility(),
    info: document.getElementById("revealinfo").textContent }));
  const stillHidden = !(await PV()).includes("Margaret");
  (rv.shown && /Margaret/.test(rv.info) && stillHidden) ? pass(`clicking ${label} shows what it hides without sending it`) : fail(`reveal popover: ${JSON.stringify(rv)}`);
  await page.evaluate(() => document.getElementById("revealkeep").click());
  (!(await visible("revealmenu")) && !(await PV()).includes("Margaret")) ? pass("'Keep hidden' keeps it hidden") : fail("'Keep hidden' changed something");
  await firstChip();
  await page.evaluate(() => document.getElementById("revealsend").click());
  await settle();
  const afterSend = await PV();
  const checksNow = await page.$eval("#checks", (e) => e.textContent);
  (afterSend.includes("Margaret") && /Sent as-is: 1/.test(checksNow)) ? pass("'Send the real value' reveals it, and the checks say so") : fail(`reveal failed: ${checksNow}`);
  await page.evaluate(() => document.querySelector("#rows .revealed").click());
  await settle();
  !(await PV()).includes("Margaret") ? pass("clicking a revealed value hides it again") : fail("could not hide again");
  await setText(MIXED); await settle();

  // A custom instruction can contain private data too; it must be protected like the text.
  const INSTRUCTION = "Write it as a reply to Kevin Liu and mention invoice INV-20931 and 650-555-0111.";
  const INSTRUCTION_SECRETS = ["Kevin Liu", "INV-20931", "650-555-0111"];
  await setTask(INSTRUCTION);
  await wait(() => !document.getElementById("ask").disabled, null, 30000);
  // Save the instruction as the user's own button; it survives a new panel, fills the box, and can be deleted.
  await page.evaluate(() => document.getElementById("savetask").click());
  const chips = await page.$$eval("#saved .savedchip button:first-child", (b) => b.map((x) => x.textContent));
  chips.includes(INSTRUCTION) ? pass("'Save this instruction' adds it as a button") : fail(`not saved: ${JSON.stringify(chips)}`);
  {
    const p2 = await browser.newPage();
    if (useFake) await p2.evaluateOnNewDocument(fakeLanguageModel, FAKE_ANSWERS, SAMPLES, "available");
    await p2.goto(`chrome-extension://${id}/panel.html`);
    await p2.waitForFunction((t) => [...document.querySelectorAll("#saved .savedchip button:first-child")].some((b) => b.textContent === t), { polling: 250, timeout: 10000 }, INSTRUCTION)
      .then(() => pass("saved instruction is still there in a new panel"), () => fail("saved instruction was lost"));
    await p2.evaluate(() => document.querySelector("#saved .savedchip button:first-child").click());
    (await p2.$eval("#task", (e) => e.value)) === INSTRUCTION ? pass("clicking a saved instruction fills the box") : fail("saved instruction did not fill the box");
    await p2.evaluate(() => document.querySelector("#saved .savedchip .x").click());
    (await p2.$$eval("#saved .savedchip", (e) => e.length)) === 0 ? pass("× deletes a saved instruction") : fail("could not delete");
    await p2.close();
  }

  // Round-3 audit F032: the instruction check fails (blank answer). The screen says so before Ask is pressed, and the
  // first press sends nothing and turns the button into a red "Send as written (instruction not checked)".
  {
    await setTask(INSTRUCTION + " Copy zz unchecked fern on it.");
    const st = () => page.evaluate(() => ({ ask: document.getElementById("ask").textContent, armed: document.getElementById("ask").classList.contains("armed"),
      side: document.getElementById("sidesum").textContent, checks: document.getElementById("checks").textContent }));
    await wait(() => /Your instruction: could not be checked/.test(document.getElementById("checks").textContent), null, 15000).catch(() => {});
    const b0 = await st();
    (/Your instruction: could not be checked/.test(b0.checks) && !/nothing left to check/.test(b0.side))
      ? pass(`a failed instruction check is on screen before Ask: "${b0.side}"`) : fail(`instruction check failure not shown: ${JSON.stringify(b0).slice(0, 300)}`);
    const n0 = bodies.length;
    await page.evaluate(() => document.getElementById("ask").click());
    await wait(() => /Send as written/.test(document.getElementById("ask").textContent), null, 15000).catch(() => {});
    const b1 = await st();
    (bodies.length === n0 && b1.armed && /Send as written \(instruction not checked\)/.test(b1.ask))
      ? pass(`first press sends nothing; the button turns red: "${b1.ask}"`) : fail(`unchecked instruction, first press: ${JSON.stringify({ sent: bodies.length - n0, ...b1 }).slice(0, 300)}`);
  }

  // A name that only appears in the instruction: typing doesn't lock the button, and asking right away still hides it.
  const INSTR_ONLY = ["Rachel Moore"];
  await setTask(INSTRUCTION + " Copy Rachel Moore on it.");
  const typing = await page.evaluate(() => ({ disabled: document.getElementById("ask").disabled, label: document.getElementById("ask").textContent }));
  (!typing.disabled && !/Waiting/.test(typing.label)) ? pass(`typing an instruction doesn't lock sending ("${typing.label}")`) : fail(`instruction typing locked: ${JSON.stringify(typing)}`);

  // Ask the real cloud model with the last sample. Step 4 is a conversation of chat bubbles.
  const before = bodies.length;
  await page.evaluate(() => { scrollTo(0, 0); document.getElementById("ask").click(); }); // start at the top: the answer must come into view by itself
  await wait(() => document.querySelector("#thread .bubble.ai:not(.typing)") || /failed/.test(document.getElementById("asknote").textContent), null, 150000); // real Gemini can take over a minute
  const note = await page.$eval("#asknote", (e) => e.textContent);
  if (/failed/.test(note)) fail(`cloud: ${note}`);
  else {
    const answer = await ANS();
    await lastAiClick("As sent");
    const raw = await ANS();
    await lastAiClick("As sent");
    const meta = await page.evaluate(() => [...document.querySelectorAll("#thread .bubble.ai .meta")].pop().textContent);
    pass(`cloud answered: ${meta}`);
    const restored = SAMPLES[3].expected.filter((v) => answer.includes(v));
    pass(`restored on device: ${restored.length} real values in the answer bubble (${restored.join(", ")})`);
    const inRaw = SAMPLES[3].expected.filter((v) => raw.includes(v));
    if (useFake) (inRaw.length ? fail(`cloud reply contains real values: ${inRaw}`) : pass("'As sent' shows the cloud's reply with placeholders only"));
    const me = await page.evaluate(() => document.querySelector("#thread .bubble.me").textContent);
    const inMe = SAMPLES[3].expected.filter((v) => me.includes(v));
    (!inMe.length && /\[PERSON_\d+\]/.test(me)) ? pass("your first bubble shows exactly what was sent: the instruction and the hidden text") : fail(`first bubble: ${inMe.join(", ")} / ${me.slice(0, 120)}`);
  }
  // The name typed only in the instruction was checked before sending (the ask waited for it).
  {
    const tp = await page.$eval("#taskpreview", (e) => e.textContent);
    (!tp.includes("Rachel Moore") && /\[PERSON_\d+\]/.test(tp)) ? pass(`a name only in the instruction is hidden even when asking right away: "${tp.slice(-60)}"`)
      : fail(`instruction-only name: ${tp}`);
  }
  // The answer comes into view, can be copied, and the conversation goes on with protected replies.
  if (!/failed/.test(note)) {
    await new Promise((r) => setTimeout(r, 1500));
    const pos = await page.evaluate(() => { const r = [...document.querySelectorAll("#thread .bubble.ai")].pop().getBoundingClientRect(); return { top: r.top, h: innerHeight }; });
    (pos.top >= 0 && pos.top < pos.h * 0.75) ? pass(`the answer bubble scrolled into view (at ${Math.round(pos.top)}px of ${pos.h})`)
      : fail(`answer not scrolled into view (at ${Math.round(pos.top)}px of ${pos.h})`);
    const c2 = await page.evaluate(async () => {
      let got = null;
      Object.defineProperty(navigator.clipboard, "writeText", { value: async (t) => { got = t; }, configurable: true });
      [...document.querySelectorAll("#thread .bubble.ai")].pop().querySelector(".copyans").click();
      await new Promise((r) => setTimeout(r, 200));
      return { got, shown: [...document.querySelectorAll("#thread .bubble.ai")].pop().querySelector(".content").textContent };
    });
    c2.got && c2.got === c2.shown ? pass("'Copy' on the bubble copies the answer shown (real values)") : fail("bubble copy mismatch");
    await page.evaluate(() => { const r = document.getElementById("revise"); r.value = "Make it shorter and address it to Grace Liu instead. Copy tom.reyes@clinic-mail.example."; r.dispatchEvent(new Event("input")); });
    await wait(() => !document.getElementById("revisebtn").disabled, null, 30000);
    const rp = await page.$eval("#revisepreview", (e) => e.textContent);
    (!rp.includes("Grace Liu") && /\[PERSON_\d+\]/.test(rp)) ? pass(`your reply is protected before sending: "${rp}"`) : fail(`reply not masked: ${rp}`);
    const beforeRev = bodies.length;
    await page.bringToFront(); // smooth scrolling only runs in the front tab
    await page.evaluate(() => document.getElementById("revise").scrollIntoView({ block: "center" }));
    await page.evaluate(() => document.getElementById("revisebtn").click());
    await wait(() => document.querySelectorAll("#thread .bubble.ai:not(.typing)").length === 2, null, 150000).catch(() => {}); // real Gemini can take over a minute
    await new Promise((r) => setTimeout(r, 1500)); // let the scroll finish
    const conv = await page.evaluate(() => {
      const bs = [...document.querySelectorAll("#thread .bubble:not(.typing)")];
      const last = bs[bs.length - 1].getBoundingClientRect();
      return { kinds: bs.map((b) => (b.classList.contains("me") ? "me" : "ai")), third: bs[2]?.textContent || "", first: bs[0]?.textContent || "",
        box: document.getElementById("revise").value, top: Math.round(last.top), vh: innerHeight };
    });
    const ph = (conv.third.match(/\[PERSON_\d+\]/) || [])[0];
    (conv.kinds.join() === "me,ai,me,ai" && !conv.third.includes("Grace Liu") && ph && conv.first.includes(ph) && conv.box === "" && conv.top >= 0 && conv.top < conv.vh * 0.75)
      ? pass(`the reply and its answer are new bubbles; Grace Liu is ${ph} in every message; the box is cleared and the answer is in view`)
      : fail(`conversation: ${JSON.stringify({ ...conv, first: conv.first.slice(0, 80), ph })}`);
    const revBody = bodies.slice(beforeRev).find((b) => /generateContent/.test(b.url))?.body || "";
    let roles = [];
    try { roles = JSON.parse(revBody).contents.map((c) => c.role); } catch { /* checked below */ }
    (roles.join() === "user,model,user" && !/Grace Liu|Kevin Liu|7730215/.test(revBody))
      ? pass("the cloud gets the whole conversation (you, answer, you), placeholders only") : fail(`reply request: roles ${roles.join()}`);
    // a value first seen in an earlier reply keeps its placeholder in the next one, even after a new value comes first
    await page.evaluate(() => { const r = document.getElementById("revise"); r.value = "Also copy ann.lee@clinic-mail.example and tom.reyes@clinic-mail.example."; r.dispatchEvent(new Event("input")); });
    await new Promise((r) => setTimeout(r, 400));
    const third = await page.evaluate(() => [...document.querySelectorAll("#thread .bubble.me")][1]?.textContent || "");
    const tomPh = (third.match(/\[EMAIL_\d+\]/) || [])[0];
    const next = await page.$eval("#revisepreview", (e) => e.textContent);
    (tomPh && new RegExp(`and \\${tomPh.slice(0, -1)}\\]\\.$`).test(next) && !next.includes(`copy ${tomPh}`))
      ? pass(`a value from an earlier reply keeps its placeholder: tom.reyes is ${tomPh} again ("${next}")`) : fail(`placeholder drift: ${JSON.stringify({ tomPh, next })}`);
    await page.evaluate(() => { const r = document.getElementById("revise"); r.value = ""; r.dispatchEvent(new Event("input")); });
    await lastAiClick("Show changes");
    const ch = await page.evaluate(() => { const b = [...document.querySelectorAll("#thread .bubble.ai")].pop();
      return { marks: b.querySelectorAll(".content .add, .content .del").length, note: b.querySelector(".diffnote")?.textContent || "" }; });
    (ch.marks > 0 && /Compared with the previous answer/.test(ch.note)) ? pass(`'Show changes' marks what changed in the bubble (${ch.marks} marks): "${ch.note}"`) : fail(`show changes: ${JSON.stringify(ch)}`);
    await lastAiClick("Show changes");
  }

  // A small grammar fix: 'Show changes' marks the removed words red and the new ones green, in the bubble.
  await setText("Please call me tomorow about the the contract , thank you.");
  await settle();
  await setTask("Fix the grammar and spelling. Keep the meaning.");
  await wait(() => !document.getElementById("ask").disabled, null, 30000);
  await page.evaluate(() => document.getElementById("ask").click());
  await wait(() => /tomorrow/.test([...document.querySelectorAll("#thread .bubble.ai:not(.typing)")].pop()?.textContent || ""), null, 90000).catch(() => {});
  const one = await page.evaluate(() => document.querySelectorAll("#thread .bubble").length);
  one === 2 ? pass("a new 'Ask' starts a new conversation (2 bubbles)") : fail(`new conversation has ${one} bubbles`);
  await lastAiClick("Show changes");
  const diff = await page.evaluate(() => { const b = [...document.querySelectorAll("#thread .bubble.ai")].pop();
    return { add: b.querySelectorAll(".content .add").length, del: b.querySelectorAll(".content .del").length, note: b.querySelector(".diffnote")?.textContent || "",
      answer: b.querySelector(".content").textContent }; });
  (diff.add > 0 && diff.del > 0 && /Compared with your text/.test(diff.note))
    ? pass(`grammar fix marked in the bubble: ${diff.del} removed (red), ${diff.add} added (green): "${diff.answer.slice(0, 70)}"`)
    : fail(`no change marks: ${JSON.stringify(diff)}`);
  if (shot) await page.screenshot({ path: shot.replace(/\.png$/, "-answer.png"), fullPage: true });
  const sent = bodies.slice(before).filter((b) => /generateContent|generativelanguage|firebasevertexai/.test(b.url));
  if (!sent.length) fail("no cloud request was captured");

  // AI use record: shown with the conversation; the downloaded file has the exchange as sent (placeholders) and no private value.
  {
    const shown = await page.evaluate(() => document.getElementById("recordrow").checkVisibility());
    // a programmatic click: a real one can miss while the answer is still smooth-scrolling into view
    await page.evaluate(() => document.getElementById("recorddl").click());
    await wait(() => document.getElementById("recorddl").dataset.url, null, 10000);
    const html = await page.evaluate(async () => (await fetch(document.getElementById("recorddl").dataset.url)).text());
    const secrets = [...SAMPLES.flatMap((s) => s.expected), ...INSTRUCTION_SECRETS, ...RULE_SECRETS, ...INSTR_ONLY].filter((v) => v.length > 3);
    const inRecord = secrets.filter((v) => html.includes(v));
    const ok = shown && /AI use record/.test(html) && /Sent to the cloud/.test(html) && /Received from the cloud/.test(html) && /\[[A-Z]+_\d+\]/.test(html) && /AI use: drafted with the help of Google Gemini/.test(html);
    ok && !inRecord.length ? pass(`AI use record: ${html.length.toLocaleString("en-US")} characters, exchange as sent with placeholders, disclosure included, 0 of ${secrets.length} private values`)
      : fail(`AI use record: shown=${shown} ok=${ok} leaked=${inRecord.join(" ; ")}`);
  }

  // Right-click "Hide private data with Cloak": the service worker puts the selected text in Chrome's memory
  // (storage.session) and tells an open Cloak tab; a new Cloak tab takes it when it starts. Tested from extension
  // pages (a native context menu can't be clicked headless, and an idle service worker may not be running).
  {
    const menu = await page.evaluate(() => new Promise((r) => chrome.contextMenus.update("cloak-hide-selection", {}, () => r(!chrome.runtime.lastError))));
    menu ? pass("the right-click item exists") : fail("no right-click item");
    const PICK = "Dear Ms. Alvarez,\nyour refund of $310 is approved.\nKind regards";
    const open = async () => {
      const p = await browser.newPage();
      if (useFake) await p.evaluateOnNewDocument(fakeLanguageModel, FAKE_ANSWERS, SAMPLES, "available");
      await p.goto(`chrome-extension://${id}/panel.html`);
      return p;
    };
    const stash = (where, notify) => where.evaluate((t, n) => chrome.storage.session.set({ incoming: { text: t, from: "mail.example.com", at: Date.now() } })
      .then(() => n && chrome.runtime.sendMessage({ type: "cloak:incoming" }).catch(() => {})), PICK, notify);
    // a Cloak tab with text is open: it asks first
    const helper = await open();
    const before = await page.evaluate(() => document.getElementById("text").value);
    await stash(helper, true);
    await page.bringToFront();
    await wait(() => !document.getElementById("incoming").hidden, null, 20000);
    const banner = await page.evaluate(() => document.getElementById("incominginfo").textContent);
    const unchanged = (await page.evaluate(() => document.getElementById("text").value)) === before;
    (/mail\.example\.com/.test(banner) && unchanged) ? pass(`text from another page waits for a choice: "${banner}"`) : fail(`incoming banner: ${banner} unchanged=${unchanged}`);
    // mid-chat (round-5 audit): the text goes into the reply box; the first message and the chat stay as they are
    const label = await page.evaluate(() => document.getElementById("incadd").textContent);
    const revBefore = await page.evaluate(() => document.getElementById("revise").value);
    await page.evaluate(() => document.getElementById("incadd").click());
    const after = await page.evaluate(() => ({ text: document.getElementById("text").value, revise: document.getElementById("revise").value,
      chatting: document.body.classList.contains("chatting") }));
    (label === "Add to your reply" && after.text === before && after.chatting && after.revise.startsWith(revBefore.trim()) && after.revise.endsWith(PICK))
      ? pass("mid-chat 'Add to your reply' puts the text in the reply box with its line breaks; the chat stays")
      : fail(`add to reply: label=${label} chatting=${after.chatting} textSame=${after.text === before} revise=${JSON.stringify(after.revise.slice(-80))}`);
    await page.evaluate(() => { const r = document.getElementById("revise"); r.value = ""; r.dispatchEvent(new Event("input", { bubbles: true })); });
    const left = await page.evaluate(() => chrome.storage.session.get("incoming"));
    !left.incoming ? pass("the handed-over text is deleted from Chrome's memory once taken") : fail("incoming text left in storage.session");
    await helper.close();
    // no Cloak tab open yet: the new tab takes it straight into step 1
    await stash(page, false);
    const fresh = await open();
    await fresh.waitForFunction((t) => document.getElementById("text").value === t, { timeout: 20000 }, PICK).then(
      () => pass("a new Cloak tab opens with the right-clicked text in step 1"), () => fail("new Cloak tab did not take the text"));
    await fresh.close();
    await page.bringToFront();
  }

  // Indirect clues: Gemini Nano checks the hidden version on this computer; nothing goes to the network; Hide works.
  const CLUE_TEXT = "Hi team, Dr. Selma Ortiz, the only pediatric cardiologist at Bayview Children's Clinic, will be out for two weeks after her car accident on Route 9 last Friday. Please cover her clinic hours.";
  const CLUES = ["the only pediatric cardiologist", "her car accident on Route 9 last Friday"];
  if (useFake) {
    await page.$eval("#text", (e, v) => { e.value = v; e.dispatchEvent(new Event("input")); }, CLUE_TEXT);
    await wait(() => /Indirect clues:/.test(document.getElementById("checks").textContent) && !document.getElementById("cluebtn").disabled, null, 60000);
    const net0 = bodies.length, prompts0 = await page.evaluate(() => self.__onDevicePrompts.length);
    await page.click("#cluebtn"); // chat layout: the button under "What the cloud will see"
    await wait(() => /Indirect clues:.*could still identify/.test(document.getElementById("checks").textContent), null, 60000);
    const rows = await page.evaluate(() => [...document.querySelectorAll("#sidecheck .ckrow")].map((r) => r.textContent));
    const listed = CLUES.filter((c) => rows.some((r) => r.includes(c) && r.includes("could still identify someone")));
    listed.length === CLUES.length ? pass(`indirect clues listed under To check: ${CLUES.map((c) => `"${c}"`).join(", ")}`) : fail(`clues missing from To check: ${JSON.stringify(rows)}`);
    const prompts1 = await page.evaluate(() => self.__onDevicePrompts.length);
    const clueNet = bodies.slice(net0).filter((b) => CLUES.some((c) => b.body.includes(c)) || /generateContent/.test(b.url));
    (prompts1 > prompts0 && !clueNet.length) ? pass(`the clue check ran on this computer (${prompts1 - prompts0} on-device prompt) and sent nothing`) : fail(`clue check: ${prompts1 - prompts0} on-device prompts, ${clueNet.length} network requests`);
    for (const c of CLUES) await page.evaluate((t) => [...document.querySelectorAll("#sidecheck .ckrow")].find((r) => r.querySelector(".ckt").textContent === t).querySelector("button").click(), c);
    await new Promise((r) => setTimeout(r, 400));
    const pvc = await PV();
    (!CLUES.some((c) => pvc.includes(c)) && /\[HIDDEN_2\]/.test(pvc)) ? pass(`Hide hides each clue: "${pvc.slice(0, 120)}"`) : fail(`clues still visible: ${pvc}`);
  }

  // Chat layout (11-24): one box. The first message carries its own instruction; "What the cloud will see" under it
  // says when the check is done; after the answer the same place holds the reply box; New chat starts over.
  const CHAT_SECRETS = ["Jonas Becker", "Leona Park", "Ines Varga", "Marta"];
  if (useFake) {
    const CHAT = "Rewrite this politely and keep every detail:\n\nHi Marta,\n\nJonas Becker still owes us for the March invoice. Ask him to call me today.\n\nThanks,\nLeona Park";
    await setTask("");
    await page.$eval("#text", (e, v) => { e.value = v; e.dispatchEvent(new Event("input")); }, CHAT);
    await wait(() => /Checked on this computer/.test(document.getElementById("textstatus").textContent), null, 60000);
    const pre = await page.evaluate(() => ({ box: document.getElementById("firstbox").checkVisibility(), status: document.getElementById("textstatus").textContent,
      pv: document.getElementById("textpreview").textContent, label: document.getElementById("ask").textContent }));
    (pre.box && /^Send/.test(pre.label) && /\[PERSON_\d+\]/.test(pre.pv) && !CHAT_SECRETS.some((v) => pre.pv.includes(v)) && pre.pv.startsWith("Rewrite this politely"))
      ? pass(`first message with its own instruction: “What the cloud will see” shows it hidden (“${pre.status.slice(0, 70)}…”)`) : fail(`chat first message: ${JSON.stringify(pre).slice(0, 400)}`);
    const n0 = bodies.length;
    await page.evaluate(() => document.getElementById("ask").click());
    await new Promise((r) => setTimeout(r, 700));
    if (/anyway/i.test(await page.evaluate(() => document.getElementById("ask").textContent))) await page.evaluate(() => document.getElementById("ask").click());
    await wait(() => document.querySelectorAll("#thread .bubble.ai:not(.typing)").length >= 1 && !document.querySelector("#thread .bubble.typing"), null, 150000);
    const chat = await page.evaluate(() => ({ chatting: document.body.classList.contains("chatting"), text: document.getElementById("text").checkVisibility(),
      reply: document.getElementById("revise").checkVisibility(), first: document.querySelector("#thread .bubble.me")?.textContent || "",
      task: document.querySelector("#thread .bubble.me .task")?.textContent ?? null }));
    (chat.chatting && !chat.text && chat.reply && /Rewrite this politely/.test(chat.first) && chat.task === null)
      ? pass("after the answer the box below is the reply box; the first bubble is the message as sent, its instruction included") : fail(`chat after answer: ${JSON.stringify(chat).slice(0, 300)}`);
    await page.focus("#revise");
    await page.keyboard.type("Also copy Ines Varga on it.", { delay: 2 });
    await wait(() => /Checked on this computer/.test(document.getElementById("revstatus").textContent), null, 60000);
    const rp = await page.evaluate(() => document.getElementById("revisepreview").textContent);
    (/\[PERSON_\d+\]/.test(rp) && !rp.includes("Ines Varga")) ? pass(`a new name in a reply is hidden before sending: “${rp}”`) : fail(`reply preview: ${rp}`);
    const side = await page.evaluate(() => [...document.querySelectorAll("#sidegroups .srow .sval")].map((e) => e.textContent));
    side.includes("Ines Varga") ? pass("…and shows up in Hidden items on the right while you write") : fail(`Hidden items: ${JSON.stringify(side)}`);
    await page.keyboard.press("Enter");
    await wait(() => document.querySelectorAll("#thread .bubble.ai:not(.typing)").length >= 2 && !document.querySelector("#thread .bubble.typing"), null, 150000);
    const sent = bodies.slice(n0).filter((b) => /generateContent/.test(b.url));
    const inBodies = CHAT_SECRETS.filter((v) => sent.some((b) => b.body.includes(v)));
    (sent.length >= 2 && !inBodies.length) ? pass(`${sent.length} cloud calls for the chat, none with ${CHAT_SECRETS.join(", ")}`) : fail(`chat cloud calls: ${sent.length}, leaked ${inBodies}`);
    await page.evaluate(() => document.getElementById("newchat").click());
    const fresh = await page.evaluate(() => ({ chatting: document.body.classList.contains("chatting"), text: document.getElementById("text").value,
      intro: document.getElementById("intro").checkVisibility(), thread: document.getElementById("result").checkVisibility() }));
    (!fresh.chatting && fresh.text === "" && fresh.intro && !fresh.thread) ? pass("New chat starts over with an empty box") : fail(`new chat: ${JSON.stringify(fresh)}`);
    // Chats: saved only on this computer; opened again with the answers restored and the same placeholders; two presses delete
    const TITLE = "Rewrite this politely and keep every detail:";
    const items = () => page.evaluate(() => [...document.querySelectorAll("#chatlist .chattitle")].map((e) => e.textContent));
    (await items()).includes(TITLE) ? pass("the chat is saved in Chats (its title has no names: placeholders only)") : fail(`chat not in Chats: ${JSON.stringify(await items())}`);
    await page.evaluate((t) => [...document.querySelectorAll("#chatlist .chatitem")].find((i) => i.querySelector(".chattitle").textContent === t).querySelector(".chatopen").click(), TITLE);
    await wait(() => document.body.classList.contains("chatting") && document.querySelectorAll("#thread .bubble.ai:not(.typing)").length >= 2, null, 20000).catch(() => {});
    const back = await page.evaluate(() => ({ me: document.querySelector("#thread .bubble.me")?.textContent || "", ai: [...document.querySelectorAll("#thread .bubble.ai .content")].map((e) => e.textContent),
      record: !document.getElementById("recordrow").hidden, reply: document.getElementById("revise").checkVisibility() }));
    (back.ai.length >= 2 && /\[PERSON_\d+\]/.test(back.me) && !CHAT_SECRETS.some((v) => back.me.includes(v)) && back.record && back.reply)
      ? pass("opening it again shows the whole chat (as sent: placeholders), its AI use record and the reply box") : fail(`reopened chat: ${JSON.stringify(back).slice(0, 300)}`);
    const n1 = bodies.length;
    await page.evaluate((t) => [...document.querySelectorAll("#chatlist .chatitem")].find((i) => i.querySelector(".chattitle").textContent === t).querySelector(".chatdel").click(), TITLE);
    const still = (await items()).includes(TITLE);
    await page.evaluate(() => document.querySelector("#chatlist .chatdel.armed").click());
    await new Promise((r) => setTimeout(r, 500));
    (still && !(await items()).includes(TITLE) && bodies.length === n1) ? pass("one press on × asks; the second deletes the chat, and nothing goes over the network") : fail(`delete chat: still=${still} after=${JSON.stringify(await items())}`);
  }

  // The privacy assertion: nothing sensitive in ANY request body the panel ever sent.
  const all = [...SAMPLES.flatMap((s) => s.expected), ...INSTRUCTION_SECRETS, ...RULE_SECRETS, ...FOREIGN_SECRETS, ...INSTR_ONLY, "tom.reyes@clinic-mail.example", ...CLUES, "Selma Ortiz", ...CHAT_SECRETS];
  const leaked = useFake ? all.filter((v) => bodies.some((b) => b.body.includes(v))) : [];
  if (useFake) (leaked.length ? fail(`LEAKED in network requests: ${leaked.join(" ; ")}`) : pass(`0 of ${all.length} sensitive values in ${bodies.length} network request bodies`));
  if (useFake) {
    const prompts = await page.evaluate(() => self.__onDevicePrompts.length);
    pass(`${prompts} on-device prompts (stayed inside the browser, not on the network)`);
  }
  // Preview mode: first-run screens can be shown on a machine that already has the model, without downloading.
  if (useFake && !startDownload) {
    for (const [mode, title] of [["consent", "needs Chrome's built-in AI"], ["downloading", "Downloading Gemini Nano"], ["locked", "can't run"]]) {
      const pv = await browser.newPage();
      await pv.setViewport({ width: 420, height: 900 });
      await pv.evaluateOnNewDocument(fakeLanguageModel, FAKE_ANSWERS, SAMPLES, "available");
      await pv.goto(`chrome-extension://${id}/panel.html?preview=${mode}`);
      await pv.waitForFunction(() => document.getElementById("gtitle").textContent.length > 0, { polling: 250, timeout: 10000 });
      const g = await pv.evaluate(() => ({ t: document.getElementById("gtitle").textContent, appHidden: document.getElementById("app").hidden,
        note: document.getElementById("gnote").textContent }));
      if (mode === "consent") await pv.evaluate(() => document.getElementById("gbtn").click());
      await new Promise((r) => setTimeout(r, 800));
      const calls = await pv.evaluate(() => self.__createCalls);
      (g.t.includes(title) && g.appHidden && /Preview/.test(g.note) && calls === 0)
        ? pass(`preview=${mode}: "${g.t}", no download`) : fail(`preview=${mode}: ${JSON.stringify({ ...g, calls })}`);
      if (shot) await pv.screenshot({ path: shot.replace(/\.png$/, `-preview-${mode}.png`), fullPage: true });
      await pv.close();
    }
  }
  // A rewrite that drops details must say so, and "Ask again, keep everything" must ask for exactly those items.
  if (useFake && !startDownload) {
    const dp = await browser.newPage();
    await dp.setViewport({ width: 1280, height: 900 });
    await dp.evaluateOnNewDocument(fakeLanguageModel, FAKE_ANSWERS, SAMPLES, "available");
    await dp.setRequestInterception(true);
    const asked = [];
    const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "*" };
    dp.on("request", (req) => {
      if (!/generateContent/.test(req.url())) return req.continue();
      if (req.method() === "OPTIONS") return req.respond({ status: 204, headers: CORS }); // CORS preflight
      const body = req.postData() || "";
      asked.push(body);
      const full = /Include every one of these placeholders/i.test(body);
      // complete answer = the masked text exactly as the cloud received it (every placeholder and rule word kept)
      const sentText = (() => {
        try {
          const t = JSON.parse(body).contents[0].parts[0].text;
          const m = t.match(/Original text:\n([\s\S]*?)\n\n---\nYour current answer:/); // revision request
          return m ? m[1] : t.split("\n---\n").pop();
        } catch { return ""; }
      })();
      const text = full ? `Hi! ${sentText}` : "Hi [PERSON_1], regarding the [ORG_1] settlement, please call me. Best regards.";
      req.respond({ status: 200, contentType: "application/json", headers: CORS,
        body: JSON.stringify({ candidates: [{ content: { role: "model", parts: [{ text }] }, finishReason: "STOP", index: 0 }] }) });
    });
    await dp.goto(`chrome-extension://${id}/panel.html`);
    await dp.waitForFunction(() => !document.getElementById("app").hidden, { polling: 250, timeout: 20000 });
    await dp.evaluate((t) => { const ta = document.getElementById("text"); ta.value = t; ta.dispatchEvent(new Event("input")); }, SAMPLES[0].text);
    await dp.evaluate(() => { const i = document.getElementById("task"); i.value = "Rewrite this more politely."; i.dispatchEvent(new Event("input")); });
    await dp.waitForFunction(() => !document.getElementById("ask").disabled, { polling: 250, timeout: 30000 });
    await dp.evaluate(() => document.getElementById("ask").click());
    await dp.waitForFunction(() => document.querySelector("#thread .bubble.ai:not(.typing)"), { polling: 250, timeout: 30000 });
    const w1 = await dp.evaluate(() => { const d = [...document.querySelectorAll("#thread .bubble.ai")].pop().querySelector(".dropinfo");
      return { shown: !!d && d.checkVisibility(), text: d?.querySelector(".dropsummary").textContent || "", items: [...(d?.querySelectorAll("li") || [])].map((li) => li.textContent) }; });
    (w1.shown && /doesn't include \d+ items/.test(w1.text) && w1.items.some((i) => i.includes("$185,000")))
      ? pass(`dropped details are flagged: "${w1.text}"`) : fail(`no drop warning: ${JSON.stringify(w1)}`);
    await dp.evaluate(() => [...document.querySelectorAll("#thread .bubble.ai")].pop().querySelector(".retrykeep").click());
    await dp.waitForFunction(() => document.querySelectorAll("#thread .bubble.ai:not(.typing)").length === 2, { polling: 250, timeout: 30000 });
    const w2 = await dp.evaluate(() => !![...document.querySelectorAll("#thread .bubble.ai")].pop().querySelector(".dropinfo"));
    const retryBody = asked[asked.length - 1] || "";
    (/Include every one of these placeholders/.test(retryBody) && /\[MONEY_1\]/.test(retryBody) && !/185,000/.test(retryBody) && !w2)
      ? pass("'Ask again, keep everything' asks for the missing placeholders (no real values) and the warning clears")
      : fail(`retry: warning still shown=${w2}, body has request=${/Include every/.test(retryBody)}`);
    await dp.close();
  }
  // Lists: an imported roster, each entry its own placeholder; an answer that reorders people restores exactly.
  if (useFake && !startDownload) {
    const lp = await browser.newPage();
    await lp.setViewport({ width: narrow ? 420 : 1280, height: 900 });
    await lp.evaluateOnNewDocument(fakeLanguageModel, FAKE_ANSWERS, SAMPLES, "available");
    await lp.setRequestInterception(true);
    const sentL = [];
    const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "*" };
    lp.on("request", (req) => {
      if (!/generateContent/.test(req.url())) return req.continue();
      if (req.method() === "OPTIONS") return req.respond({ status: 204, headers: CORS });
      const body = req.postData() || "";
      sentL.push(body);
      let t = ""; try { t = JSON.parse(body).contents[0].parts[0].text; } catch { /* empty */ }
      const phs = [...new Set(t.split("\n---\n").pop().match(/\[PERSON_\d+\]|Employee-\d+/g) || [])].reverse();
      req.respond({ status: 200, contentType: "application/json", headers: CORS,
        body: JSON.stringify({ candidates: [{ content: { role: "model", parts: [{ text: `Reverse order: ${phs.join(" / ")}.` }] }, finishReason: "STOP", index: 0 }] }) });
    });
    const lw = (fn, arg) => lp.waitForFunction(fn, { polling: 250, timeout: 30000 }, arg);
    const lpv = () => lp.evaluate(() => [...document.querySelectorAll("#rows .pv")].map((e) => e.textContent).join(""));
    const lchecks = () => lp.$eval("#checks", (e) => e.textContent);
    const type = (sel, v) => lp.evaluate((q, x) => { const e = document.querySelector(q); e.value = x; e.dispatchEvent(new Event("input")); }, sel, v);
    await lp.goto(`chrome-extension://${id}/panel.html`);
    await lw(() => !document.getElementById("app").hidden);
    await lp.evaluate(() => document.getElementById("listsbtn").click());
    await type("#listpaste", "Full Name\tEmail\nYi-Wen Chen\tyw@x.example\nKevin Liu\tkl@x.example\nGrace Park\tgp@x.example\nMei Chen\tmc@x.example");
    const imp = await lp.evaluate(() => ({ open: document.getElementById("importbox").open, col: document.getElementById("listcol").selectedOptions[0]?.textContent,
      header: document.getElementById("listheader").checked, preview: document.getElementById("listpreview").textContent, colShown: document.getElementById("listcolwrap").checkVisibility() }));
    (imp.open && imp.colShown && imp.col === "Full Name" && imp.header && /^4 entries: Yi-Wen Chen, Kevin Liu, Grace Park, Mei Chen$/.test(imp.preview))
      ? pass(`list import: Excel paste -> header found, "Full Name" column picked, ${imp.preview}`) : fail(`list import: ${JSON.stringify(imp)}`);
    await type("#listname", "Staff");
    await lp.evaluate(() => document.getElementById("listadd").click());
    await type("#task", "List the people.");
    await type("#text", "Dear Yi-Wen, Kevin Liu and Grace Park will review it with Yi-Wen Chen. Mei Chen supports.");
    await lw(() => !document.getElementById("ask").disabled);
    const pv1 = await lpv(), c1 = await lchecks();
    const LNAMES = ["Yi-Wen", "Kevin Liu", "Grace Park", "Mei Chen"];
    (!LNAMES.some((n) => pv1.includes(n)) && /Your lists: 4 hidden/.test(c1) && /^Dear \[PERSON_1\], \[PERSON_2\] and \[PERSON_3\] will review it with \[PERSON_1\]\. \[PERSON_4\] supports\.$/.test(pv1))
      ? pass(`each list entry gets its own placeholder, "Yi-Wen" shares Yi-Wen Chen's: "${pv1}"`) : fail(`list preview: ${pv1} / ${c1}`);
    await lp.evaluate(() => document.getElementById("ask").click());
    await lw(() => document.querySelector("#thread .bubble.ai:not(.typing)"));
    const ans = await lp.evaluate(() => [...document.querySelectorAll("#thread .bubble.ai:not(.typing)")].pop().querySelector(".content").textContent);
    ans.includes("Reverse order: Mei Chen / Grace Park / Kevin Liu / Yi-Wen Chen.")
      ? pass(`an answer that reorders the people restores each one exactly: "${ans.trim()}"`) : fail(`list restore: ${ans}`);
    // stable code names
    await lp.evaluate(() => document.querySelector("#listlist .l-stablebox").click());
    await type("#listlist .l-prefix", "Employee");
    await type("#text", "Dear Yi-Wen, Kevin Liu and Grace Park will review it with Yi-Wen Chen. Mei Chen supports. ");
    await lw(() => !document.getElementById("ask").disabled);
    const pv2 = await lpv();
    pv2.startsWith("Dear Employee-001, Employee-002 and Employee-003 will review it with Employee-001. Employee-004 supports.")
      ? pass(`same code name every time: "${pv2.trim()}"`) : fail(`stable code names: ${pv2}`);
    // a rule that mixes several people -> warning -> one click turns it into a list
    await lp.evaluate(() => { document.getElementById("rulesbtn").click(); document.getElementById("addrule").click(); });
    await type("#rulelist .rule:last-child .r-replace", "Team");
    await type("#rulelist .rule:last-child .r-words", "Ana Souza, Omar Haddad, Hana Sato");
    await type("#text", "Ana Souza and Hana Sato joined.");
    await lw(() => /Rule warning/.test(document.getElementById("checks").textContent));
    const c3 = await lchecks();
    const editorWarn = await lp.evaluate(() => document.querySelector("#rulelist .rule:last-child .r-warn")?.checkVisibility());
    (/“Team” stands for 3 different names/.test(c3) && editorWarn) ? pass("a rule holding 3 different names is flagged (checks + rule editor)") : fail(`mixed rule: ${c3} / editor ${editorWarn}`);
    const rulesBefore = await lp.$eval("#rulesbtn", (b) => Number((b.textContent.match(/\d+/) || [0])[0]));
    await lp.evaluate(() => [...document.querySelectorAll("#checks button")].find((b) => b.textContent === "Make it a list").click());
    await lw(() => /Lists \(2\)/.test(document.getElementById("listsbtn").textContent));
    const after = await lp.evaluate(() => ({ rules: document.getElementById("rulesbtn").textContent, pv: [...document.querySelectorAll("#rows .pv")].map((e) => e.textContent).join("") }));
    (Number((after.rules.match(/\d+/) || [0])[0]) === rulesBefore - 1 && /^\[PERSON_1\] and \[PERSON_2\] joined\.$/.test(after.pv))
      ? pass(`'Make it a list' moves the rule into a list: "${after.pv}"`) : fail(`rule->list: ${JSON.stringify(after)}`);
    const lp2 = await browser.newPage();
    await lp2.evaluateOnNewDocument(fakeLanguageModel, FAKE_ANSWERS, SAMPLES, "available");
    await lp2.goto(`chrome-extension://${id}/panel.html`);
    await lp2.waitForFunction(() => /Lists \(2\)/.test(document.getElementById("listsbtn").textContent), { polling: 250, timeout: 10000 })
      .then(() => pass("lists are still there in a new panel (saved in Chrome on this computer)"), () => fail("lists not saved"));
    await lp2.close();
    const leakedL = [...LNAMES, "Ana Souza", "Hana Sato", "Yi-Wen Chen"].filter((n) => sentL.some((b) => b.includes(n)));
    leakedL.length ? fail(`list names sent to the cloud: ${leakedL.join(", ")}`) : pass(`0 list names in ${sentL.length} cloud request(s)`);
    // clean up so later panels start without lists
    while (await lp.evaluate(() => { const b = document.querySelector("#listlist .l-del"); b?.click(); return !!b; }));
    await new Promise((r) => setTimeout(r, 600));
    await lp.close();
  }
  // the lists card itself must be readable too
  await page.evaluate(() => { document.getElementById("listsbtn").click(); document.getElementById("importbox").open = true; });
  await checkContrast("with Lists open");
  await page.evaluate(() => document.getElementById("listsbtn").click());

  await checkHiddenInvariant("at the end");
  await checkContrast("at the end (answer shown)");
  if (errors.length) fail(`page errors: ${errors.join(" | ")}`);
  if (shot) { await page.screenshot({ path: shot, fullPage: true }); pass(`screenshot ${shot}`); }
} finally {
  await browser.close();
}
console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
process.exit(failures ? 1 : 0);
