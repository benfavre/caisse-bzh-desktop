// Two offline launches with a fresh profile and the packaged UI/worker protocol.
import { app, BrowserWindow, dialog, session } from "electron";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const profile = process.env.SMOKE_PROFILE;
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
async function run() {
  await import("../electron/main.mjs");
  const win = await until(() => BrowserWindow.getAllWindows().find(w =>
    w.webContents.getURL().includes("aot-app.html") && !w.webContents.isLoading()), "local register");
  const js = code => win.webContents.executeJavaScript(code);
  const selector = '[data-act="prod:baguette"]';
  await until(() => js(`!!document.querySelector('${selector}')`), "training catalogue");
  assert.match(win.webContents.getURL(), /^file:/);
  assert.equal(await js("typeof window.require"), "undefined");
  const fonts = await js(`Promise.all([...document.fonts].map(async face => (await face.load()).family))`);
  assert.deepEqual(fonts.sort(), ["Instrument Sans", "JetBrains Mono", "Unbounded"]);
  const background = 'getComputedStyle(document.querySelector("#app main")).backgroundColor';
  if (!process.argv.includes("--restart")) {
    await js('prismAot.setTheme("dark")');
    await until(() => js(background + ' === "rgb(15, 23, 28)"'), "dark register");
    await js(`document.querySelector('${selector}').click()`);
  } else {
    assert.equal(await js(background), "rgb(15, 23, 28)");
    await js('prismAot.setTheme("light")');
    await until(() => js(background + ' === "rgb(251, 247, 238)"'), "light register");
  }
  await until(() => {
    try { return JSON.parse(readFileSync(join(profile,"training-checkpoint.json"))).draft?.lines?.length === 1; }
    catch { return false; }
  }, "persisted ticket");
  await until(() => js('document.querySelector("#app").innerText.match(/baguette/gi)?.length >= 2'), "ticket line");
  console.log("Offline register and ticket OK", process.argv.includes("--restart") ? "restart" : "first launch");
}
run().then(() => app.exit(0)).catch(e => { console.error(e); app.exit(1); });
