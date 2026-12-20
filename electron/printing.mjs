// printing.mjs — settings of the till (printer, kiosk, start-up, screen, zoom,
// window) and receipt printing options.
// A named printer can run silently or with confirmation. A missing queue
// always falls back to the system dialog without reusing its custom settings.
import { readFile, writeFile, rename } from "node:fs/promises";
import { cleanLabels } from "./labels.mjs";
import { START_PAGES } from "./security.mjs";
import { isPrivateIPv4, allowedPort } from "./hardware.mjs";

export const THEMES = Object.freeze(["light", "dark", "system"]);
export const AUTO_PRINT_MODES = Object.freeze(["auto", "ask", "manual"]);
export const IDLE_LOCK_OPTIONS = Object.freeze([0, 2, 5, 15, 30]);
export const TILL_START_PAGES = Object.freeze([...START_PAGES, "ventes", "catalogue", "clients", "stats"]);

export const DEFAULT_NETWORK_PRINTER = Object.freeze({
  enabled: false,
  host: "",
  port: 9100,
  width: 80,
});

export const DEFAULT_CASH_DRAWER = Object.freeze({
  enabled: false,
  autoOpenOnCash: true,
  pin: 0,
});

export const DEFAULT_SCANNER = Object.freeze({
  enabled: true,
  maxIntervalMs: 90,
  minLength: 4,
  azertyNormalize: true,
});

export const DEFAULT_AUDIO = Object.freeze({
  enabled: true,
  volume: 0.35,
});

export const DEFAULT_CUSTOMER_DISPLAY = Object.freeze({
  enabled: false,
  displayIndex: 1,
});

export const DEFAULT_SETTINGS = Object.freeze({
  printer: "",
  labels: Object.freeze(cleanLabels()),
  printerProfiles: Object.freeze([]),
  kiosk: false,
  kioskTouchEscape: true,
  trayEnabled: true,
  notifications: false,
  scope: "",
  autostart: false,
  keepAwake: true,
  zoom: 1,
  startPage: "caisse",
  theme: "light",
  receiptAutoPrint: "auto",
  idleLockMinutes: 0,
  networkPrinter: DEFAULT_NETWORK_PRINTER,
  cashDrawer: DEFAULT_CASH_DRAWER,
  scanner: DEFAULT_SCANNER,
  audio: DEFAULT_AUDIO,
  customerDisplay: DEFAULT_CUSTOMER_DISPLAY,
  bounds: null,
  lastVersion: "",
});

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : null);

function cleanBounds(b) {
  if (!b || typeof b !== "object") return null;
  const x = num(b.x), y = num(b.y), width = num(b.width), height = num(b.height);
  if (x === null || y === null || width === null || height === null) return null;
  if (width < 400 || height < 300 || width > 10000 || height > 10000) return null;
  return { x, y, width, height, maximized: b.maximized === true };
}

function cleanNetworkPrinter(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const host = typeof r.host === "string" && isPrivateIPv4(r.host.trim()) ? r.host.trim() : "";
  const portNum = typeof r.port === "number" ? Math.floor(r.port) : Number.parseInt(String(r.port ?? ""), 10);
  const port = allowedPort(portNum) ? portNum : 9100;
  const width = r.width === 58 || r.width === "58" ? 58 : 80;
  return { enabled: r.enabled === true && !!host, host, port, width };
}

function cleanCashDrawer(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  return {
    enabled: r.enabled === true,
    autoOpenOnCash: r.autoOpenOnCash !== false,
    pin: r.pin === 1 || r.pin === "1" ? 1 : 0,
  };
}

function cleanScanner(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const ms = typeof r.maxIntervalMs === "number" && Number.isFinite(r.maxIntervalMs)
    ? Math.max(30, Math.min(250, Math.round(r.maxIntervalMs))) : 90;
  const minLen = typeof r.minLength === "number" && Number.isFinite(r.minLength)
    ? Math.max(3, Math.min(20, Math.round(r.minLength))) : 4;
  return {
    enabled: r.enabled !== false,
    maxIntervalMs: ms,
    minLength: minLen,
    azertyNormalize: r.azertyNormalize !== false,
  };
}

function cleanAudio(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const vol = typeof r.volume === "number" && Number.isFinite(r.volume)
    ? Math.round(Math.max(0, Math.min(1, r.volume)) * 100) / 100 : 0.35;
  return { enabled: r.enabled !== false, volume: vol };
}

function cleanCustomerDisplay(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const idx = typeof r.displayIndex === "number" && Number.isInteger(r.displayIndex) && r.displayIndex >= 0 && r.displayIndex <= 8
    ? r.displayIndex : 1;
  return { enabled: r.enabled === true, displayIndex: idx };
}

export function cleanSettings(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const zoom = typeof r.zoom === "number" && Number.isFinite(r.zoom) ? Math.min(3, Math.max(0.5, r.zoom)) : 1;
  const idleLock = IDLE_LOCK_OPTIONS.includes(r.idleLockMinutes) ? r.idleLockMinutes : 0;
  return {
    labels: cleanLabels(r.labels),
    printerProfiles: cleanProfiles(r.printerProfiles),
    printer: typeof r.printer === "string" ? r.printer.slice(0, 200) : "",
    kiosk: r.kiosk === true,
    kioskTouchEscape: r.kioskTouchEscape !== false,
    trayEnabled: r.trayEnabled !== false,
    notifications: r.notifications === true,
    scope: typeof r.scope === "string" && /^[a-z0-9_]{1,64}$/.test(r.scope) ? r.scope : "",
    autostart: r.autostart === true,
    keepAwake: r.keepAwake !== false,
    zoom: Math.round(zoom * 100) / 100,
    startPage: TILL_START_PAGES.includes(r.startPage) ? r.startPage : "caisse",
    theme: THEMES.includes(r.theme) ? r.theme : "light",
    receiptAutoPrint: AUTO_PRINT_MODES.includes(r.receiptAutoPrint) ? r.receiptAutoPrint : "auto",
    idleLockMinutes: idleLock,
    networkPrinter: cleanNetworkPrinter(r.networkPrinter),
    cashDrawer: cleanCashDrawer(r.cashDrawer),
    scanner: cleanScanner(r.scanner),
    audio: cleanAudio(r.audio),
    customerDisplay: cleanCustomerDisplay(r.customerDisplay),
    bounds: cleanBounds(r.bounds),
    lastVersion: typeof r.lastVersion === "string" && /^[0-9A-Za-z.+-]{1,40}$/.test(r.lastVersion) ? r.lastVersion : "",
  };
}

// ESC/POS cash drawer kick pulse: ESC p m t1 t2 (pin 0 or 1, 50ms on, 500ms off)
export function cashDrawerKickBase64(pin = 0) {
  const p = pin === 1 ? 1 : 0;
  return Buffer.from([0x1b, 0x70, p, 0x19, 0xfa]).toString("base64");
}

// French AZERTY top-row unshifted characters sent by HID USB barcode scanners
// when CapsLock or OS keyboard layout drifts from US QWERTY.
const AZERTY_DIGIT_MAP = Object.freeze({
  "&": "1",
  "é": "2",
  "\"": "3",
  "'": "4",
  "(": "5",
  "-": "6",
  "è": "7",
  "_": "8",
  "ç": "9",
  "à": "0",
});

export function normalizeAzertyBarcode(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  // Only convert when the token looks like an unshifted AZERTY numeric scan
  // (contains digits or AZERTY top-row symbols, no ordinary letters).
  if (!/^[0-9&é"'(\-è_çà]+$/.test(s)) return s;
  let out = "";
  for (const ch of s) out += AZERTY_DIGIT_MAP[ch] ?? ch;
  return out;
}

const VALID_PREFERENCE_SECTIONS = new Set(["general", "printing", "labels", "devices", "shortcuts", "system"]);

export function normalizePreferencesSection(section) {
  const s = String(section || "").trim().toLowerCase();
  if (VALID_PREFERENCE_SECTIONS.has(s)) return s;
  if (s === "printers" || s === "printer" || s === "netprint" || s === "drawer") return "printing";
  if (s === "tpe" || s === "scanner") return "devices";
  if (s === "diagnostics" || s === "updates") return "system";
  return "general";
}

// Exportable till configuration for cloning across multiple registers (zero secrets, zero window bounds).
export function exportableSettings(settings) {
  const clean = cleanSettings(settings);
  const { bounds: _b, scope: _s, lastVersion: _v, ...portable } = clean;
  return {
    format: "caisse-bzh-till-config-1",
    exportedAt: new Date().toISOString(),
    settings: portable,
  };
}

export function importableSettings(raw) {
  const obj = typeof raw === "string" ? JSON.parse(raw) : raw;
  if (!obj || typeof obj !== "object" || obj.format !== "caisse-bzh-till-config-1" || !obj.settings || typeof obj.settings !== "object") {
    throw new Error("Invalid till configuration file");
  }
  const clean = cleanSettings(obj.settings);
  const { bounds: _b, scope: _s, lastVersion: _v, ...portable } = clean;
  return portable;
}

export async function loadSettings(file) {
  try {
    return cleanSettings(JSON.parse(await readFile(file, "utf8")));
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

// Atomic write (temp file + rename) so a crash never leaves a corrupt file.
export async function saveSettings(file, settings) {
  const clean = cleanSettings(settings);
  await writeFile(file + ".tmp", JSON.stringify(clean, null, 2));
  await rename(file + ".tmp", file);
  return clean;
}

// The empty name is the system print dialog. Never carry the previous
// printer's paper or copy count over to a different queue.
const choices = {
  paper: ["auto", "driver", "58", "80", "A4"],
  length: [250, 200, 300, 500],
  copies: [1, 2, 3],
  margins: ["auto", "none", "printableArea", "default"],
  color: ["auto", "mono", "color"],
  background: [true, false],
  confirm: [false, true],
};

function cleanProfile(name, source) {
  const profile = { name };
  for (const [key, values] of Object.entries(choices))
    profile[key] = values.includes(source?.[key]) ? source[key] : values[0];
  return profile;
}

function cleanProfiles(profiles) {
  if (!Array.isArray(profiles)) return [];
  const unique = new Map();
  for (const item of profiles.slice(0, 64)) {
    if (typeof item?.name === "string" && item.name.length <= 200)
      unique.set(item.name, cleanProfile(item.name, item));
  }
  return [...unique.values()];
}

export function printProfile(settings) {
  const name = settings.printer || "";
  return cleanProfile(name, settings.printerProfiles?.find(item => item.name === name));
}

export function changePrintProfile(settings, { name, key, value }) {
  if (name !== settings.printer) throw new Error("Printer changed");
  const others = (settings.printerProfiles || []).filter(item => item.name !== name);
  // Resetting paper settings must never turn off an explicit confirmation.
  if (key === "reset") return printProfile(settings).confirm
    ? [cleanProfile(name, { confirm: true }), ...others] : others;
  if (!Object.hasOwn(choices, key) || !choices[key].includes(value)) throw new Error("Invalid print setting");
  return [{ ...printProfile(settings), [key]: value }, ...others].slice(0, 64);
}

export function printOptions(settings, printers = [], { demo = false } = {}) {
  const profile = printProfile(settings);
  const named = !!profile.name;
  if (named && !printers.some(p => p?.name === profile.name))
    return { silent: false, printBackground: true };

  const options = { silent: named && !profile.confirm, printBackground: profile.background };
  if (named) options.deviceName = profile.name;
  if (!demo && profile.copies > 1) options.copies = profile.copies;
  if (profile.color !== "auto") options.color = profile.color === "color";
  const roll = profile.paper === "58" || profile.paper === "80";
  if (roll) {
    // Electron's native print API takes microns, not the inches used for PDFs.
    options.pageSize = { width: Number(profile.paper) * 1000, height: profile.length * 1000 };
  } else if (profile.paper === "A4") options.pageSize = "A4";
  else if (profile.paper === "driver") options.usePrinterDefaultPageSize = true;
  if (profile.margins !== "auto") options.margins = { marginType: profile.margins };
  else if (roll || (named && profile.paper === "auto")) options.margins = { marginType: "none" };
  return options;
}

export function demoPdfOptions(profile) {
  const roll = ["58", "80"].includes(profile.paper);
  const options = { printBackground: profile.background, pageSize: profile.paper === "A4" ? "A4" :
    { width: (roll ? Number(profile.paper) : 80) / 25.4, height: (roll ? profile.length : 250) / 25.4 } };
  // No physical printer is involved. Keep the demo's own internal padding.
  options.margins = { top: 0, bottom: 0, left: 0, right: 0 };
  return options;
}

// Saved window bounds are reused only if they still overlap a connected screen
// (a till moved from a 2-screen setup must not open off-screen).
export function visibleBounds(bounds, workAreas = []) {
  if (!bounds) return null;
  const overlaps = workAreas.some((a) => {
    const w = Math.min(bounds.x + bounds.width, a.x + a.width) - Math.max(bounds.x, a.x);
    const h = Math.min(bounds.y + bounds.height, a.y + a.height) - Math.max(bounds.y, a.y);
    return w >= 200 && h >= 150;
  });
  return overlaps ? bounds : null;
}

// Linux autostart entry (XDG). Windows/macOS use app.setLoginItemSettings.
export function autostartDesktopEntry(execPath) {
  const exec = '"' + String(execPath).replace(/(["`$\\])/g, "\\$1") + '"';
  return [
    "[Desktop Entry]",
    "Type=Application",
    "Name=caisse.bzh",
    "Comment=La caisse qui suit tout votre service",
    "Exec=" + exec,
    "X-GNOME-Autostart-enabled=true",
    "Terminal=false",
    "",
  ].join("\n");
}
