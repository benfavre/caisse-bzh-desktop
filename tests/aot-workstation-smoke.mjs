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

// Check the first painted view. Automation that scrolls a locator into view
// before clicking would miss the original off-screen confirmation button.
async function checkCompactRegister(contents, js) {
  const action = name => `[data-act="${name}"]`;
  const find = selector => `document.querySelector(${JSON.stringify(selector)})`;
  const waitFor = selector => until(() => js(`!!${find(selector)}`), selector);
  const click = async selector => {
    await waitFor(selector);
    await js(`${find(selector)}.click()`);
  };
  async function checkVisible(selector) {
    await waitFor(selector);
    const clipped = await js(`(async () => {
      const root = ${find(selector)};
      await Promise.all(root.getAnimations({ subtree: true }).filter(a =>
        a.effect.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {})));
      const failures = [];
      for (const el of [root, ...root.querySelectorAll(".sheet-b, button, input")]) {
        const r = el.getBoundingClientRect();
        const center = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        if (!r.width || !r.height || r.top < -1 || r.bottom > innerHeight + 1 ||
            r.left < -1 || r.right > innerWidth + 1 || !el.contains(center) ||
            el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1) {
          failures.push(el.dataset.act || el.id || el.className);
        }
      }
      return failures;
    })()`);
    assert.deepEqual(clipped, [], selector);
  }
  async function viewport(width, height) {
    contents.enableDeviceEmulation({
      screenPosition: "desktop", screenSize: { width, height },
      viewSize: { width, height }, deviceScaleFactor: 1, scale: 1,
    });
    await until(() => js(`innerWidth === ${width} && innerHeight === ${height}`), "compact viewport");
  }
  await viewport(900, 552);
  await checkVisible(".pos-brand");
  await checkVisible('[data-act^="line:"]');
  await js(`${find(action("host:settings"))}.focus()`);
  await click(action("host:settings"));
  await click("#tl-merchant");
  await waitFor("#m-email");
  assert.ok(await js('document.querySelector("#app").inert && document.activeElement.id === "m-email"'));
  await click("#m-cancel");
  assert.ok(await js('!document.querySelector("#app").inert && document.activeElement.dataset.act === "host:settings"'));
  await click(action("host:settings"));
  await click("#tl-tpe");
  await waitFor("#t-host");
  await checkVisible(".host-card");
  await click("#t-cancel");
  await click(action("custom"));
  await checkVisible('.prism-dialog-surface[data-dialog="custom"]');
  await click(action("sheet:close"));
  await until(() => js('!document.querySelector(".prism-dialog-surface")'), "close custom item");
  await click(action("topay"));
  await click(action("pm:cash"));
  for (const [width, height] of [[900, 552], [720, 480], [1024, 600]]) {
    await viewport(width, height);
    await checkVisible('.prism-dialog-surface[data-dialog="cash"]');
  }
  await click(action("cash-ok"));
  await checkVisible(action("settle") + ":enabled");
  assert.match(await js('document.querySelector(".pay-due .k").textContent'), /à valider/);
  await click(action("payrm:0"));
  await waitFor(action("settle") + ":disabled");
  await click(action("pm:cash"));
  await click(action("cash-ok"));
  await checkVisible(action("settle") + ":enabled");
  await click(action("settle"));
  await checkVisible(action("receipt-new"));
  await click(action("receipt-new"));
  await waitFor(action("prod:baguette"));
  contents.disableDeviceEmulation();
  console.log("Compact dialogs, payment correction and receipt OK");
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
  if (process.argv.includes("--restart")) await checkCompactRegister(win.webContents, js);
}
run().then(() => app.exit(0)).catch(e => { console.error(e); app.exit(1); });
