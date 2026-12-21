import { app, BrowserWindow } from "electron";
import { once } from "node:events";
import { createServer } from "node:net";
import { randomBytes, X509Certificate } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { sampleService } from "../electron/service/board.mjs";
import { startService } from "../electron/service/hub.mjs";
import { tabletRelay } from "../electron/service/tablets.mjs";
import { identity } from "../electron/service/network.mjs";

if (!process.env.SMOKE_PROFILE) throw Error("Run npm run test:desktop");
app.setPath("userData", process.env.SMOKE_PROFILE);
const record = console.log;
const js = (w, expr) => w.webContents.executeJavaScript(expr);
const click = (w, name) => js(w, '[...document.querySelectorAll("button")].find(b => !b.disabled && b.innerText.startsWith(' +
  JSON.stringify(name) + ')).click()');
async function check(w, expr, label) {
  for (let i = 0; i < 120; i++) {
    if (await js(w, expr).catch(() => false)) { record("PASS " + label); return; }
    await delay(80);
  }
  throw Error(label);
}
async function run() {
  const host = "127.0.0.1";
  const socket = createServer().listen(0, host);
  await once(socket, "listening");
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const { tls } = await identity(host);
  const origin = "https://" + host + ":" + port;
  const relay = { token: randomBytes(32).toString("base64url"), origin, ca: tls.cert };
  const proxy = await tabletRelay({ ...relay, tls, port });
  socket.listen(0, host);
  await once(socket, "listening");
  const localPort = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const local = { bind: host, port: localPort, origin: "https://" + host + ":" + localPort, tls };
  const boot = structuredClone(sampleService);
  for (let n = boot.establishment.menu.length + 1; n <= 232; n++) {
    boot.establishment.menu.push({ id: "sku" + n, name: "Article " + n, price: n / 100 });
  }
  const hub = await startService({ boot, config: { relay, ...local }, persist() {} });
  const open = x => new BrowserWindow({ x, y: 0, width: 635, height: 750, autoHideMenuBar: true,
    webPreferences: { partition: "tablet-test", sandbox: true, contextIsolation: true, nodeIntegration: false } });
  const owner = open(0), tablet = open(637);
  const fingerprint = new X509Certificate(tls.cert).fingerprint256;
  tablet.webContents.session.setCertificateVerifyProc((request, done) => {
    done(request.hostname === host && new X509Certificate(request.certificate.data).fingerprint256 === fingerprint ? 0 : -3);
  });
  await owner.loadURL(hub.ownerUrl);
  await check(owner, 'document.getElementById("relay").innerText.includes("connecté")', "Hosted tablet route available");
  await click(owner, "Wi-Fi et appareils");
  await js(owner, 'document.getElementById("name").value="Léa";true');
  await click(owner, "Associer une tablette");
  await check(owner, 'document.querySelector("dialog img").naturalWidth>0', "Tablet QR rendered");
  const link = await js(owner, 'document.getElementById("link").value');
  if (!link.startsWith(origin + "/join/#")) throw Error("origin");
  await tablet.loadURL(link);
  await check(tablet, 'document.body.innerText.includes("En attente de l’accord") && !document.body.innerText.includes("Table 1")',
    "No orders before approval");
  await check(owner, '!document.getElementById("approval").hidden', "Approval prompt");
  await click(owner, "Autoriser");
  await check(tablet, 'document.body.innerText.includes("Table 1") && !location.hash', "Approved service and clean URL");
  await check(tablet, 'navigator.serviceWorker.getRegistration().then(r => !!r?.active)', "Offline tablet shell installed");
  await click(tablet, "Table 1");
  await check(tablet, 'document.body.innerText.includes("Galette complète")', "Menu available");
  const search = term => js(tablet, '(() => {const e=document.querySelector("input[type=search]"); e.value=' +
    JSON.stringify(term) + '; e.dispatchEvent(new Event("input")); return true})()');
  await search("article 232");
  await check(tablet, 'document.querySelectorAll(".products button").length===1 && document.body.innerText.includes("2,32")',
    "Last item in synthetic 232-product catalogue found at its exact price");
  await search("");
  await click(tablet, "Galette complète");
  await check(owner, 'document.body.innerText.includes("9,50")', "Host received order");
  await click(owner, "Table 1");
  await check(owner, 'document.querySelector(".staff")?.innerText.includes("Léa")', "Staff presence");
  await click(owner, "En préparation");
  await tablet.loadURL(origin + "/join/");
  await check(tablet, 'document.body.innerText.includes("9,50") && document.body.innerText.includes("Léa")',
    "Reopened tablet without a second invitation");
  proxy.close();
  await check(tablet, 'document.getElementById("sync").innerText.includes("Wi-Fi") && document.body.innerText.includes("9,50")',
    "Tablet falls back to local TLS when the relay is cut");
  const loaded = once(tablet.webContents, "did-finish-load");
  tablet.reload();
  await loaded;
  await check(tablet, 'document.getElementById("sync").innerText.includes("Wi-Fi") && document.body.innerText.includes("9,50")',
    "Offline reopening with cached shell and local route");
  await click(tablet, "Cuisine");
  await check(tablet, '!!document.querySelector(".timer") && document.body.innerText.includes("Plats")', "Course and preparation timer");
  // Age the synthetic ticket at the source. A presence broadcast replaces
  // the timer element and must keep the original preparation timestamp.
  const ticket = hub.board.data.tickets[0];
  if (!ticket.preparingAt) throw Error("Missing preparation time");
  ticket.preparingAt = Date.now() - 920000;
  hub.board.changed();
  await check(tablet, 'document.body.innerText.includes("En retard")', "Overdue alert");
  await delay(900);
  await click(owner, "Wi-Fi et appareils");
  await click(owner, "Retirer");
  await check(tablet, 'document.body.innerText.includes("révoqué") && !localStorage.getItem("caisse.tablet")',
    "Revocation cleared the tablet session");
  hub.stop();
}
app.whenReady().then(run).then(() => app.exit(0)).catch(e => {
  record("FAIL " + e.message.split("#")[0].slice(0, 100));
  app.exit(1);
});
