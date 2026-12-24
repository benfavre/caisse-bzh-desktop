// Real isolated renderer and preload, with synthetic shop data at the IPC boundary.
import { app, BrowserWindow, ipcMain, protocol, session } from "electron";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { todaySections, readSection } from "../electron/today.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
app.setPath("userData", process.env.SMOKE_PROFILE);
protocol.registerSchemesAsPrivileged([{ scheme: "aot-asset", privileges: { standard: true, secure: true } }]);

async function run() {
  await app.whenReady();
  session.defaultSession.protocol.handle("https", () => Response.error());
  protocol.handle("aot-asset", req => {
    const name = new URL(req.url).hostname;
    if (!/^register-(heading|body|mono)\.ttf$/.test(name)) return Response.error();
    return new Response(readFileSync(join(root, "aot/fonts", name)), { headers: { "Content-Type": "font/ttf" } });
  });
  const summaries = [
    { count: 2 }, { count: 3, late: 1, due: 2, refs: ["M-0102", "M-0103", "M-0104"] },
    { count: 4, ready: 2, due: 1, late: 1, refs: ["R-0123", "R-0124", "R-0125"] },
    { count: 1, withoutNotice: 1, refs: ["C-0005"], variant: "Marine / XS" },
  ];
  const rows = await Promise.all(todaySections({ ext: { today: true }, state: {} }).map((section, i) =>
    readSection(section, "test", async () => ({ status: 200, text: JSON.stringify({ ok: true, shopId: "test", summary: summaries[i] }) }))));
  let opens = 0, selected, wait;
  ipcMain.handle("aot:boot", () => ({ frame: { tree: ["main", {}, [], -1, {}] } }));
  ipcMain.handle("aot:resize", () => null);
  ipcMain.handle("merchant:status", () => ({ active: true, todayScope: "fixture" }));
  ipcMain.handle("merchant:today", async (_, scope) => {
    assert.equal(scope, "fixture");
    opens++;
    await wait;
    return { rows };
  });
  ipcMain.handle("merchant:today-open", (_, scope, key) => { selected = [scope, key]; return true; });
  const win = new BrowserWindow({ show: false, frame: false, width: 1024, height: 600, useContentSize: true,
    webPreferences: { sandbox: true, contextIsolation: true, preload: join(root, "electron/aot-preload.cjs") } });
  const js = code => win.webContents.executeJavaScript(code);
  async function until(code) {
    for (let i = 0; i < 100; i++) {
      if (await js(code)) return;
      await delay(50);
    }
    throw Error("Timeout: " + code);
  }
  await win.loadFile(join(root, "electron/aot-app.html"));
  await until('!!document.querySelector("#today-open:not(.hidden)")');
  await js('Object.defineProperty(navigator, "onLine", { writable: true, value: true }); document.querySelector("#today-open").focus(); document.activeElement.click()');
  const full = 'document.querySelectorAll(".today-row").length === 4';
  await until(full);
  assert.equal(await js('document.querySelector(".today-row:last-child small").textContent'), "Commande C-0005 · Avis à envoyer");
  await js('document.fonts.ready.then(() => true)');
  for (const [w, h] of [[1024, 600], [720, 480]]) {
    win.setContentSize(w, h);
    await delay(160);
    const clipped = await js(`[...document.querySelectorAll(".today-card, .today-list, .today-row, .today-card button")]
      .filter(el => {
        const r = el.getBoundingClientRect();
        return r.top < 0 || r.bottom > innerHeight || r.left < 0 || r.right > innerWidth ||
          el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1;
      }).map(el => el.className)`);
    if (process.env.QA) writeFileSync(join(process.env.QA, "today-" + h + ".png"), (await win.webContents.capturePage()).toPNG());
    assert.deepEqual(clipped, [], w + "x" + h + " clipped " + clipped);
  }
  await js('navigator.onLine = false; window.dispatchEvent(new Event("offline"))');
  await until('document.querySelector(".today-list").innerText.includes("Hors connexion")');
  assert.equal(opens, 1);
  await js('navigator.onLine = true; document.querySelector("#today-refresh").click()');
  await until(full);
  assert.equal(opens, 2);
  await js('document.querySelectorAll(".today-row")[2].click()');
  await until('!document.querySelector(".today-card")');
  assert.deepEqual(selected, ["fixture", "alterations"]);
  assert.equal(await js("document.activeElement.id"), "today-open");
  let release;
  wait = new Promise(resolve => { release = resolve; });
  await js('document.activeElement.click(); document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))');
  release();
  await delay(100);
  assert.equal(await js('!!document.querySelector(".today-card")'), false);
  assert.equal(opens, 3);
  console.log("Today panel OK: short screens, offline, refresh, navigation, focus, late response.");
}
run().then(() => app.exit(0), err => { console.error(err); app.exit(1); });
