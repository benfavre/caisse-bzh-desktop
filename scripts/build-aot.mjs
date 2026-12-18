#!/usr/bin/env node
// build-aot.mjs — Cross-platform helper (Linux x64, Windows x64, macOS arm64/x64)
// that compiles the Perry 0.5.1665 native worker (prism-worker / prism-worker.exe)
// and extracts caisse.json + register TTF fonts into ./aot/ for packaging.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PERRY_VERSION = "0.5.1665";
const PERRY_ARCHIVES = {
  "linux-x64": {
    name: "perry-linux-x86_64.tar.gz",
    sha256: "df721129f7ebe3b022923af0761f97a39e63321fd8eee425169f9008df02202f",
    dir: "perry-linux-x86_64",
    bin: "perry",
  },
  "darwin-arm64": {
    name: "perry-macos-aarch64.tar.gz",
    dir: "perry-macos-aarch64",
    bin: "perry",
  },
  "darwin-x64": {
    name: "perry-macos-x86_64.tar.gz",
    dir: "perry-macos-x86_64",
    bin: "perry",
  },
  "win32-x64": {
    name: "perry-windows-x86_64.zip",
    dir: "perry-windows-x86_64",
    bin: "perry.exe",
  },
};

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "aot");

function findBextRoot() {
  const candidates = [
    process.env.BEXT_ROOT,
    path.resolve(root, "../bext-caisse-parity"),
    path.resolve(root, "../bext"),
  ].filter(Boolean);
  for (const c of candidates) {
    if (existsSync(path.join(c, "tools/prism-native-adapter/server/prism/go/cli.ts")) &&
        existsSync(path.join(c, "sites/pos-inklura-prism"))) {
      return c;
    }
  }
  throw new Error("BEXT_ROOT not found. Set BEXT_ROOT to a benfavre/bext checkout.");
}

async function ensurePerry() {
  if (process.env.PERRY_BIN && existsSync(process.env.PERRY_BIN)) return process.env.PERRY_BIN;
  const key = `${process.platform}-${process.arch}`;
  const spec = PERRY_ARCHIVES[key];
  if (!spec) throw new Error(`Unsupported Perry host target: ${key}`);
  const sdkBase = path.join(os.homedir(), ".local/share/bext/prism-sdk/perry", PERRY_VERSION);
  const targetDir = path.join(sdkBase, spec.dir);
  const binPath = path.join(targetDir, spec.bin);
  if (existsSync(binPath)) return binPath;

  mkdirSync(targetDir, { recursive: true });
  const url = `https://github.com/PerryTS/perry/releases/download/v${PERRY_VERSION}/${spec.name}`;
  console.log(`[build:aot] Downloading Perry ${PERRY_VERSION} (${spec.name})...`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to download ${url}: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (spec.sha256) {
    const actual = createHash("sha256").update(buf).digest("hex");
    if (actual !== spec.sha256) throw new Error(`SHA-256 mismatch for ${spec.name}: ${actual}`);
  }
  const archiveFile = path.join(sdkBase, spec.name);
  writeFileSync(archiveFile, buf);
  if (spec.name.endsWith(".zip")) {
    execFileSync("powershell", ["-NoProfile", "-Command", `Expand-Archive -Force -Path '${archiveFile}' -DestinationPath '${targetDir}'`], { stdio: "inherit" });
  } else {
    execFileSync("tar", ["-xzf", archiveFile, "-C", targetDir], { stdio: "inherit" });
  }
  rmSync(archiveFile, { force: true });
  if (!existsSync(binPath)) throw new Error(`Expected Perry binary at ${binPath}`);
  return binPath;
}

const bextRoot = findBextRoot();
const perryBin = await ensurePerry();
const adapterDir = path.join(bextRoot, "tools/prism-native-adapter");
const siteDir = path.join(bextRoot, "sites/pos-inklura-prism");

rmSync(outDir, { recursive: true, force: true });
console.log(`[build:aot] Compiling caisse.bzh Perry AOT worker into ${outDir}...`);
const bunBin = process.platform === "win32" ? "bun.exe" : "bun";
const stdout = execFileSync(
  bunBin,
  [
    "server/prism/go/cli.ts",
    siteDir,
    "export-desktop-aot",
    "--source-register",
    "--merchant",
    "--output",
    outDir,
    "--json",
  ],
  {
    cwd: adapterDir,
    env: { ...process.env, PERRY_BIN: perryBin },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    maxBuffer: 16 * 1024 * 1024,
  }
);
const result = JSON.parse(stdout.trim());
console.log(`[build:aot] OK: ${result.manifest.worker} (${(result.manifest.workerBytes / 1048576).toFixed(1)} MB, sha256=${result.manifest.workerSha256.slice(0, 12)}..., smoke=${result.manifest.smoke.verified})`);
