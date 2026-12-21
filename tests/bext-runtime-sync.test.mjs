import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_VENDOR_DIR,
  MANIFEST_FORMAT,
  RUNTIME_FILES,
  verifyVendoredRuntime,
} from "../scripts/sync-bext-runtime.mjs";
import {
  DEFAULT_SETTINGS,
  TargetStore,
  UpdateController,
  allowedPort,
  cleanSettings,
  exportableSettings,
  importableSettings,
  isNewerVersion,
  isPrivateIPv4,
  loadSettings,
  loadSharedRuntime,
  nightlyInstallDue,
  normalizeAzertyBarcode,
  portUse,
  runtimeManifest,
  saveSettings,
} from "../electron/shared-runtime.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("sync-bext-runtime.mjs --check verifies all 5 vendored runtimes offline without bext checkout", () => {
  const stdout = execFileSync(
    process.execPath,
    [path.join(root, "scripts/sync-bext-runtime.mjs"), "--check"],
    {
      cwd: root,
      env: { ...process.env, BEXT_ROOT: "/nonexistent/bext-ci-path" },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }
  );
  assert.match(stdout, /\[bext-runtime\] OK: verified 5 vendored files/);
  assert.equal(runtimeManifest.format, MANIFEST_FORMAT);
  assert.deepEqual(Object.keys(runtimeManifest.files).sort(), [...RUNTIME_FILES].sort());
});

test("verifyVendoredRuntime rejects SHA-256 tampering", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "caisse-bext-rt-tamper-"));
  try {
    cpSync(DEFAULT_VENDOR_DIR, dir, { recursive: true });
    assert.equal(verifyVendoredRuntime(dir).format, MANIFEST_FORMAT);
    writeFileSync(path.join(dir, "updater.cjs"), "'use strict';\nmodule.exports = {};\n", "utf8");
    assert.throws(() => verifyVendoredRuntime(dir), /SHA-256 mismatch for updater\.cjs/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("electron/shared-runtime.mjs loads settings-store, lan-hardware, and updater runtimes cleanly", () => {
  const loaded = loadSharedRuntime();
  assert.equal(loaded.manifest.format, MANIFEST_FORMAT);
  assert.equal(typeof loaded.settingsStore.saveSettings, "function");
  assert.equal(typeof loaded.lanHardware.isPrivateIPv4, "function");
  assert.equal(typeof loaded.updater.isNewerVersion, "function");

  // settings-store.cjs round-trip + sanitization + portable config export/import
  const dir = mkdtempSync(path.join(os.tmpdir(), "caisse-shared-rt-"));
  try {
    const settingsFile = path.join(dir, "settings.json");
    assert.equal(loadSettings(settingsFile).theme, DEFAULT_SETTINGS.theme);

    const saved = saveSettings(settingsFile, {
      theme: "dark",
      zoom: 1.25,
      networkPrinter: { enabled: true, host: "192.168.1.50", port: 9100, width: 80 },
      scanner: { enabled: true, maxIntervalMs: 80, minLength: 4, azertyNormalize: true },
    });
    assert.equal(saved.theme, "dark");
    assert.equal(saved.zoom, 1.25);
    assert.equal(saved.networkPrinter.enabled, true);
    assert.equal(saved.networkPrinter.host, "192.168.1.50");

    const cleanedPublicIp = cleanSettings({
      networkPrinter: { enabled: true, host: "8.8.8.8", port: 9100, width: 80 },
    });
    assert.equal(cleanedPublicIp.networkPrinter.enabled, false);
    assert.equal(cleanedPublicIp.networkPrinter.host, "");

    const exported = exportableSettings("bzh.caisse.desktop", saved);
    const imported = importableSettings("bzh.caisse.desktop", exported);
    assert.equal(imported.theme, "dark");
    assert.equal(imported.networkPrinter.host, "192.168.1.50");
    assert.equal(normalizeAzertyBarcode("&é\"'(-è_çà"), "1234567890");

    // lan-hardware.cjs validation + TargetStore persistence
    assert.equal(isPrivateIPv4("192.168.1.50"), true);
    assert.equal(isPrivateIPv4("10.0.0.12"), true);
    assert.equal(isPrivateIPv4("172.16.4.2"), true);
    assert.equal(isPrivateIPv4("8.8.8.8"), false);
    assert.equal(isPrivateIPv4("192.168.1.255"), false);
    assert.equal(allowedPort(9100), true);
    assert.equal(allowedPort(8888), true);
    assert.equal(allowedPort(22), false);
    assert.match(portUse(9100), /ESC\/POS/);

    const targetsFile = path.join(dir, "targets.json");
    const store = new TargetStore(targetsFile);
    assert.equal(store.has("192.168.1.50", 9100), false);
    store.add("192.168.1.50", 9100);
    assert.equal(store.has("192.168.1.50", 9100), true);

    const reloaded = new TargetStore(targetsFile);
    assert.equal(reloaded.has("192.168.1.50", 9100), true);
    assert.equal(reloaded.forget("192.168.1.50:9100"), true);
    assert.equal(reloaded.has("192.168.1.50", 9100), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  // updater.cjs version comparison + nightly window + controller
  assert.equal(isNewerVersion("2.2.0", "2.1.0"), true);
  assert.equal(isNewerVersion("v2.1.1", "2.1.0"), true);
  assert.equal(isNewerVersion("2.1.0", "2.1.0"), false);
  assert.equal(isNewerVersion("2.0.9", "2.1.0"), false);
  assert.equal(nightlyInstallDue(new Date(2026, 11, 20, 4, 0, 0), 35 * 60), true);
  assert.equal(nightlyInstallDue(new Date(2026, 11, 20, 14, 0, 0), 35 * 60), false);

  const ctrl = new UpdateController(null, { enabled: false, reason: "test-disabled" });
  assert.equal(ctrl.snapshot().phase, "disabled");
  ctrl.dispose();
});

test("vendored prism-dom-style.js exposes __prismDomStyle and normalizes CSS IR properties", () => {
  const src = readFileSync(path.join(DEFAULT_VENDOR_DIR, "prism-dom-style.js"), "utf8");
  const sandbox = { globalThis: {} };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(src, sandbox, { filename: "prism-dom-style.js" });

  const domStyle = sandbox.__prismDomStyle;
  assert.ok(domStyle, "Expected globalThis.__prismDomStyle to be registered");
  assert.equal(typeof domStyle.compilePrismInlineCss, "function");
  assert.equal(typeof domStyle.argbToCssColor, "function");

  const css = domStyle.compilePrismInlineCss(
    {
      "padding-inline": "12px",
      background: "color-mix(in srgb, #3309654f 20%, transparent)",
      "border-width": "2px",
      "border-style": "dashed",
      "border-color": "#ff102a43",
    },
    "div"
  );

  assert.match(css, /padding-inline:12px;/);
  assert.match(css, /background:color-mix\(in srgb, #09654f33 20%, transparent\);/);
  assert.match(css, /border-width:2px;/);
  assert.match(css, /border-style:dashed;/);
  assert.doesNotMatch(css, /border-style:solid;/);
  assert.match(css, /border-color:#102a43ff;/);

  const btnCss = domStyle.compilePrismInlineCss({ "padding-inline": "16px" }, "button");
  assert.match(btnCss, /display:inline-flex;/);
  assert.match(btnCss, /min-height:44px;/);
});

test("electron/aot-app.html loads vendored prism-dom-style.js before aot-renderer.js", () => {
  const html = readFileSync(path.join(root, "electron/aot-app.html"), "utf8");
  const styleIdx = html.indexOf('<script src="./vendor/prism-runtime/prism-dom-style.js"></script>');
  const rendererIdx = html.indexOf('<script src="./aot-renderer.js"></script>');
  assert.ok(styleIdx >= 0, "Expected prism-dom-style.js script tag in electron/aot-app.html");
  assert.ok(rendererIdx > styleIdx, "Expected prism-dom-style.js to load before aot-renderer.js");
});
