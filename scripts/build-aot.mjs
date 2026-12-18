#!/usr/bin/env node
// build-aot.mjs — Cross-platform helper (Linux x64, Windows x64, macOS arm64/x64)
// that compiles the Perry 0.5.1665 native worker (prism-worker / prism-worker.exe)
// and extracts caisse.json + register TTF fonts into ./aot/ for packaging.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
    sha256: "08d6ee4f314cd89805e3d445068b4c6a30c7120fb8c289a3eee872cbacc21037",
    dir: "perry-macos-aarch64",
    bin: "perry",
  },
  "darwin-x64": {
    name: "perry-macos-x86_64.tar.gz",
    sha256: "69a4bd0099769a704158a6a5700b34756a871c5722ea9c0225d845a06283e4e6",
    dir: "perry-macos-x86_64",
    bin: "perry",
  },
  "win32-x64": {
    name: "perry-windows-x86_64.zip",
    sha256: "0677ab51c2851ccfb47afcb2b41b0dcdd24e5af0387b44748820931829481298",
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
  const candidates = [
    path.join(targetDir, spec.bin),
    path.join(targetDir, spec.dir, spec.bin),
    path.join(targetDir, "bin", spec.bin),
  ];
  for (const c of candidates) if (existsSync(c)) return c;

  mkdirSync(targetDir, { recursive: true });
  const url = `https://github.com/PerryTS/perry/releases/download/v${PERRY_VERSION}/${spec.name}`;
  console.log(`[build:aot] Downloading Perry ${PERRY_VERSION} (${spec.name})...`);
  let buf;
  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      buf = Buffer.from(await res.arrayBuffer());
      if (spec.sha256) {
        const actual = createHash("sha256").update(buf).digest("hex");
        if (actual !== spec.sha256) throw new Error(`SHA-256 mismatch: ${actual}`);
      }
      lastErr = null;
      break;
    } catch (err) {
      lastErr = err;
      if (attempt < 3) {
        console.warn(`[build:aot] Attempt ${attempt} failed (${err.message}), retrying...`);
        await new Promise((r) => setTimeout(r, 2000 * attempt));
      }
    }
  }
  if (lastErr || !buf) throw new Error(`Failed to download ${url}: ${lastErr?.message || "unknown error"}`);

  const archiveFile = path.join(sdkBase, spec.name);
  writeFileSync(archiveFile, buf);
  if (spec.name.endsWith(".zip")) {
    // Windows 10+/Server 2022+ ships bsdtar (`tar.exe`), avoiding PowerShell Expand-Archive .NET overload bugs.
    execFileSync("tar", ["-xf", archiveFile, "-C", targetDir], { stdio: "inherit" });
  } else {
    execFileSync("tar", ["-xzf", archiveFile, "-C", targetDir], { stdio: "inherit" });
  }
  rmSync(archiveFile, { force: true });
  for (const c of candidates) {
    if (existsSync(c)) {
      if (process.platform !== "win32") chmodSync(c, 0o755);
      return c;
    }
  }
  throw new Error(`Expected Perry binary at ${candidates[0]}`);
}

const bextRoot = findBextRoot();
const perryBin = await ensurePerry();
// The pinned Windows ZIP keeps its MSVC libraries next to perry.exe.
// The linker otherwise searches target/<triple>/release in a Rust checkout.
const windowsRuntime = process.platform === "win32"
  ? process.env.PERRY_RUNTIME_DIR || path.dirname(perryBin)
  : null;
if (windowsRuntime) {
  for (const name of ["perry_runtime.lib", "perry_runtime.lib.gc-effects", "perry_stdlib.lib"]) {
    if (!existsSync(path.join(windowsRuntime, name))) throw new Error('Missing Perry Windows runtime: ' + name);
  }
}
const adapterDir = path.join(bextRoot, "tools/prism-native-adapter");
const siteDir = path.join(bextRoot, "sites/pos-inklura-prism");

rmSync(outDir, { recursive: true, force: true });
console.log(`[build:aot] Compiling caisse.bzh Perry AOT worker into ${outDir}...`);
const bunBin = process.platform === "win32" ? "bun.exe" : "bun";
const intelMac = process.platform === "darwin" && process.arch === "x64";
const env = { ...process.env, PERRY_BIN: perryBin, PERRY_TARGET_CPU: "generic" };
if (windowsRuntime) env.PERRY_RUNTIME_DIR = windowsRuntime;
if (intelMac && PERRY_VERSION === "0.5.1665") {
  // Perry splits additional link arguments on whitespace.
  const scratch = mkdtempSync("/tmp/caisse-unwind-");
  process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));
  const shim = path.join(scratch, "perry-intel-unwind.o");
  execFileSync("xcrun", ["clang", "-arch", "x86_64", "-O2", "-c",
    path.join(root, "scripts/perry-intel-unwind.c"), "-o", shim], { stdio: "inherit" });
  env.PERRY_EXTRA_LINK_ARGS = [env.PERRY_EXTRA_LINK_ARGS, shim].filter(Boolean).join(" ");
}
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
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    maxBuffer: 16 * 1024 * 1024,
  }
);
const result = JSON.parse(stdout.trim());
console.log(`[build:aot] OK: ${result.manifest.worker} (${(result.manifest.workerBytes / 1048576).toFixed(1)} MB, sha256=${result.manifest.workerSha256.slice(0, 12)}..., smoke=${result.manifest.smoke.verified})`);
