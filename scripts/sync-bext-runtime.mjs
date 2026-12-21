#!/usr/bin/env node
// sync-bext-runtime.mjs - Syncs the 5 canonical PRISM desktop runtime modules
// from a local benfavre/bext checkout into electron/vendor/prism-runtime/
// and writes a SHA-256 verified manifest.json.
//
// Usage:
//   node scripts/sync-bext-runtime.mjs          # sync from bext + verify
//   node scripts/sync-bext-runtime.mjs --check  # verify vendored files offline (CI-safe)

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findBextRoot } from "./build-aot.mjs";

export const MANIFEST_FORMAT = "bext-desktop-runtime-1";
export const RUNTIME_FILES = Object.freeze([
  "prism-dom-style.js",
  "prism-dom-renderer.js",
  "settings-store.cjs",
  "lan-hardware.cjs",
  "updater.cjs",
]);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DEFAULT_VENDOR_DIR = path.join(root, "electron/vendor/prism-runtime");

function sha256Buffer(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function readGitHeadCommit(repoDir) {
  try {
    const sha = execFileSync("git", ["-C", repoDir, "rev-parse", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return /^[0-9a-f]{40}$/i.test(sha) ? sha : null;
  } catch {
    return null;
  }
}

function checkJsSyntax(filePath) {
  execFileSync(process.execPath, ["--check", filePath], {
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function extractFromBext(bextRoot) {
  const bunBin = process.platform === "win32" ? "bun.exe" : "bun";
  const goDir = path.join(bextRoot, "tools/prism-native-adapter/server/prism/go");
  const script = `
import path from "node:path";
import { pathToFileURL } from "node:url";

const goDir = process.argv[1];
const load = (rel) => import(pathToFileURL(path.join(goDir, rel)).href);

const domStyle = await load("dom-style.ts");
const domRenderer = await load("dom-renderer.ts");
const desktopRuntime = await load("desktop-shell/runtime.ts");
const desktopUpdater = await load("desktop-shell/updater.ts");

const resolveText = (mod, fnName, constName) => {
  if (typeof mod[fnName] === "function") return String(mod[fnName]());
  if (typeof mod[constName] === "string") return mod[constName];
  throw new Error("Missing export " + fnName + " / " + constName);
};

const out = {
  "prism-dom-style.js": resolveText(domStyle, "buildPrismDomStyleJs", "PRISM_DOM_STYLE_RUNTIME_JS"),
  "prism-dom-renderer.js": resolveText(domRenderer, "buildPrismDomRendererJs", "PRISM_DOM_RENDERER_RUNTIME_JS"),
  "settings-store.cjs": resolveText(desktopRuntime, "buildSettingsStoreCjs", "SETTINGS_STORE_CJS"),
  "lan-hardware.cjs": resolveText(desktopRuntime, "buildLanHardwareCjs", "LAN_HARDWARE_CJS"),
  "updater.cjs": resolveText(desktopUpdater, "buildUpdaterCjs", "UPDATER_CJS"),
};

process.stdout.write(JSON.stringify(out));
`;

  const stdout = execFileSync(bunBin, ["-e", script, goDir], {
    cwd: bextRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    maxBuffer: 16 * 1024 * 1024,
  });
  return JSON.parse(stdout);
}

export function syncBextRuntime({ env = process.env, baseDir = root, vendorDir = DEFAULT_VENDOR_DIR } = {}) {
  const bextRoot = findBextRoot(env, baseDir);
  const extracted = extractFromBext(bextRoot);
  const bextGitSha = readGitHeadCommit(bextRoot);

  mkdirSync(vendorDir, { recursive: true });
  const files = {};

  for (const name of RUNTIME_FILES) {
    const raw = extracted[name];
    if (typeof raw !== "string" || raw.trim().length === 0) {
      throw new Error(`Empty runtime source extracted for ${name}`);
    }
    const normalized = raw.endsWith("\n") ? raw : raw + "\n";
    const dest = path.join(vendorDir, name);
    writeFileSync(dest, normalized, "utf8");
    checkJsSyntax(dest);
    files[name] = sha256Buffer(Buffer.from(normalized, "utf8"));
  }

  const manifest = {
    format: MANIFEST_FORMAT,
    bextGitSha,
    files,
  };
  writeFileSync(path.join(vendorDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8");
  return { bextRoot, vendorDir, manifest };
}

export function verifyVendoredRuntime(vendorDir = DEFAULT_VENDOR_DIR) {
  const manifestPath = path.join(vendorDir, "manifest.json");
  if (!existsSync(manifestPath)) {
    throw new Error(`Missing manifest: ${manifestPath}`);
  }
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (!manifest || manifest.format !== MANIFEST_FORMAT) {
    throw new Error(`Invalid manifest format: expected "${MANIFEST_FORMAT}", got "${manifest?.format}"`);
  }
  if (!manifest.files || typeof manifest.files !== "object") {
    throw new Error("Manifest is missing files map");
  }

  const manifestKeys = Object.keys(manifest.files);
  for (const name of RUNTIME_FILES) {
    const expectedHash = manifest.files[name];
    if (typeof expectedHash !== "string" || !/^[0-9a-f]{64}$/.test(expectedHash)) {
      throw new Error(`Invalid or missing SHA-256 in manifest for ${name}`);
    }
    const filePath = path.join(vendorDir, name);
    if (!existsSync(filePath)) {
      throw new Error(`Missing vendored runtime file: ${filePath}`);
    }
    const actualHash = sha256Buffer(readFileSync(filePath));
    if (actualHash !== expectedHash) {
      throw new Error(`SHA-256 mismatch for ${name}: expected ${expectedHash}, got ${actualHash}`);
    }
    checkJsSyntax(filePath);
  }

  const extra = manifestKeys.filter((k) => !RUNTIME_FILES.includes(k));
  if (extra.length > 0) {
    throw new Error(`Unexpected files in manifest.json: ${extra.join(", ")}`);
  }

  return manifest;
}

function main() {
  const argv = process.argv.slice(2);
  const checkOnly = argv.includes("--check");

  if (checkOnly) {
    const manifest = verifyVendoredRuntime(DEFAULT_VENDOR_DIR);
    console.log(
      `[bext-runtime] OK: verified ${RUNTIME_FILES.length} vendored files ` +
      `(format=${manifest.format}, bextGitSha=${manifest.bextGitSha ? manifest.bextGitSha.slice(0, 12) : "n/a"})`
    );
    return;
  }

  const { bextRoot, manifest } = syncBextRuntime();
  verifyVendoredRuntime(DEFAULT_VENDOR_DIR);
  console.log(
    `[bext-runtime] Synced ${RUNTIME_FILES.length} files from ${bextRoot} ` +
    `(bextGitSha=${manifest.bextGitSha ? manifest.bextGitSha.slice(0, 12) : "n/a"})`
  );
  for (const name of RUNTIME_FILES) {
    console.log(`  - ${name}: ${manifest.files[name]}`);
  }
}

const isMain = Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main();
}
