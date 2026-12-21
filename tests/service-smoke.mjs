import { app, BrowserWindow, Menu, dialog, session } from "electron";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("../", import.meta.url));
if (!process.env.SMOKE_PROFILE) throw Error("Run npm run test:desktop");
// Even on a configured till this test may only bind to loopback.
delete process.env.CAISSE_SERVICE_ORIGIN;
app.setPath("userData", process.env.SMOKE_PROFILE);
app.setAppPath(root);
const record = console.log;
const assert = (flag, label) => {
  if (!flag) throw Error(label);
  record("PASS " + label);
};
app.whenReady().then(() => session.defaultSession.protocol.handle("https", () => Response.error()));
dialog.showErrorBox = () => {
  record("FAIL start");
  app.exit(1);
};
const until = async (fn, name) => {
  for (let i = 0; i < 130; i++) {
    try {
      const result = await fn();
      if (result) return result;
    } catch {}
    await delay(100);
  }
  throw Error(name);
};
const js = (win, code) => win.webContents.executeJavaScript(code);
const click = (w, text) =>
  js(
    w,
    '[...document.querySelectorAll("button")].find(b=>b.innerText.startsWith(' +
      JSON.stringify(text) +
      ")&&!b.disabled).click()",
  );
const body = (w, txt) => js(w, "document.body.innerText.includes(" + JSON.stringify(txt) + ")");
async function run() {
  await app.whenReady();
  const start = await until(
    () =>
      Menu.getApplicationMenu()
        ?.items.find((i) => i.label === "Poste")
        ?.submenu.items.find((i) => i.label.startsWith("Service partagé")),
    "menu",
  );
  start.click();
  const host = await until(
    () => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith("http://127.0.0.1:")),
    "host",
  );
  await until(() => body(host, "Table 1"), "host tables");
  assert(await body(host, "Démo partagée"), "shared training board in Caisse");
  await js(host, 'document.getElementById("join").click()');
  const link = await until(() => js(host, 'document.getElementById("link").value'), "invite");
  await js(host, 'document.getElementById("done").click()');
  assert(link.startsWith("http://127.0.0.1:"), "loopback only");
  const tablet = new BrowserWindow({
    width: 750,
    height: 720,
    webPreferences: { partition: "qa-guest", sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  await tablet.loadURL(link);
  await until(() => body(tablet, "Table 1"), "guest tables");
  assert(await js(tablet, 'document.getElementById("join").hidden'), "companion cannot invite");
  await click(tablet, "Plan");
  assert(await js(tablet, 'document.getElementById("tables").classList.contains("spatial")'), "physical floor plan");
  await click(tablet, "Table 1");
  await until(() => body(tablet, "Galette complète"), "menu items");
  await click(tablet, "Galette complète");
  await until(() => body(host, "9,50"), "host received ticket");
  assert(true, "host received tablet order");
  await click(host, "Table 1");
  await click(host, "Jus de pomme");
  await until(() => body(tablet, "13,00"), "second line");
  assert(true, "second item on tablet");
  await js(
    tablet,
    'const sel=document.querySelector("select");sel.value="t2";sel.dispatchEvent(new Event("change"));true',
  );
  await until(() => body(host, "Table 3 · n°"), "table move");
  await click(host, "En préparation");
  await until(() => body(tablet, "En préparation"), "preparing");
  await click(tablet, "Cuisine");
  await until(() => body(tablet, "Jus de pomme"), "kitchen items");
  await click(tablet, "Prêt");
  await until(() => body(host, "Prêt"), "ready");
  assert(true, "move and preparation status on both devices");

  const loaded = new Promise((done) => tablet.webContents.once("did-finish-load", done));
  tablet.webContents.reload();
  await loaded;
  await until(() => body(tablet, "13,00"), "recover");
  assert(await body(tablet, "Prêt"), "reconnected to existing service");
  await click(tablet, "Table 3");
  await click(tablet, "Servi");
  await until(() => body(host, "Servi"), "served");
  assert(true, "served on host after reconnect");
}
await import("../electron/main.mjs");
setImmediate(() =>
  run()
    .then(() => app.exit(0))
    .catch((e) => {
      record("FAIL " + e.message.substring(0, 125));
      app.exit(1);
    }),
);
