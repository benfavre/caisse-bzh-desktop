// shared-runtime.mjs - Bridge exposing the verified PRISM desktop runtime
// modules synced from benfavre/bext into electron/vendor/prism-runtime/.
// Allows future screens and gradual Electron main-process migrations to
// consume the canonical shared implementations directly via ESM.

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const VENDOR_RUNTIME_DIR = path.join(here, "vendor/prism-runtime");

const require = createRequire(import.meta.url);

export const runtimeManifest = Object.freeze(
  JSON.parse(readFileSync(path.join(VENDOR_RUNTIME_DIR, "manifest.json"), "utf8"))
);

export const settingsStore = require("./vendor/prism-runtime/settings-store.cjs");
export const lanHardware = require("./vendor/prism-runtime/lan-hardware.cjs");
export const updaterRuntime = require("./vendor/prism-runtime/updater.cjs");

export const {
  THEMES,
  AUTO_PRINT_MODES,
  IDLE_LOCK_OPTIONS,
  DEFAULT_SETTINGS,
  cleanSettings,
  loadSettings,
  saveSettings,
  visibleBounds,
  autostartDesktopEntry,
  cashDrawerKickBase64,
  normalizeAzertyBarcode,
  normalizePreferencesSection,
  exportableSettings,
  importableSettings,
  extractCustomerDisplayState,
} = settingsStore;

export const {
  isPrivateIPv4,
  allowedPort,
  portUse,
  targetId,
  TargetStore,
  exchange,
  createHardwareBridge,
} = lanHardware;

export const {
  NIGHT_START,
  NIGHT_END,
  NIGHT_IDLE_SECONDS,
  nightlyInstallDue,
  isNewerVersion,
  UpdateController,
} = updaterRuntime;

export function loadSharedRuntime() {
  return {
    manifest: runtimeManifest,
    settingsStore,
    lanHardware,
    updater: updaterRuntime,
  };
}
