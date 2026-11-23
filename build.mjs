// Builds the unpacked extension into dist/ (and dist/cloak.zip with --zip).
// Firebase web config and the App Check debug token are read from .env (or the environment)
// and injected at build time; they are never committed to the repository.
import { build } from "esbuild";
import { readFileSync, existsSync, rmSync, mkdirSync, cpSync, writeFileSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";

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
writeFileSync("dist/guide.html", guideHtml(readFileSync("docs/GUIDE.md", "utf8")));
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

// A small Markdown to HTML converter for docs/GUIDE.md: headings, rules, paragraphs, lists (with indented
// paragraphs and images inside items), tables, images, links, bold, italic and code. Everything is escaped first.
function guideHtml(md) {
  const esc = (t) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const inline = (t) => esc(t)
    .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, '<img alt="$1" src="$2">')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, "$1<i>$2</i>");
  const lines = md.split("\n"), out = [];
  let i = 0;
  const cells = (row) => row.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
  while (i < lines.length) {
    const l = lines[i];
    if (!l.trim()) { i++; continue; }
    let m;
    if ((m = l.match(/^(#{1,3})\s+(.*)$/))) { out.push(`<h${m[1].length}>${inline(m[2])}</h${m[1].length}>`); i++; continue; }
    if (/^---+\s*$/.test(l)) { out.push("<hr>"); i++; continue; }
    if (l.startsWith("|")) {
      const rows = [];
      while (i < lines.length && lines[i].startsWith("|")) rows.push(lines[i++]);
      const head = cells(rows[0]), body = rows.slice(2).map(cells);
      out.push(`<table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join("")}</tr></thead><tbody>` +
        body.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`).join("") + "</tbody></table>");
      continue;
    }
    const item = /^(-|\d+\.)\s+/;
    if (item.test(l)) {
      const ordered = /^\d/.test(l), items = [];
      while (i < lines.length) {
        if (item.test(lines[i])) { items.push([[lines[i].replace(item, "")]]); i++; continue; }
        if (/^\s{2,}\S/.test(lines[i])) { items.at(-1).at(-1).push(lines[i].trim()); i++; continue; }
        if (!lines[i].trim() && /^\s{2,}\S/.test(lines[i + 1] || "")) { items.at(-1).push([]); i++; continue; }
        break;
      }
      const li = (paras) => paras.filter((p) => p.length).map((p, k) => (k ? `<p>${inline(p.join(" "))}</p>` : inline(p.join(" ")))).join("");
      out.push(`<${ordered ? "ol" : "ul"}>${items.map((p) => `<li>${li(p)}</li>`).join("")}</${ordered ? "ol" : "ul"}>`);
      continue;
    }
    const para = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,3}\s|---|\||-\s|\d+\.\s)/.test(lines[i])) para.push(lines[i++].trim());
    out.push(`<p>${inline(para.join(" "))}</p>`);
  }
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>How to use Cloak</title><style>
:root { color-scheme: light dark; --bg: #f7f7f4; --card: #fff; --ink: #1b2233; --muted: #5d6576; --line: #e2e4e9; --link: #3b5bdb; }
@media (prefers-color-scheme: dark) { :root { --bg: #1d1f24; --card: #262930; --ink: #e8e6e1; --muted: #a3a7b0; --line: #393d46; --link: #8ea6ff; } }
body { margin: 0; background: var(--bg); color: var(--ink); font: 16px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; }
main { max-width: 880px; margin: 0 auto; padding: 24px 24px 64px; }
h1 { font-size: 30px; margin: 8px 0 12px; } h2 { font-size: 22px; margin: 28px 0 8px; } h3 { font-size: 18px; margin: 20px 0 6px; }
hr { border: 0; border-top: 1px solid var(--line); margin: 26px 0; }
a { color: var(--link); } code { font: 14px ui-monospace, Menlo, monospace; background: var(--card); border: 1px solid var(--line); border-radius: 5px; padding: 1px 5px; }
img { display: block; max-width: 100%; border: 1px solid var(--line); border-radius: 10px; margin: 12px 0; }
table { border-collapse: collapse; width: 100%; margin: 10px 0 14px; background: var(--card); font-size: 15px; }
th, td { text-align: left; vertical-align: top; padding: 8px 10px; border: 1px solid var(--line); } th { font-weight: 650; }
li { margin: 4px 0; } li p { margin: 8px 0; }
</style></head><body><main>${out.join("\n")}</main></body></html>`;
}
