// security.mjs — which URLs may load INSIDE the caisse.bzh window.
// The window is a thin shell around https://caisse.bzh; its SSO pages live on
// auth.1clic.pro. Anything else opens in the system browser (https / mailto / tel only).

export const APP_ORIGIN = "https://caisse.bzh";
export const START_URL = APP_ORIGIN + "/app/pos";

const IN_APP_HOSTS = new Set(["caisse.bzh", "www.caisse.bzh", "auth.1clic.pro"]);

function parse(value) {
  try {
    return new URL(String(value));
  } catch {
    return null;
  }
}

// Navigation allowed inside the app window.
export function isInAppUrl(value) {
  const u = parse(value);
  return !!u && u.protocol === "https:" && !u.username && !u.password && (!u.port || u.port === "443") && IN_APP_HOSTS.has(u.hostname);
}

// A caisse.bzh page (IPC bridge callers must be one of these).
export function isAppPage(value) {
  const u = parse(value);
  return !!u && u.protocol === "https:" && (u.hostname === "caisse.bzh" || u.hostname === "www.caisse.bzh") && !u.port && !u.username && !u.password;
}

// A work page of the app (/app and below): the only callers of the raw TCP
// bridge (1.4.0), like the Android application. Public pages of caisse.bzh
// (home, prices, the online ticket shop) never reach the devices.
export function isAppWorkPage(value) {
  const u = parse(value);
  return !!u && isAppPage(u.href) && (u.pathname === "/app" || u.pathname.startsWith("/app/"));
}

// Safe URL to hand to the OS (default browser / mail client), or null.
export function externalUrl(value) {
  const u = parse(value);
  if (!u || u.username || u.password) return null;
  return ["https:", "mailto:", "tel:"].includes(u.protocol) ? u.href : null;
}

// Web permissions granted to caisse.bzh pages: copying a link or a code (the
// « Copier » buttons), the page's own fullscreen button and, from 1.4.0, the
// devices of the till: USB, serial and HID ports (each one still chosen by the
// operator in the browser's chooser) and the CAMERA, video only, for the till
// pages under /app/pos/ (ticket and article scanning). Microphone, location,
// notifications and everything else stay refused.
const ALLOWED_PERMISSIONS = new Set(["clipboard-sanitized-write", "fullscreen"]);
const DEVICE_PERMISSIONS = new Set(["serial", "usb", "hid"]);
export function isTillPage(value) {
  const u = parse(value);
  return !!u && isAppPage(u.href) && /^\/app\/(?:s\/[a-z0-9_]{1,64}\/)?pos(?:\/|$)/.test(u.pathname);
}
// details: what Electron passes to the request handler ({ mediaTypes, requestingUrl }).
export function permissionAllowed(permission, origin, details) {
  if (ALLOWED_PERMISSIONS.has(permission) || DEVICE_PERMISSIONS.has(permission)) return isAppPage(origin);
  if (permission === "media") {
    // request: details.mediaTypes ["video"]; check: details.mediaType "video"
    const types = details && Array.isArray(details.mediaTypes) ? details.mediaTypes : details && details.mediaType ? [details.mediaType] : null;
    const url = (details && (details.requestingUrl || details.securityOrigin)) || origin;
    return !!types && types.length === 1 && types[0] === "video" && isTillPage(url);
  }
  return false;
}
// A device the page may use without asking again (setDevicePermissionHandler).
export function devicePermissionAllowed(deviceType, origin) {
  return DEVICE_PERMISSIONS.has(deviceType) && isAppPage(origin);
}

export function isLabelPage(value) {
  return isTillPage(value) && /^\/app\/(?:s\/[a-z0-9_]{1,64}\/)?pos\/stock\/etiquettes\/?$/.test(new URL(value).pathname);
}

// Shortcuts of the app menu → in-app paths.
export const SHORTCUTS = {
  caisse: "/app/pos",
  cuisine: "/app/pos/kitchen",
  tableau: "/app",
  fiscal: "/app/fiscal",
  controle: "/app/pos/scan",
  peripheriques: "/app/pos/peripheriques",
  tpe: "/app/pos/peripheriques/paiements",
  labels: "/app/pos/stock/etiquettes",
  labelHardware: "/app/pos/peripheriques/autres",
  aide: "/aide",
};
export function shortcutUrl(name) {
  const p = SHORTCUTS[name];
  return p ? APP_ORIGIN + p : null;
}

// Page a till opens on (a kitchen screen opens on Cuisine).
// R2: "controle" opens the ticket scanner, for a computer kept at a museum
// entrance (a USB scanner or the camera).
export const START_PAGES = ["caisse", "cuisine", "tableau", "controle"];
export function startUrl(name) {
  return START_PAGES.includes(name) ? shortcutUrl(name) : START_URL;
}

// Retain only the shop slug. Never write URLs, login data or context tokens
// to the settings file. The service worker verifies each cached shop shell.
export function shopScope(url) {
  const u = parse(url);
  if (!u || !isAppWorkPage(url) || u.origin !== APP_ORIGIN) return "";
  return /^\/app\/s\/([a-z0-9_]{1,64})(?:\/|$)/.exec(u.pathname)?.[1] || "";
}

export function workstationUrl(name, scope) {
  const target = shortcutUrl(name);
  if (!target || typeof scope !== "string" || !/^[a-z0-9_]{1,64}$/.test(scope)) return target;
  return target.replace(APP_ORIGIN + "/app", APP_ORIGIN + "/app/s/" + scope);
}

export function allowNotification(enabled, page, requester, mainFrame) {
  return enabled === true && mainFrame === true && isAppWorkPage(page) &&
    isAppPage(requester) && new URL(page).origin === new URL(requester).origin;
}
