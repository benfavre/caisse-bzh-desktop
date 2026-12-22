// Exercise the standalone PWA in a disposable Chromium profile. Only the
// upstream replies are simulated. No live merchant session or payment is used.
import { app, BrowserWindow } from "electron";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";

const root = join(process.cwd(), "web-dist");
const shop = { id: "shop_test", name: "Test", slug: "test" };
const staff = { id: "staff_1", name: "Test", role: "cashier" };
const summary = { shop, shops: [shop], staff };
const establishment = { name: shop.name, kind: "restaurant",
  categories: [{ id: "food", name: "Galettes", vat: 0.1 }],
  menu: [{ id: "gal", catId: "food", name: "Galette", price: 9.5, vat: 0.1 }],
  floor: { width: 800, height: 500, sections: [], tables: [] }, features: { floor: false, kitchen: false } };
const boot = { ...summary, establishment, state: { training: true,
  shift: { open: true, openedAt: new Date().toISOString(), float: 100 },
  tickets: {}, sales: [], tables: {}, summary: { salesCount: 0 } } };
const registerId = "off_1234567890";
const chainKey = "b".repeat(64);
let ack = { seq: 0, hash: createHash("sha256").update("caisse.bzh:offline:" + shop.id + ":" + registerId).digest("hex") };
const synced = [], unexpected = [];
function reply(path, data, query) {
  if (path === "/api/web-publish" && data.method === "GET" && query.get("shop") === shop.id) {
    if (query.get("op") === "status") return {ok:true,connected:true,settings:{data:{on:true}}};
    if (query.get("op") === "list") return {ok:true,products:["Îles", "Côte"].map((supplier,i)=>({
      id:"44444444-4444-4444-8444-44444444444"+i,name:"Essai "+i,brand:"Glaz",season:"Hiver",year:2026,
      supplier,active:true,state:"new"
    }))};
  }
  if (path === "/app/pos") return '<script id="pos-boot">' + JSON.stringify(boot) + '</script>';
  if (path === "/api/offline/rules") return { ok: true, shopId: shop.id, rules: { v: 1, stock: "refuse", loyalty: "none" } };
  if (path === "/api/offline/lease") return {
    ok: true, lease: { id: "lease_test", shopId: shop.id, registerId, code: "TEST", staff,
      limits: { maxSales: 20, methods: ["cash", "card"] }, training: true, mac: "a".repeat(64),
      validUntil: new Date(Date.now() + 3600000).toISOString() },
    serverTime: new Date().toISOString(), ack, provNext: ack.seq + 1, establishment, rev: "menu1", chainKey,
  };
  if (path === "/api/offline/sync") {
    const { entries } = JSON.parse(data.body);
    synced.push(...entries);
    const e = entries.at(-1);
    ack = { seq: e.localSeq, hash: e.hash };
    return { ok: true, ack, done: true, results: entries.map(e => ({ localSeq: e.localSeq, status: "sealed", fiscalNo: 18 })) };
  }
  unexpected.push(path);
  return { ok: false };
}
const types = { ".js": "application/javascript", ".html": "text/html", ".css": "text/css", ".png": "image/png",
  ".json": "application/json", ".ttf": "font/ttf", ".webmanifest": "application/manifest+json" };
// Chromium may reset per-page network emulation during navigation. Keep
// the fixture unreachable until the test explicitly reconnects.
let disconnected = false;
const server = createServer(async (req, res) => {
  if (disconnected) return req.socket.destroy();
  if (req.url === "/__caisse/fetch") {
    let text = "";
    for await (const chunk of req) text += chunk;
    const [target, init] = JSON.parse(text);
    const value = reply(new URL(target).pathname, init, new URL(target).searchParams);
    const body = typeof value === "string" ? value : JSON.stringify(value);
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify({ value: { status: 200, headers: [], body } }));
  }
  const path = req.url === "/" ? "/index.html" : req.url;
  if (/^\/[a-zA-Z0-9._-]+$/.test(path) && types[extname(path)]) {
    res.writeHead(200, { "content-type": types[extname(path)] });
    return res.end(readFileSync(join(root, path)));
  }
  res.writeHead(404);
  res.end();
});

async function run() {
  await app.whenReady();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = "http://127.0.0.1:" + server.address().port + "/";
  const win = new BrowserWindow({ show: false, width: 1366, height: 860,
    webPreferences: { partition: "offline-smoke", backgroundThrottling: false } });
  const page = win.webContents;
  const js = code => page.executeJavaScript(code);
  async function until(code) {
    for (let i=0; i<150; i++) {
      if (await js(code)) return;
      await delay(80);
    }
    throw Error("Timeout waiting for " + code + " " + await js("document.body.innerText.slice(-400)"));
  }
  await win.loadURL(url);
  await until('!!document.querySelector(\'[data-act="prod:baguette"]\')');
  await js("navigator.serviceWorker.ready.then(() => true)");
  const session = { cookie: "test", shop: shop.id, staffId: staff.id, expiresAtMs: Date.now() + 3600000 };
  for (const [k,v] of Object.entries({ session, boot: { shopId: shop.id, boot, summary } }))
    await js('localStorage.setItem("caisse.prism.' + k + '.v1",' + JSON.stringify(JSON.stringify(v)) + ')');
  await win.loadURL(url);
  await until("window.prismAot?.merchantStatus().then(s => s.offlineSales?.ready)");
  page.debugger.attach("1.3");
  const disconnect = async offline => {
    disconnected = offline;
    await page.debugger.sendCommand("Network.emulateNetworkConditions", {
      offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1,
    });
    await until(offline ? "!navigator.onLine" : "navigator.onLine");
  };
  await disconnect(true);
  await win.loadURL(url);
  await disconnect(true);
  // Keep the printable receipt, suppress the OS printer dialog in this test.
  await js(`document.addEventListener("load", event => {
    if (event.target instanceof HTMLIFrameElement) {
      window.testReceipt = event.target.srcdoc;
      event.stopImmediatePropagation();
    }
  }, true)`);
  for (const name of ["quick","prod:gal","topay","pm:cash","cash-ok","settle"]) {
    const el = 'document.querySelector(\'[data-act="' + name + '"]\')';
    await until("!!" + el);
    await js(el + ".click()");
    if (name === "prod:gal") await until('document.querySelector(\'[data-act="topay"]\')?.innerText.includes("9,50")');
    if (name === "cash-ok") await until('!document.querySelector(\'[data-act="cash-ok"]\')');
    await delay(350);
  }
  await until('document.body.innerText.includes("TICKET PROVISOIRE H-TEST-000001")');
  await until('window.testReceipt?.includes("H-TEST-000001")');
  await win.loadURL(url);
  await disconnect(true);
  await until("window.prismAot?.merchantStatus().then(s => s.offlineSales?.pending.length === 1)");
  assert.equal(await js("window.prismAot.merchantStatus().then(s => s.pendingQueue)"), 0);
  assert.ok(!(await js("JSON.stringify(localStorage)")).includes(chainKey));
  assert.equal(synced.length, 0);
  await disconnect(false);
  await until("window.prismAot.merchantStatus().then(s => !s.syncing && s.offlineSales?.recent[0]?.fiscalNo === 18)");
  assert.equal(synced.length, 1);
  assert.equal(synced[0].payload.sale.total, 9.5);
  assert.equal(synced[0].payload.sale.vat[0].tva, 0.86);
  assert.deepEqual(unexpected, []);
  console.log("PWA merchant checkout, offline reload and reconciliation OK");
  assert.ok(await js('document.getElementById("publication-open").classList.contains("hidden")'));
  boot.catalogueManage = true;
  boot.state.training = false;
  await js("window.prismAot.merchantRefresh().then(r=>r.ok)");
  await until('!!document.querySelector("#publication-open:not(.hidden)")');
  await js('document.getElementById("publication-open").click()');
  await until('!!document.querySelector(".publication-body")?.shadowRoot?.getElementById("wp-f-supplier")');
  const label = await js(`(() => {
    const view = document.querySelector(".publication-body").shadowRoot;
    const field = view.getElementById("wp-f-supplier");
    field.selectedIndex=1;
    field.dispatchEvent(new Event("change",{bubbles:true}));
    return view.querySelector(".wp-summary span").textContent;
  })()`);
  assert.equal(label,"1 article sur 2");
  assert.deepEqual(unexpected, []);
  console.log("PWA Publication web in a connected shop and hidden in training OK");
}
run().then(() => app.exit(0)).catch(e => { console.error(e); app.exit(1); });
