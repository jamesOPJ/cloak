// Builds the unpacked extension into dist/ (and dist/cloak.zip with --zip).
// Firebase web config and the App Check debug token are read from .env (or the environment)
// and injected at build time; they are never committed to the repository.
import { build } from "esbuild";
import { readFileSync, existsSync, rmSync, mkdirSync, cpSync, writeFileSync } from "node:fs";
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
const version = JSON.parse(readFileSync("extension/manifest.json", "utf8")).version;
writeFileSync("dist/BUILD.txt", `Cloak ${version} built ${new Date().toISOString()}\n`);
if (process.argv.includes("--zip")) {
  rmSync("cloak.zip", { force: true });
  execFileSync("python3", ["-c",
    "import zipfile,os,sys\nz=zipfile.ZipFile('cloak.zip','w',zipfile.ZIP_DEFLATED)\n" +
    "for r,_,fs in os.walk('dist'):\n  for f in fs:\n    p=os.path.join(r,f); z.write(p, os.path.join('cloak', os.path.relpath(p,'dist')))\nz.close()"]);
  console.log(`built dist/ and cloak.zip (v${version})`);
} else console.log(`built dist/ (v${version})`);
