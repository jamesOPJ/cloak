// Builds the unpacked extension into dist/ (and dist/cloak.zip with --zip).
// Firebase web config and the App Check debug token are read from .env (or the environment)
// and injected at build time; they are never committed to the repository.
import { build } from "esbuild";
import { readFileSync, existsSync, rmSync, mkdirSync, cpSync, writeFileSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { guideHtml, guideImages } from "./guide.mjs";

const env = { ...process.env };
if (existsSync(".env")) {
  for (const line of readFileSync(".env", "utf8").split("\n")) {
    const i = line.indexOf("=");
    if (i > 0 && !env[line.slice(0, i)]) env[line.slice(0, i)] = line.slice(i + 1);
  }
}
const need = ["FIREBASE_API_KEY", "FIREBASE_AUTH_DOMAIN", "FIREBASE_PROJECT_ID", "FIREBASE_STORAGE_BUCKET",
  "FIREBASE_MESSAGING_SENDER_ID", "FIREBASE_APP_ID", "APPCHECK_DEBUG_TOKEN"];
const missing = need.filter((k) => !env[k]);
if (missing.length) {
  console.error(`Missing in .env: ${missing.join(", ")} (see README "Build")`);
  process.exit(1);
}
const firebaseConfig = {
  apiKey: env.FIREBASE_API_KEY, authDomain: env.FIREBASE_AUTH_DOMAIN, projectId: env.FIREBASE_PROJECT_ID,
  storageBucket: env.FIREBASE_STORAGE_BUCKET, messagingSenderId: env.FIREBASE_MESSAGING_SENDER_ID, appId: env.FIREBASE_APP_ID,
};

rmSync("dist", { recursive: true, force: true });
mkdirSync("dist");
cpSync("extension", "dist", { recursive: true });
// The guide: docs/GUIDE.md (what GitHub shows) becomes dist/guide.html, opened by "How to use Cloak", offline.
const guideMd = readFileSync("docs/GUIDE.md", "utf8");
const lost = guideImages(guideMd).filter((f) => !existsSync(`docs/${f}`));
if (lost.length) { console.error(`docs/GUIDE.md shows pictures that are not in docs/: ${lost.join(", ")}`); process.exit(1); }
writeFileSync("dist/guide.html", guideHtml(guideMd));
cpSync("docs/guide", "dist/guide", { recursive: true });
// pdf.js (Mozilla, Apache-2.0) ships inside the extension, so PDFs are read with no network at all.
// Scripting (quickjs) is left out: Cloak only takes the text out of a PDF and never runs anything in it.
const PJ = "node_modules/pdfjs-dist";
mkdirSync("dist/pdfjs/wasm", { recursive: true });
// the "legacy" build carries its own polyfills: the modern one needs JavaScript newer than Chrome 139 (Cloak's minimum)
for (const f of ["legacy/build/pdf.min.mjs", "legacy/build/pdf.worker.min.mjs", "LICENSE"]) cpSync(`${PJ}/${f}`, `dist/pdfjs/${f.split("/").pop()}`);
for (const d of ["cmaps", "standard_fonts", "iccs"]) cpSync(`${PJ}/${d}`, `dist/pdfjs/${d}`, { recursive: true });
for (const f of readdirSync(`${PJ}/wasm`)) if (!/quickjs/i.test(f)) cpSync(`${PJ}/wasm/${f}`, `dist/pdfjs/wasm/${f}`);
await build({
  entryPoints: ["src/panel.js"],
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "chrome139",
  minify: true,
  sourcemap: false,
  outfile: "dist/panel.js",
  logLevel: "warning",
  define: {
    __FIREBASE_CONFIG__: JSON.stringify(firebaseConfig),
    __APPCHECK_DEBUG_TOKEN__: JSON.stringify(env.APPCHECK_DEBUG_TOKEN),
  },
});
// --lab: a test build that also has the picture test page (lab.html) and opens it on install. Never published.
const lab = process.argv.includes("--lab");
if (lab) {
  await build({
    entryPoints: ["src/lab.js"], bundle: true, format: "esm", platform: "browser", target: "chrome139", minify: true,
    outfile: "dist/lab.js", logLevel: "warning",
    define: { __FIREBASE_CONFIG__: JSON.stringify(firebaseConfig), __APPCHECK_DEBUG_TOKEN__: JSON.stringify(env.APPCHECK_DEBUG_TOKEN) },
  });
  cpSync("lab/lab.html", "dist/lab.html");
  cpSync("test/fixtures", "dist/lab", { recursive: true });
  writeFileSync("dist/sw.js", readFileSync("dist/sw.js", "utf8") +
    '\nchrome.runtime.onInstalled.addListener((d) => { if (d.reason === "install") chrome.tabs.create({ url: chrome.runtime.getURL("lab.html") }); });\n');
}
const version = JSON.parse(readFileSync("extension/manifest.json", "utf8")).version;
writeFileSync("dist/BUILD.txt", `Cloak ${version}${lab ? " (test build with picture test)" : ""} built ${new Date().toISOString()}\n`);
if (process.argv.includes("--zip")) {
  const zip = lab ? "cloak-file-test.zip" : "cloak.zip";
  rmSync(zip, { force: true });
  execFileSync("python3", ["-c",
    "import zipfile,os,sys\nz=zipfile.ZipFile(sys.argv[1],'w',zipfile.ZIP_DEFLATED)\n" +
    "for r,_,fs in os.walk('dist'):\n  for f in fs:\n    p=os.path.join(r,f); z.write(p, os.path.join('cloak', os.path.relpath(p,'dist')))\nz.close()", zip]);
  console.log(`built dist/ and ${zip} (v${version})`);
} else console.log(`built dist/ (v${version})`);
