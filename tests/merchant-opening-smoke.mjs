// Exercise the real Electron IPC and compiled worker with a synthetic fashion shop.
// No live HTTP or persistent operator profile is used.
import { AotWorkerHost } from "../electron/aot-worker.mjs";
import { app, BrowserWindow, dialog, session } from "electron";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const profile = join(process.env.SMOKE_PROFILE, process.argv.includes("--team-shop") ? "opening-team" : "opening");
assert.ok(profile);
const root = fileURLToPath(new URL("../", import.meta.url));
app.setPath("userData", profile);
app.setAppPath(root);
app.setVersion(JSON.parse(readFileSync(join(root, "package.json"))).version);
app.whenReady().then(() => session.defaultSession.protocol.handle("https", () => Response.error()));
dialog.showErrorBox = (title, body) => { console.error(title, body); app.exit(1); };
app.on("web-contents-created", (_, c) => c.on("console-message", (_, details) => {
  if (details.level === "error") console.error(details.message);
}));
async function until(read, label) {
  for (let i=0; i<180; i++) {
    const value = await read();
    if (value) return value;
    await delay(100);
  }
  throw Error("Timeout waiting for " + label);
}

const shop = { id: "shop_fixture", name: "Essai vêtements" };
const boot = {
  shop, shops: [shop], catalogueManage: true, ext: { today: true },
  team: [{ id: "a", name: "Essai", role: "Gérant", hasPin: true }],
  establishment: {
    name: shop.name, kind: "boutique", posDefaultView: "counter",
    profile: { kind: "boutique", features: { floor: false, stock: true, variants: true, barcode: true } },
    categories: Array.from({ length: 20 }, (_, i) => ({ id: "cat" + i, name: "Collection " + i, vat: 0.2 })),
    menu: Array.from({ length: 85 }, (_, i) => ({
      name: "Chapeau " + i, id: "ref_" + i, price: 25, catId: "cat" + i % 20, desc: "Essai ".repeat(110),
      variants: [{ id: "blue" + i, name: "Bleu XL", price: 25, sku: "x" + i, attrs: { taille: "XL" } }],
    })),
    floor: { width: 800, height: 500, sections: [], tables: [] },
  },
  state: { training: false, shift: null, tickets: {}, tables: {}, summary: { salesCount: 0 }, sales: [] },
};

const scoped = process.argv.includes("--team-shop");
const selectedPath = scoped ? "/app/s/fixture/pos" : "/app/pos";
const visits = [];
globalThis.fetch = async (target, init) => {
  const path = new URL(target).pathname;
  if (path === "/api/auth/password-login") return Response.json({ ok: true },
    { headers: { "Set-Cookie": "inkadmin_session=mock.fixture; HttpOnly; Secure" } });
  if (path.startsWith("/app/")) visits.push(path);
  if (path === selectedPath) {
    if (scoped) assert.equal(init.headers["X-Pos-Scope"], "fixture");
    return new Response('<script id="pos-boot">' + JSON.stringify(boot) + '</script>');
  }
  return Response.json({ ok: false }, { status: 403 });
};

async function run() {
  let blocked, release;
  const gate = new Promise(resolve => { release = resolve; });
  const dispatch = AotWorkerHost.prototype.dispatch;
  AotWorkerHost.prototype.dispatch = async function (event) {
    if (event.merchantBoot && !blocked) {
      blocked = true;
      await gate;
      return null; // No register was opened, despite successful authentication.
    }
    return dispatch.call(this, event);
  };
  await import("../electron/main.mjs");
  const win = await until(() => BrowserWindow.getAllWindows().find(w =>
    w.webContents.getURL().includes("aot-app.html") && !w.webContents.isLoading()), "local register");
  const js = code => win.webContents.executeJavaScript(code);
  const text = () => js('document.querySelector("#app").innerText');
  const status = () => js("prismAot.merchantStatus().then(s => [s.active, s.shopName])");
  await until(async () => (await text()).includes("Fournil"), "training catalogue");
  win.webContents.send("aot:modal", "merchant");
  await until(() => js('!!document.querySelector("#m-email")'), "sign-in");
  if (scoped) {
    await js('document.querySelector("#m-link").click(); document.querySelector("#m-shop-url").value="https://caisse.bzh/app/s/fixture/pos"; document.querySelector("#m-apply").click()');
    await until(() => js('document.querySelector("#m-link")?.textContent.includes("fixture") && !!document.querySelector("#m-email")'), "team shop");
  }
  await js('document.querySelector("#m-email").value="test@example.invalid"; document.querySelector("#m-pass").value="fixture"; document.querySelector("#m-submit").click()');
  await until(() => blocked, "mount request");
  assert.equal((await status())[0], false);
  release();
  await until(() => js('!!document.querySelector("#m-err:not(.hidden)")'), "failed mount message");
  assert.equal((await status())[0], false);
  await js('document.querySelector("#m-submit").click()');
  await until(async () => (await text()).includes(shop.name) && (await status())[0], "merchant frame");
  assert.deepEqual(await status(), [true, shop.name]);
  assert.doesNotMatch(await text(), /Fournil|Baguette|DÉMO PARTAGÉE/i);
  assert.match(await text(), /Chapeau/);
  assert.deepEqual(visits, [selectedPath, selectedPath]);
  if (scoped) console.log("Team shop OK: selected path preserved on retry");
  console.log("Merchant opening OK: delayed mount, failed mount, retry, live catalogue and matching account");
}
run().then(() => app.exit(0)).catch(e => { console.error(e); app.exit(1); });
