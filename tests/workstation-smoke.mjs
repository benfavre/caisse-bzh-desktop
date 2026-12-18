// Run with electron tests/workstation-smoke.mjs. No production session or printer.
// Two launches with a throwaway profile exercise the actual preload and menus.
import { UpdateController } from "../electron/updater.mjs";
import { app, dialog, Menu, session } from "electron";
import { once } from "node:events";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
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
let offline = false;
const stockScript = process.env.SMOKE_STOCK_LABELS && readFileSync(process.env.SMOKE_STOCK_LABELS, "utf8");
// CI uses a tiny cache for this one synthetic shop. SMOKE_WORKER exercises
// the website's actual cache policy against the same network failure.
const worker = process.env.SMOKE_WORKER ? readFileSync(process.env.SMOKE_WORKER, "utf8") : `
  self.addEventListener("fetch", event => {
    if (event.request.url !== ${JSON.stringify(till)}) return;
    event.respondWith((async () => {
      const cache = await caches.open("test");
      try {
        const response = await fetch(event.request);
        await cache.put(event.request, response.clone());
        return response;
      } catch {
        return cache.match(event.request);
      }
    })());
  });
`;
app.whenReady().then(() => {
  session.defaultSession.protocol.handle("https", request => {
    const url = new URL(request.url);
    if (url.origin !== "https://caisse.bzh") return Response.error();
    if (url.pathname === "/api/stock/codes") return Response.json({ ok: true, units: [
      { u: "demo", name: "Tasse", price: 12.90, sku: "TEST", code: "2000000000015" }
    ] });
    if (url.pathname.endsWith("/pos/stock/etiquettes")) {
      const fixture = '<select id="slb-fmt"><option value="a4-24">A4</option><option value="r-50x30">50</option><option value="r-70x32">70</option></select>' +
        '<div id="slb-print"><div class="slb-sheet">TEST</div></div><div id="stk-live"></div>';
      const content = stockScript ? '<script id="stk-boot" type="application/json">{"shop":{"id":"test"},"unit":"demo"}</script><script src="/stock.js"></script>' : "";
      return new Response('<!doctype html><script>window.print=()=>{window.unexpectedPrint=true}</script>' +
        '<div id="stk-root">' + (stockScript ? "" : fixture) + '</div>' + content, { headers: { "content-type": "text/html" } });
    }
    if (url.pathname === "/stock.js") return new Response(stockScript, { headers: { "content-type": "application/javascript" } });
    if (url.pathname === "/sw.js") return new Response(worker, { headers: { "content-type": "application/javascript" } });
    if (offline || (restart && request.url === till)) return Response.error();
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
  let updates;
  UpdateController.prototype.start = function () {
    updates = this;
    this.updater.quitAndInstall = () => assert.fail("Unexpected install");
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
  if (!restart) {
    await api('navigator.serviceWorker.register("/sw.js").then(() => navigator.serviceWorker.ready).then(() => true)');
    const reload = once(wc, "did-finish-load");
    wc.reload();
    await reload;
    for (let i=0; i<80 && !await api("caches.match(location.href).then(Boolean)"); i++) await delay(50);
    assert.ok(await api("caches.match(location.href).then(Boolean)"), "service worker cached the scoped till");
  }
  if (restart) {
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
  assert.equal(await api("typeof window.preferences"), "undefined");
  const prefs = menu("caisse.bzh", "Réglages du poste");
  assert.equal(prefs.accelerator, "CmdOrCtrl+,");
  const created = once(app, "browser-window-created");
  prefs.click(prefs, win, {});
  const [, panel] = await created;
  const local = js => panel.webContents.executeJavaScript(js);
  await once(panel.webContents, "did-finish-load");
  async function waitFor(js) {
    for (let i = 0; i < 80; i++) {
      if (await local(js)) return;
      await delay(25);
    }
    assert.fail(js);
  }
  await waitFor('document.getElementById("version").textContent.length > 0');
  assert.equal(await local("typeof window.caisseDesktop"), "undefined");
  assert.equal(await local("typeof require"), "undefined");
  assert.equal(await local('document.getElementById("keepAwake").checked'), !restart);
  assert.equal(await local('preferences.save("scope","other").then(() => false, () => true)'), true);
  assert.equal(await local('preferences.save("zoom",4).then(() => false, () => true)'), true);
  assert.equal(await local('preferences.save("printer","absent_123456").then(() => false, () => true)'), true);
  if (!restart) {
    await local('document.getElementById("keepAwake").click()');
    await waitFor('document.getElementById("status").textContent === "Modification enregistrée"');
    assert.equal((await api("caisseDesktop.info()")).keepAwake, false);
    await local('document.getElementById("plus").click()');
    await waitFor('document.getElementById("zoom").textContent === "110 %"');
    assert.equal(wc.getZoomFactor(), 1.1);
    await local('document.getElementById("zoom").click()');
    await waitFor('document.getElementById("zoom").textContent === "100 %"');
  }
  // Only synthetic printer names are exposed. The test job never reaches the OS.
  const getPrinters = wc.getPrintersAsync;
  const print = wc.print;
  const saveDialog = dialog.showSaveDialog;
  let queues = [{ name: "Star TSP100 USB", isDefault: true }, { name: "Bureau" }];
  wc.getPrintersAsync = async () => queues;
  let job;
  wc.print = (options, complete) => { job = options; complete(true); };
  await local('document.querySelector("[data-section=printing]").click()');
  await waitFor('document.getElementById("printer").options.length === 3');
  const field = key => 'document.getElementById("' + key + '")';
  async function choose(key, value) {
    await local(field(key) + '.value = ' + JSON.stringify(value) + '; ' + field(key) + '.dispatchEvent(new Event("change"))');
    await waitFor('!document.querySelector("main").inert');
    assert.equal(await local(field(key) + '.value'), value);
  }
  if (!restart) {
    await choose("printer", queues[0].name);
    await choose("paper", "80");
    await choose("copies", "2");
    await choose("color", "mono");
    await choose("printer", queues[1].name);
    assert.equal(await local(field("copies") + ".value"), "1");
    await choose("paper", "A4");
    await choose("printer", queues[0].name);
  }
  assert.equal(await local(field("printer") + ".value"), queues[0].name);
  assert.equal(await local(field("paper") + ".value"), "80");
  assert.equal(await local(field("copies") + ".value"), "2");
  await api("caisseDesktop.print()");
  assert.equal(job.deviceName, queues[0].name);
  assert.equal(job.copies, 2);
  assert.equal(job.color, false);
  assert.equal(job.silent, true);
  assert.deepEqual(job.pageSize, { width: 80000, height: 250000 });
  await local(field("confirm") + ".click()");
  await waitFor('!document.querySelector("main").inert');
  await api("caisseDesktop.print()");
  assert.equal(job.silent, false);
  await local(field("confirm") + ".click()");
  await waitFor('!document.querySelector("main").inert');
  if (!restart) {
    for (const width of ["58", "80", "A4"]) {
      await choose("paper", width);
      const filePath = path.join(profile, "ticket-" + width + ".pdf");
      dialog.showSaveDialog = async () => ({ canceled: false, filePath });
      await local(field("pdf") + ".click()");
      await waitFor('document.getElementById("status").textContent === "PDF enregistré."');
      const pdf = readFileSync(filePath);
      assert.equal(pdf.toString("latin1").match(/\/Type\s*\/Page\b/g)?.length, 1);
      if (process.env.SMOKE_OUTPUT) writeFileSync(path.join(process.env.SMOKE_OUTPUT, path.basename(filePath)), pdf);
    }
    await choose("paper", "80");
  }
  queues = [];
  await local(field("refresh") + ".click()");
  await waitFor('document.getElementById("printerHint").classList.contains("error")');
  await api("caisseDesktop.print()");
  assert.deepEqual(job, { silent: false, printBackground: true });
  queues = [{ name: "Star TSP100 USB", isDefault: true }, { name: "Bureau" }, { name: "Zebra ZD421" }];
  await local('document.querySelector("[data-section=labels]").click()');
  await waitFor('document.getElementById("labelPrinter").options.length === 4');
  if (!restart) {
    await choose("labelPrinter", "Zebra ZD421");
    await choose("labelFormat", "r-50x30");
    for (const [pattern, format] of [["price", "r-40x30"], ["grid", "r-50x30"], ["price", "r-57x32"], ["price", "r-70x32"], ["price", "a4-24"], ["price", "a4-65"], ["price", "r-50x30"]]) {
      await choose("labelFormat", format);
      await choose("labelPattern", pattern);
      const filePath = path.join(profile, "label-" + pattern + "-" + format + ".pdf");
      dialog.showSaveDialog = async () => ({ canceled: false, filePath });
      await local(field("labelPdf") + ".click()");
      await waitFor('document.getElementById("status").textContent === "Étiquette PDF enregistrée."');
      const pdf = readFileSync(filePath);
      assert.equal(pdf.toString("latin1").match(/\/Type\s*\/Page\b/g)?.length, 1, format);
      if (process.env.SMOKE_OUTPUT) writeFileSync(path.join(process.env.SMOKE_OUTPUT, path.basename(filePath)), pdf);
    }
  }
  assert.equal(await local(field("labelPrinter") + ".value"), "Zebra ZD421");
  assert.equal(await local(field("labelFormat") + ".value"), "r-50x30");
  assert.equal(await local(field("printer") + ".value"), "Star TSP100 USB");
  assert.equal(await local(field("copies") + ".value"), "2");
  assert.equal(await local(field("labelConfirm") + ".checked"), true);
  console.log("OK separate price label queue and PDF tests");
  wc.print = print;
  dialog.showSaveDialog = saveDialog;
  console.log("OK printer profiles, print options, PDF, missing queue and restart");
  for (const section of ["general", "printing", "labels", "devices", "shortcuts"]) {
    await local('document.querySelector("[data-section=' + section + ']").click()');
    assert.ok(await local('!document.getElementById("' + section + '").hidden'));
    await delay(120);
    assert.ok(await local("document.documentElement.scrollWidth <= innerWidth"));
    if (process.env.SMOKE_OUTPUT && !restart)
      writeFileSync(path.join(process.env.SMOKE_OUTPUT, section + ".png"), (await panel.webContents.capturePage()).toPNG());
  }
  assert.equal(await local('document.querySelectorAll("kbd").length'), 13);
  wc.getPrintersAsync = getPrinters;
  const closed = once(panel, "closed");
  await local('document.getElementById("done").click()');
  await closed;
  assert.equal(wc.getURL(), till);
  console.log("OK local preferences, persistence, zoom, validation and shortcuts");
  // Navigate via the real menu. Capture the print request, never a physical job.
  wc.getPrintersAsync = async () => queues;
  wc.print = (options, complete) => { job = options; complete(true); };
  const labelsItem = menu("Imprimante", "Préparer les étiquettes");
  const stockReady = once(wc, "did-finish-load");
  labelsItem.click(labelsItem, win, {});
  await stockReady;
  assert.equal(wc.getURL(), till + "/stock/etiquettes");
  for (let i=0; i<100 && !await api('document.getElementById("slb-fmt")?.value === "r-50x30"'); i++) await delay(25);
  assert.equal(await api('document.getElementById("slb-fmt")?.value'), "r-50x30");
  await api('const formatSelect = document.getElementById("slb-fmt"); formatSelect.value="r-70x32"; formatSelect.dispatchEvent(new Event("change",{bubbles:true}));');
  job = null;
  if (stockScript) await api('document.getElementById("slb-print-button").click(); document.querySelector("#slb-review [data-act=print]").click()');
  else await api("window.print()");
  for (let i=0; i<100 && !job; i++) await delay(20);
  assert.equal(await api("!!window.unexpectedPrint"), false);
  assert.equal(job?.deviceName, "Zebra ZD421");
  assert.equal(job.copies, 1);
  assert.equal(job.silent, false);
  assert.deepEqual(job.pageSize, { width: 70000, height: 32000 });
  queues = [];
  await api('caisseDesktop.printLabels("r-50x30")');
  assert.equal(job.silent, false);
  assert.equal(job.deviceName, undefined);
  wc.getPrintersAsync = getPrinters;
  wc.print = print;
  await win.loadURL(till);
  console.log("OK stock label routing, editor format override, missing label queue and no receipt copies");
  const state = { pending: 2, openTickets: 0, busy: false, storageError: false, uncertain: false, shiftOpen: false };
  const report = () => api("caisseDesktop.recoveryState(" + JSON.stringify(state) + ")");
  assert.deepEqual(await report(), { ok: true, updateSafe: false });
  await api('history.pushState(null, "", "/app/s/test1/pos?tab=2")');
  let warned = false;
  const originalWarning = dialog.showMessageBoxSync;
  dialog.showMessageBoxSync = () => { warned = true; return 0; };
  win.close();
  dialog.showMessageBoxSync = originalWarning;
  assert.ok(warned && !win.isDestroyed(), "navigation preserves the unsynced work warning");
  await api('history.replaceState(null, "", "/app/s/test1/pos")');
  state.pending = 0;
  assert.deepEqual(await report(), { ok: true, updateSafe: true });
  assert.ok(updates.canInstall());
  await api('history.pushState(null, "", "/app/s/other/pos")');
  assert.equal(updates.canInstall(), false, "a different shop needs its own recovery report");
  await api('history.replaceState(null, "", "/app/s/test1/pos")');
  assert.equal(updates.canInstall(), false, "returning does not revive an old report");
  state.shiftOpen = true;
  assert.deepEqual(await report(), { ok: true, updateSafe: false });
  assert.equal(updates.canInstall(), false);
  state.shiftOpen = false;
  await report();
  assert.ok(updates.canInstall());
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
  assert.equal(shortcut.accelerator, "CmdOrCtrl+Shift+I");
  assert.equal(menu("Imprimante", "Imprimer un ticket").accelerator, "CmdOrCtrl+Shift+P");
  shortcut.click(shortcut, win, {});
  await loaded;
  assert.equal(wc.getURL(), till + "/peripheriques");
  const tpe = menu("Aller à", "Configurer le terminal");
  assert.equal(tpe.accelerator, "CmdOrCtrl+6");
  const paymentSettings = once(wc, "did-finish-load");
  tpe.click(tpe, win, {});
  await paymentSettings;
  assert.equal(wc.getURL(), till + "/peripheriques/paiements");
  assert.equal((await api("caisseDesktop.hw.caps()")).probe, true);
  console.log("OK scoped Caisse-AP settings and no-amount check available");
  // Test loss from both the register itself and a device subpage.
  if (!restart) await win.loadURL(till);
  offline = true;
  const fallback = () => new Promise(resolve => {
    const loaded = () => {
      if (!wc.getURL().includes("/offline.html")) return;
      wc.off("did-finish-load", loaded);
      resolve();
    };
    wc.on("did-finish-load", loaded);
  });
  const failed = fallback();
  shortcut.click(shortcut, win, {});
  await failed;
  assert.match(wc.getURL(), /offline\.html#return$/);
  assert.equal(await api('document.getElementById("register").hidden'), false);
  assert.equal(updates.canInstall(), false);
  assert.equal(await api("document.documentElement.scrollHeight <= innerHeight"), true);
  const back = once(wc, "did-finish-load");
  const register = menu("Aller à", "Caisse");
  if (restart) register.click(register, win, {});
  else await api('document.getElementById("register").click()');
  await back;
  assert.equal(wc.getURL(), till, "return to the prepared register from offline settings");
  assert.equal(await api("document.title"), "Test");
  const again = fallback();
  tpe.click(tpe, win, {});
  await again;
  offline = false;
  const retried = once(wc, "did-finish-load");
  await api('document.getElementById("retry").click()');
  await retried;
  assert.equal(wc.getURL(), till + "/peripheriques/paiements", "retry the failed page");
  console.log("OK shop recovery from unavailable device settings and manual retry");
  console.log("OK", restart ? "restart" : "first launch", "user opt-in, recovery, scoped printer settings, preload");
  clearTimeout(deadline);
  app.exit(0);
}
smoke().catch(error => {
  console.error(error);
  app.exit(1);
});
