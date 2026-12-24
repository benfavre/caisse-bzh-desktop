// Run with electron tests/device-login-smoke.mjs under a local display or Xvfb.
// Uses the packaged renderer and preload with an isolated, in-memory auth service.
import { app, BrowserWindow, ipcMain, protocol } from "electron";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import jsQR from "jsqr";
import { MerchantBridge, shopScopeFromLink } from "../electron/merchant-bridge.mjs";

const root = fileURLToPath(new URL("../electron/", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "caisse-phone-smoke-"));
app.setPath("userData", dir);
protocol.registerSchemesAsPrivileged([{ scheme: "aot-asset", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);
const shop = { id: "shop_fixture", name: "Essai" };
const verificationUrl = "https://caisse.bzh/auth/acces?code=ABCD-2345";
let phase = "pending", polls = 0, masked = false;
const bridge = new MerchantBridge({
  dataDir: dir,
  safeStorage: { isEncryptionAvailable: () => true, encryptString: x => Buffer.from(x), decryptString: x => x.toString() },
  fetchImpl: async (target) => {
    const path = new URL(target).pathname;
    if (path === "/api/auth/device/start") return Response.json({
      ok: true, userCode: "ABCD-2345", pollSecret: "a".repeat(64), interval: 2, expiresIn: 600, verificationUrl,
    });
    if (path === "/api/auth/device/poll") {
      polls++;
      return Response.json({ ok: phase !== "denied", status: phase }, phase === "approved" ?
        { headers: { "Set-Cookie": "inkadmin_session=mock.fixture; HttpOnly; Secure" } } : {});
    }
    if (path === "/app/s/fixture/pos") return new Response('<script id="pos-boot">' + JSON.stringify({
      shop, shops: [shop], state: { training: true, sales: [], tickets: {} },
    }) + '</script>');
    if (path.startsWith("/api/offline/")) return Response.json({ ok: false }, { status: 403 });
    throw Error("Unexpected request");
  },
});
ipcMain.handle("aot:boot", () => ({ frame: { tree: ["main", {}, [], -1, {}] } }));
ipcMain.handle("aot:resize", () => ({}));
ipcMain.handle("merchant:status", () => ({ active: false }));
ipcMain.handle("merchant:shop-link", (_, link) => shopScopeFromLink(link));
ipcMain.handle("merchant:device-start", (_, scope) => bridge.deviceStart(scope));
ipcMain.handle("merchant:device-cancel", (_, code) => bridge.deviceCancel(code));
ipcMain.handle("merchant:device-poll", async (_, code) => {
  const result = await bridge.devicePoll(code);
  return result.ok ? { ok: true, shopName: result.summary.shop.name } : result;
});
ipcMain.on("rs:masked", (_, value) => { masked = value; });

async function smoke() {
  const win = new BrowserWindow({
    show: true, frame: false, width: 1024, height: 600, useContentSize: true, autoHideMenuBar: true,
    webPreferences: { partition: "phone-fixture", preload: join(root, "aot-preload.cjs"),
      sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  const wc = win.webContents;
  wc.session.protocol.handle("https", () => Response.error());
  wc.session.protocol.handle("http", () => Response.error());
  wc.session.protocol.handle("aot-asset", req => {
    const name = new URL(req.url).hostname;
    if (!/^register-(heading|body|mono)\.ttf$/.test(name)) return Response.error();
    return new Response(readFileSync(join(root, "../aot/fonts", name)), { headers: { "Content-Type": "font/ttf", "Access-Control-Allow-Origin": "*" } });
  });
  wc.on("console-message", (data) => { if (data.level === "error") console.error(data.message); });
  console.log("Loading register");
  const run = script => wc.executeJavaScript(script);
  const until = async script => {
    for (let i = 0; i < 150; i++) {
      if (await run(script)) return;
      await delay(50);
    }
    throw Error("Timeout: " + script);
  };
  await win.loadFile(join(root, "aot-app.html"));
  await run("document.fonts.ready.then(() => true)");
  console.log("Register loaded");
  wc.send("aot:modal", "merchant");
  await until('document.querySelector("#m-email") !== null');
  const start = () => run("document.querySelector('[data-tab=device]').click()");
  const ready = () => until('document.querySelector("#m-dev-code")?.textContent === "ABCD-2345"');
  await run('document.querySelector("#m-link").click()');
  for (const [width, height] of [[320,480], [640,360], [800,480]]) {
    win.setContentSize(width, height);
    await until(`innerWidth === ${width} && innerHeight === ${height}`);
    const sizes = await run(`(() => {
      const c = document.querySelector(".host-card");
      return [c.scrollWidth-c.clientWidth, c.scrollHeight-c.clientHeight];
    })()`);
    assert.deepEqual(sizes, [0,0]);
    if (process.env.PHONE_PREVIEW_DIR) writeFileSync(join(process.env.PHONE_PREVIEW_DIR, "link-" + width + ".png"), (await wc.capturePage()).toPNG());
  }
  await run('document.querySelector("#m-shop-url").value = "https://example.invalid/app/s/fixture/pos"; document.querySelector("#m-apply").click()');
  await until('!document.querySelector("#m-err").classList.contains("hidden")');
  assert.equal(bridge.session, null);
  const setLink = () => run('document.querySelector("#m-shop-url").value = "https://caisse.bzh/app/s/fixture/pos"; document.querySelector("#m-apply").click()');
  await setLink();
  await until('document.querySelector("#m-email") !== null');
  await run('document.querySelector("#m-link").click(); document.querySelector("#m-clear").click()');
  assert.equal(await run('document.querySelector("#m-link").textContent'), "Lien boutique");
  await run('document.querySelector("#m-link").click()');
  await setLink();
  await until('document.querySelector("#m-email") !== null');
  await start();
  await ready();
  assert.ok(masked);
  console.log("QR ready");
  for (const [width, height] of [[1024, 600], [800, 480], [390, 667], [360, 640], [640, 360], [320, 480]]) {
    win.setContentSize(width, height);
    await until(`innerWidth === ${width} && innerHeight === ${height}`);
    await run(`Promise.all(document.getAnimations().filter(a => a.effect?.target?.closest(".host-card"))
      .map(a => a.finished)).then(() => new Promise(resolve => requestAnimationFrame(() =>
        requestAnimationFrame(() => resolve(true)))))`);
    const box = await run(`(() => {
      const c = document.querySelector(".host-card");
      const b = document.querySelector("#m-dev-qr").getBoundingClientRect();
      return { overflow: [c.scrollWidth-c.clientWidth, c.scrollHeight-c.clientHeight],
        x: Math.floor(b.x), y: Math.floor(b.y), width: Math.ceil(b.width), height: Math.ceil(b.height) };
    })()`);
    const { overflow, ...rect } = box;
    // On Xvfb the first capture can still be the previous compositor frame.
    // Wait for the new surface before checking the actual rendered QR.
    let decoded, frame;
    for (let attempt = 0; attempt < 16; attempt++) {
      frame = await wc.capturePage();
      const bounds = frame.getSize();
      if (bounds.width === width && bounds.height === height) {
        const pixels = frame.crop(rect).toBitmap({ scaleFactor: 1 });
        decoded = jsQR(new Uint8ClampedArray(pixels), rect.width, rect.height);
        if (decoded) break;
      }
      await delay(60);
    }
    if (process.env.PHONE_PREVIEW_DIR) writeFileSync(join(process.env.PHONE_PREVIEW_DIR, width + ".png"), frame.toPNG());
    console.log(width, height, overflow, "QR readable", decoded?.data === verificationUrl);
    assert.deepEqual(overflow, [0,0]);
    assert.equal(decoded?.data, verificationUrl);
  }
  await run("document.querySelector('[data-tab=password]').click()");
  const before = polls;
  await delay(2200);
  assert.equal(polls, before);
  phase = "denied";
  await start();
  await until('document.querySelector("#m-dev-status")?.textContent.includes("refusée")');
  assert.equal(bridge.session, null);
  phase = "approved";
  await run('document.querySelector("#m-dev-retry").click()');
  await ready();
  await until('document.querySelector("#toast").textContent.includes("Connecté · Essai")');
  assert.equal(bridge.session.shop, shop.id);
  assert.equal(bridge.session.posPath, "/app/s/fixture/pos");
  assert.equal(polls, before + 2);
  assert.equal(await run('document.querySelector("#host-modal").classList.contains("hidden")'), true);
  win.destroy();
  console.log("PASS tab cancellation, refusal, retry and approved desktop sign-in");
}
app.whenReady().then(smoke).then(() => app.exit(0), e => { console.error(e); app.exit(1); });
app.on("quit", () => rmSync(dir, { recursive: true, force: true }));
