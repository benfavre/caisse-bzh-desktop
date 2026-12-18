// Build NSIS in Linux without executing its 32-bit uninstaller in Wine.
// Use electron-builder's own native extraction path (the macOS fallback).
// Pin the patch to our tested builder and restore the local file on exit.
const { readFileSync, writeFileSync } = require("node:fs");
const { spawnSync } = require("node:child_process");
const target = require.resolve("app-builder-lib/out/targets/nsis/NsisTarget.js");
const source = readFileSync(target, "utf8");
const check = "if ((0, macosVersion_1.isMacOsCatalina)()) {";
if (process.platform !== "linux" || require("app-builder-lib/package.json").version !== "26.15.3" ||
    source.split(check).length !== 2 || !source.includes("UninstallerReader.exec(installerPath, uninstallerPath)"))
  throw new Error("Check the installed NSIS builder before using native uninstaller extraction");
try {
  writeFileSync(target, source.replace(check, 'if (process.platform === "linux" || (0, macosVersion_1.isMacOsCatalina)()) {'));
  const r = spawnSync("npm", ["run", "dist", "--", "--win", "nsis", "--x64"], { stdio: "inherit" });
  if (r.error) throw r.error;
  process.exitCode = r.status ?? 1;
} finally {
  writeFileSync(target, source);
}
