// printing.mjs — settings of the till (printer, kiosk, start-up, screen, zoom,
// window) and receipt printing options.
// A named printer can run silently or with confirmation. A missing queue
// always falls back to the system dialog without reusing its custom settings.
import { readFile, writeFile, rename } from "node:fs/promises";
import { cleanLabels } from "./labels.mjs";
import { START_PAGES } from "./security.mjs";

export const DEFAULT_SETTINGS = Object.freeze({
  printer: "",
  labels: Object.freeze(cleanLabels()),
  printerProfiles: Object.freeze([]),
  kiosk: false,
  notifications: false,
  scope: "",
  autostart: false,
  keepAwake: true,
  zoom: 1,
  startPage: "caisse",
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

export function cleanSettings(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const zoom = typeof r.zoom === "number" && Number.isFinite(r.zoom) ? Math.min(3, Math.max(0.5, r.zoom)) : 1;
  return {
    labels: cleanLabels(r.labels),
    printerProfiles: cleanProfiles(r.printerProfiles),
    printer: typeof r.printer === "string" ? r.printer.slice(0, 200) : "",
    kiosk: r.kiosk === true,
    notifications: r.notifications === true,
    scope: typeof r.scope === "string" && /^[a-z0-9_]{1,64}$/.test(r.scope) ? r.scope : "",
    autostart: r.autostart === true,
    keepAwake: r.keepAwake !== false,
    zoom: Math.round(zoom * 100) / 100,
    startPage: START_PAGES.includes(r.startPage) ? r.startPage : "caisse",
    bounds: cleanBounds(r.bounds),
    lastVersion: typeof r.lastVersion === "string" && /^[0-9A-Za-z.+-]{1,40}$/.test(r.lastVersion) ? r.lastVersion : "",
  };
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
