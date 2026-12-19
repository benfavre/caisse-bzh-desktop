import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { resolveAotDir, resolveWorkerCommand } from "../electron/aot-worker.mjs";
import {
  buildExportDesktopAotArgs,
  findBextRoot as findBextRootAot,
  readPublishConfig,
  resolveDesktopCompiler,
  resolveRuntimeMode,
} from "../scripts/build-aot.mjs";
import {
  buildExportWebAppArgs,
  createBuildProvenance,
  findBextRoot as findBextRootWeb,
  hasExportWebAppSupport,
} from "../scripts/build-web.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("resolveWorkerCommand handles Perry, Bun AOT shared, and Bun AOT standalone manifests", () => {
  assert.deepEqual(
    resolveWorkerCommand({ compiler: "perry", worker: "prism-worker" }, "/opt/aot/prism-worker", {}),
    { command: "/opt/aot/prism-worker", args: [] }
  );

  assert.deepEqual(
    resolveWorkerCommand(null, "/opt/aot/prism-worker.exe", {}),
    { command: "/opt/aot/prism-worker.exe", args: [] }
  );

  assert.deepEqual(
    resolveWorkerCommand(
      { compiler: "bun-aot", runtimeMode: "standalone", worker: "prism-worker" },
      "/opt/aot/prism-worker",
      {}
    ),
    { command: "/opt/aot/prism-worker", args: [] }
  );

  assert.deepEqual(
    resolveWorkerCommand(
      { compiler: "bun-aot", runtimeMode: "shared", worker: "prism-worker.aot" },
      "/opt/aot/prism-worker.aot",
      {}
    ),
    { command: "bun", args: ["--aot-program-file", "/opt/aot/prism-worker.aot"] }
  );

  assert.deepEqual(
    resolveWorkerCommand(
      { compiler: "bun-aot", runtimeMode: "shared", worker: "prism-worker.aot" },
      "/opt/aot/prism-worker.aot",
      { BUN_BIN: "/usr/local/bin/bun-1.5" }
    ),
    { command: "/usr/local/bin/bun-1.5", args: ["--aot-program-file", "/opt/aot/prism-worker.aot"] }
  );

  assert.deepEqual(
    resolveWorkerCommand(
      { compiler: "bun-aot", runtimeMode: "shared", worker: "prism-worker.aot" },
      "/opt/aot/prism-worker.aot",
      { PRISM_BUN_BIN: "/opt/bun/bin/bun", BUN_BIN: "/usr/local/bin/bun" }
    ),
    { command: "/opt/bun/bin/bun", args: ["--aot-program-file", "/opt/aot/prism-worker.aot"] }
  );
});

test("resolveAotDir recognizes both prism-worker and prism-worker.aot while guarding manifest worker names", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "caisse-aot-resolve-"));
  try {
    const perryApp = path.join(dir, "perry-app");
    mkdirSync(path.join(perryApp, "aot"), { recursive: true });
    writeFileSync(path.join(perryApp, "aot", "caisse.json"), '{"id":"caisse"}');
    writeFileSync(path.join(perryApp, "aot", "prism-worker"), "bin");
    const foundPerry = resolveAotDir({ appPath: perryApp, resourcesPath: perryApp, isPackaged: false, platform: "linux" });
    assert.ok(foundPerry);
    assert.equal(path.basename(foundPerry.workerBin), "prism-worker");

    const winApp = path.join(dir, "win-app");
    mkdirSync(path.join(winApp, "aot"), { recursive: true });
    writeFileSync(path.join(winApp, "aot", "caisse.json"), '{"id":"caisse"}');
    writeFileSync(path.join(winApp, "aot", "prism-worker.exe"), "mz");
    const foundWin = resolveAotDir({ appPath: winApp, resourcesPath: winApp, isPackaged: false, platform: "win32" });
    assert.ok(foundWin);
    assert.equal(path.basename(foundWin.workerBin), "prism-worker.exe");

    const bunSharedApp = path.join(dir, "bun-shared-app");
    mkdirSync(path.join(bunSharedApp, "aot"), { recursive: true });
    writeFileSync(path.join(bunSharedApp, "aot", "caisse.json"), '{"id":"caisse"}');
    writeFileSync(path.join(bunSharedApp, "aot", "prism-worker.aot"), "aot-program");
    writeFileSync(
      path.join(bunSharedApp, "aot", "manifest.json"),
      JSON.stringify({ compiler: "bun-aot", runtimeMode: "shared", worker: "prism-worker.aot" })
    );
    const foundBunShared = resolveAotDir({ appPath: bunSharedApp, resourcesPath: bunSharedApp, isPackaged: false, platform: "linux" });
    assert.ok(foundBunShared);
    assert.equal(path.basename(foundBunShared.workerBin), "prism-worker.aot");

    // Path traversal or arbitrary executable in manifest.worker must be ignored
    const unsafeApp = path.join(dir, "unsafe-app");
    mkdirSync(path.join(unsafeApp, "aot"), { recursive: true });
    writeFileSync(path.join(unsafeApp, "aot", "caisse.json"), '{"id":"caisse"}');
    writeFileSync(path.join(unsafeApp, "aot", "evil"), "nope");
    writeFileSync(path.join(unsafeApp, "aot", "manifest.json"), JSON.stringify({ worker: "evil" }));
    assert.equal(resolveAotDir({ appPath: unsafeApp, resourcesPath: unsafeApp, isPackaged: false, platform: "linux" }), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("resolveDesktopCompiler and resolveRuntimeMode handle defaults, CLI flags, env vars, and invalid values", () => {
  assert.equal(resolveDesktopCompiler([], {}), "perry");
  assert.equal(resolveDesktopCompiler([], { PRISM_DESKTOP_COMPILER: "bun-aot" }), "bun-aot");
  assert.equal(resolveDesktopCompiler(["--compiler", "bun-aot"], {}), "bun-aot");
  assert.equal(resolveDesktopCompiler(["--compiler=bun-aot"], {}), "bun-aot");
  assert.equal(resolveDesktopCompiler(["--compiler", "perry"], { PRISM_DESKTOP_COMPILER: "bun-aot" }), "perry");

  assert.throws(() => resolveDesktopCompiler(["--compiler", "llvm"], {}), /Unsupported desktop AOT compiler/);
  assert.throws(() => resolveDesktopCompiler([], { PRISM_DESKTOP_COMPILER: "quickjs" }), /Unsupported desktop AOT compiler/);
  assert.throws(() => resolveDesktopCompiler(["--compiler"], {}), /Missing value for --compiler/);

  assert.equal(resolveRuntimeMode([], {}), undefined);
  assert.equal(resolveRuntimeMode(["--runtime-mode", "shared"], {}), "shared");
  assert.equal(resolveRuntimeMode(["--runtime-mode=standalone"], {}), "standalone");
  assert.equal(resolveRuntimeMode([], { PRISM_DESKTOP_RUNTIME_MODE: "shared" }), "shared");
  assert.throws(() => resolveRuntimeMode(["--runtime-mode", "invalid"], {}), /Unsupported Bun AOT runtime mode/);
});

test("buildExportDesktopAotArgs preserves Perry CLI args and appends Bun AOT flags only when requested", () => {
  assert.deepEqual(
    buildExportDesktopAotArgs({ siteDir: "/site", outDir: "/out", compiler: "perry" }),
    [
      "server/prism/go/cli.ts",
      "/site",
      "export-desktop-aot",
      "--source-register",
      "--merchant",
      "--output",
      "/out",
      "--json",
    ]
  );

  assert.deepEqual(
    buildExportDesktopAotArgs({ siteDir: "/site", outDir: "/out", compiler: "bun-aot" }),
    [
      "server/prism/go/cli.ts",
      "/site",
      "export-desktop-aot",
      "--source-register",
      "--merchant",
      "--output",
      "/out",
      "--json",
      "--compiler",
      "bun-aot",
    ]
  );

  assert.deepEqual(
    buildExportDesktopAotArgs({ siteDir: "/site", outDir: "/out", compiler: "bun-aot", runtimeMode: "shared" }),
    [
      "server/prism/go/cli.ts",
      "/site",
      "export-desktop-aot",
      "--source-register",
      "--merchant",
      "--output",
      "/out",
      "--json",
      "--compiler",
      "bun-aot",
      "--runtime-mode",
      "shared",
    ]
  );
});

test("findBextRoot prioritizes BEXT_ROOT then ../bext-publish-infra in build-aot and build-web", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "caisse-bext-root-"));
  try {
    const desktopDir = path.join(dir, "caisse-bzh-desktop");
    const infraBext = path.join(dir, "bext-publish-infra");
    const overrideBext = path.join(dir, "custom-bext");

    for (const candidate of [infraBext, overrideBext]) {
      mkdirSync(path.join(candidate, "tools/prism-native-adapter/server/prism/go"), { recursive: true });
      mkdirSync(path.join(candidate, "sites/pos-inklura-prism"), { recursive: true });
      writeFileSync(path.join(candidate, "tools/prism-native-adapter/server/prism/go/cli.ts"), "");
      writeFileSync(path.join(candidate, "tools/prism-native-adapter/server/prism/go/build.ts"), "");
    }
    writeFileSync(
      path.join(infraBext, "sites/pos-inklura-prism/prism.publish.json"),
      JSON.stringify({ version: "3.2.39", versionCode: 73, targets: { desktop: { enabled: true } } })
    );

    assert.equal(findBextRootAot({}, desktopDir), infraBext);
    assert.equal(findBextRootWeb({}, desktopDir), infraBext);
    assert.equal(findBextRootAot({ BEXT_ROOT: overrideBext }, desktopDir), overrideBext);
    assert.equal(findBextRootWeb({ BEXT_ROOT: overrideBext }, desktopDir), overrideBext);

    const cfg = readPublishConfig(path.join(infraBext, "sites/pos-inklura-prism"));
    assert.equal(cfg.version, "3.2.39");
    assert.equal(cfg.versionCode, 73);

    assert.equal(hasExportWebAppSupport(infraBext), false);
    writeFileSync(path.join(infraBext, "tools/prism-native-adapter/server/prism/go/web-app.ts"), "");
    assert.equal(hasExportWebAppSupport(infraBext), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("build-web helpers build export-web-app args and stamp provenance SHA-256 hashes", () => {
  assert.deepEqual(
    buildExportWebAppArgs({ siteDir: "/site", outDir: "/web-dist" }),
    [
      "server/prism/go/cli.ts",
      "/site",
      "export-web-app",
      "--source-register",
      "--merchant",
      "--output",
      "/web-dist",
      "--json",
    ]
  );

  const dir = mkdtempSync(path.join(os.tmpdir(), "caisse-web-prov-"));
  try {
    writeFileSync(path.join(dir, "caisse.json"), '{"id":"caisse"}');
    writeFileSync(path.join(dir, "prism-web-worker.js"), "console.log(1);");
    writeFileSync(path.join(dir, "web-bridge.js"), "window.caisse={};");
    const prov = createBuildProvenance({
      bextCommit: "a".repeat(40),
      desktopCommit: "b".repeat(40),
      outDir: dir,
      builtAt: "2026-12-19T17:30:00.000Z",
    });
    assert.equal(prov.bextCommit, "a".repeat(40));
    assert.equal(prov.desktopCommit, "b".repeat(40));
    assert.match(prov.caisseJsonSha256, /^[0-9a-f]{64}$/);
    assert.match(prov.workerSha256, /^[0-9a-f]{64}$/);
    assert.match(prov.bridgeSha256, /^[0-9a-f]{64}$/);
    assert.equal(prov.builtAt, "2026-12-19T17:30:00.000Z");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("scripts/deploy-web-app.sh passes bash -n, is executable, and defaults to dry-run", () => {
  const scriptPath = path.join(root, "scripts/deploy-web-app.sh");
  execFileSync("bash", ["-n", scriptPath], { stdio: "pipe" });
  if (process.platform !== "win32") {
    const mode = statSync(scriptPath).mode & 0o777;
    assert.equal((mode & 0o111) !== 0, true, "deploy-web-app.sh should be executable");
  }

  const out = execFileSync("bash", [scriptPath, "--dry-run"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  assert.match(out, /DRY RUN/);
  assert.match(out, /caisse-app\.service/);
  assert.match(out, /\/caisse\.json/);
  assert.match(out, /\/\.well-known\/assetlinks\.json/);
});
