// Run with electron tests/workstation-smoke.mjs. No production session or printer.
// Two launches with a throwaway profile exercise the actual preload and menus.
import { UpdateController } from "../electron/updater.mjs";
import { app, dialog, Menu, session } from "electron";
import { once } from "node:events";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";

const root = fileURLToPath(new URL("../", import.meta.url));
const profile = process.env.SMOKE_PROFILE || mkdtempSync(path.join(tmpdir(), "caisse-smoke-"));
app.setPath("userData", profile);
app.setAppPath(root);
app.setVersion(JSON.parse(readFileSync(path.join(root, "package.json"))).version);
const restart = process.argv.includes("--restart");
const till = "https://caisse.bzh/app/s/test1/pos";
const worker = process.env.SMOKE_WORKER && readFileSync(process.env.SMOKE_WORKER, "utf8");
app.whenReady().then(() => {
  session.defaultSession.protocol.handle("https", request => {
    const url = new URL(request.url);
    if (url.origin !== "https://caisse.bzh") return Response.error();
    if (worker && url.pathname === "/sw.js") return new Response(worker, { headers: { "content-type": "application/javascript" } });
    if (worker && restart && request.url === till) return Response.error();
    return new Response('<!doctype html><meta name="pos-verified-context" content="test1" data-pos-shop="shop_test1"><title>Test</title><p>Caisse</p>', {
      status: url.pathname.startsWith("/app/") ? 200 : 403,
      headers: { "content-type": "text/html" }
    });
  });
});
const deadline = setTimeout(() => { console.error("Timeout"); app.exit(1); }, 20000);
const first = once(app, "browser-window-created");
async function smoke() {
  // Simulate a packaged build with a current release. Never call a live updater.
  const results = [];
  const originalDialog = dialog.showMessageBox;
  dialog.showMessageBox = async (_window, options) => { results.push(options); return { response: 0 }; };
  UpdateController.prototype.start = function () {
    this.enabled = true;
    this.updater.checkForUpdates = async () => this.updater.emit("update-not-available");
    this.set({ phase: "current", message: "" });
  };
  await import("../electron/main.mjs");
  const [, win] = await first;
  const wc = win.webContents;
  await once(wc, "did-finish-load");

  assert.equal(wc.getURL(), restart ? till : "https://caisse.bzh/app/pos");
  if (!restart) await win.loadURL(till);
  const api = js => wc.executeJavaScript(js);
  if (worker && !restart) {
    await api('navigator.serviceWorker.register("/sw.js").then(() => navigator.serviceWorker.ready).then(() => true)');
    const reload = once(wc, "did-finish-load");
    wc.reload();
    await reload;
    for (let i=0; i<80 && !await api("caches.match(location.href).then(Boolean)"); i++) await delay(50);
    assert.ok(await api("caches.match(location.href).then(Boolean)"), "service worker cached the scoped till");
  }
  if (worker && restart) {
    assert.equal(await api("document.title"), "Test");
    assert.ok(await api("!!navigator.serviceWorker.controller"));
    console.log("OK service worker returned cached shop with network disabled for the register");
  }
  const menu = (section, label) => Menu.getApplicationMenu()?.items.find(i => i.label === section)?.submenu.items.find(i => i.label.startsWith(label));
  for (let i=0; i<100 && !menu("Poste", "Notifications"); i++) await delay(50);
  for (const section of ["caisse.bzh", "Aide"]) {
    const item = menu(section, "Rechercher des mises à jour");
    assert.ok(item?.enabled, section);
    item.click(item, win, {});
    for (let i=0; i<100 && !results.length; i++) await delay(20);
    const result = results.shift();
    assert.equal(result?.message, "caisse.bzh est à jour");
    assert.ok(result.detail.includes(app.getVersion()));
    assert.equal(wc.getURL(), till);
  }
  dialog.showMessageBox = originalDialog;
  console.log("OK manual update checks from both native menus");
  assert.equal(await api("typeof window.caisseDesktop.hw.spoolRaw"), "function");
  assert.equal(await api("typeof window.caisseLedger.append"), "function");
  assert.equal(await api("typeof require"), "undefined");
  const state = { pending: 2, openTickets: 0, busy: false, storageError: false, uncertain: false, shiftOpen: false };
  const report = () => api("caisseDesktop.recoveryState(" + JSON.stringify(state) + ")");
  assert.deepEqual(await report(), { ok: true, updateSafe: false });
  state.pending = 0;
  assert.deepEqual(await report(), { ok: true, updateSafe: true });
  const toggle = menu("Poste", "Notifications");
  assert.equal(toggle.checked, restart);
  if (!restart) {
    assert.notEqual(await api("Notification.permission"), "granted");
    toggle.click(toggle, win, {});
  }
  for (let i=0; i<100 && !menu("Poste","Tester les notifications")?.enabled; i++) await delay(50);
  assert.equal(menu("Poste", "Tester les notifications").enabled, true);
  assert.equal(await api("Notification.requestPermission()"), "granted");
  const loaded = once(wc, "did-finish-load");
  const shortcut = menu("Imprimante", "Configurer");
  shortcut.click(shortcut, win, {});
  await loaded;
  assert.equal(wc.getURL(), till + "/peripheriques");
  const tpe = menu("Aller à", "Configurer le terminal");
  const paymentSettings = once(wc, "did-finish-load");
  tpe.click(tpe, win, {});
  await paymentSettings;
  assert.equal(wc.getURL(), till + "/peripheriques/paiements");
  assert.equal((await api("caisseDesktop.hw.caps()")).probe, true);
  console.log("OK scoped Caisse-AP settings and no-amount check available");
  console.log("OK", restart ? "restart" : "first launch", "user opt-in, recovery, scoped printer settings, preload");
  clearTimeout(deadline);
  app.exit(0);
}
smoke().catch(error => {
  console.error(error);
  app.exit(1);
});
