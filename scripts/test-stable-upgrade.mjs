// Exercise the packaged stable updater against a loopback-only feed. Use a fresh
// profile and a disposable installation. Never point an operator's app at it.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { _electron } from "playwright-core";
import yaml from "js-yaml";

const win = process.platform === "win32";
if (win) {
  assert.equal(process.env.WINDOWS_TEST_RUNNER, "github-hosted");
  assert.equal(process.env.RUNNER_OS, "Windows");
  assert.equal(process.env.GITHUB_REF_TYPE, "branch");
} else assert.equal(process.platform, "linux");

const version = JSON.parse(readFileSync("package.json")).version;
const stable = "2.1.0";
const suffix = win ? "win-x64.exe" : "linux-x86_64.AppImage";
const source = resolve(process.argv[2]);
const release = resolve(process.argv[3] || "release");
const hash = (file, algo = "sha256") => createHash(algo).update(readFileSync(file)).digest(algo === "sha512" ? "base64" : "hex");
assert.equal(hash(source), win
  ? "1ed24fac0ab280b7abb0d4c9c6bab761df8b098bf9adf73e811fb336f615c9ba"
  : "3c1a29e86ed227b6ae51a0aecc43e7fb4a21ec2059839d338b9899246513fad5");
const feed = win ? "latest.yml" : "latest-linux.yml";
const manifest = readFileSync(join(release, feed));
const { path: name, sha512, version: target } = yaml.load(manifest.toString());
assert.equal(target, version);
assert.equal(name, "caisse-bzh-" + version + "-" + suffix);
const file = join(release, name);
assert.equal(hash(file, "sha512"), sha512);
const bytes = readFileSync(file);
let cut = false, retried = false, sent = false;
const server = createServer((req, res) => {
  const path = req.url.split("?")[0];
  if (path === "/" + feed) return res.end(manifest);
  if (path !== "/" + name) return res.writeHead(404).end();
  // Simulate a server without range support, then interrupt the full transfer.
  if (req.headers.range) return res.writeHead(416).end();
  res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": bytes.length });
  if (!retried) {
    cut = true;
    res.write(bytes.subarray(0, 1048576), () => setTimeout(() => res.destroy(), 50));
  } else {
    sent = true;
    res.end(bytes);
  }
});

const dir = mkdtempSync(join(tmpdir(), "caisse-upgrade-"));
const profile = join(dir, "training");
const install = join(dir, "app");
const image = join(dir, "Caisse.AppImage");
const exe = join(install, "caisse.bzh.exe");
const uninstaller = join(install, "Uninstall caisse.bzh.exe");
const env = win ? process.env : { ...process.env, HOME: dir, XDG_CACHE_HOME: join(dir, "cache"),
  XDG_CONFIG_HOME: join(dir, "config"), APPIMAGE: image, APPIMAGE_EXTRACT_AND_RUN: "1" };
let client;

function extractLinux(folder) {
  const cwd = join(dir, folder);
  mkdirSync(cwd);
  execFileSync(image, ["--appimage-extract"], { cwd, stdio: "ignore" });
  const root = join(cwd, "squashfs-root");
  if (process.env.CAISSE_TEST_SYSTEM_SANDBOX === "1") {
    const helper = join(root, "chrome-sandbox");
    rmSync(helper);
    symlinkSync("/opt/google/chrome/chrome-sandbox", helper);
  }
  return root;
}
async function waitFor(read, description) {
  for (let i = 0; i < 300; i++) {
    if (await read()) return;
    await sleep(250);
  }
  throw Error("Timeout waiting for " + description);
}
async function launch(binary, expected) {
  client = await _electron.launch({ executablePath: binary, env, chromiumSandbox: true,
    args: ["--user-data-dir=" + profile, "--disable-gpu", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"] });
  const page = await client.firstWindow();
  assert.deepEqual(await client.evaluate(({ app }) => [app.getVersion(), app.isPackaged, app.getPath("userData")]),
    [expected, true, profile]);
  await page.locator('[data-act="prod:baguette"]').first().waitFor();
  return page;
}
const menu = () => client.evaluate(({ Menu }) => Menu.getApplicationMenu().items[0].submenu.items.map(i => i.label));
async function check() {
  await client.evaluate(({ Menu, dialog }) => {
    const item = Menu.getApplicationMenu().items[0].submenu.items.find(i => i.label.startsWith("Rechercher des mises"));
    if (!item?.enabled) throw Error("Update command unavailable");
    // Dismiss only the informational result of the manual check.
    const show = dialog.showMessageBox;
    dialog.showMessageBox = async (...args) => {
      if (args.at(-1)?.title !== "Mises à jour de caisse.bzh") return show(...args);
      dialog.showMessageBox = show;
      return { response: 0 };
    };
    item.click();
  });
}

try {
  let appDir;
  if (win) {
    assert.ok(!/\s/.test(install), "NSIS /D requires a plain path in RUNNER_TEMP");
    execFileSync(source, ["/S", "/D=" + install], { timeout: 120000 });
    appDir = install;
  } else {
    copyFileSync(source, image);
    chmodSync(image, 0o755);
    appDir = extractLinux("before");
  }
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const config = join(appDir, "resources", "app-update.yml");
  const original = yaml.load(readFileSync(config, "utf8"));
  // Preserve any publisher constraint in the original stable application.
  writeFileSync(config, yaml.dump({ ...original, provider: "generic", url: "http://127.0.0.1:" + server.address().port + "/",
    updaterCacheDirName: "caisse-upgrade-" + process.pid }));
  const before = win ? exe : image;
  const initial = hash(before);
  const old = await launch(win ? exe : join(appDir, "caisse-bzh"), stable);
  await old.evaluate(() => window.prismAot.setTheme("dark"));
  const theme = () => JSON.parse(readFileSync(join(profile, "settings.json"))).theme;
  assert.equal(theme(), "dark");
  await check();
  await waitFor(async () => cut && (await menu()).some(s => s.includes("indisponible")), "failed download");
  assert.equal(hash(before), initial);
  console.log("Interrupted at 1 MiB, stable installation unchanged");
  retried = true;
  await check();
  await waitFor(async () => sent && (await menu()).includes("Redémarrer et installer la version " + version), "retry");
  const pending = await client.evaluate(({ app }) => {
    const load = process.getBuiltinModule("node:module").createRequire(app.getAppPath() + "/package.json");
    return load("electron-updater").autoUpdater.installerPath;
  });
  assert.equal(hash(pending, "sha512"), sha512);
  if (win && process.env.WINDOWS_SIGNING_PUBLISHER) {
    execFileSync("pwsh", ["-NoProfile", "-File", "scripts/verify-windows-signature.ps1",
      "-Path", pending, "-Publisher", process.env.WINDOWS_SIGNING_PUBLISHER], { stdio: "inherit" });
  }
  // Request the real updater's silent install. Relaunch explicitly with the
  // same isolated profile instead of letting the installer open the default.
  const closed = client.waitForEvent("close", { timeout: 60000 });
  await client.evaluate(({ app }) => {
    const load = process.getBuiltinModule("node:module").createRequire(app.getAppPath() + "/package.json");
    const updater = load("electron-updater").autoUpdater;
    setTimeout(() => updater.quitAndInstall(true, false), 100);
  });
  await closed;
  client = null;
  if (win) {
    const expected = ["caisse.bzh.exe", "resources/app.asar", "resources/app-update.yml", "resources/aot/prism-worker.exe"]
      .map(f => [join(install, f), hash(join(release, "win-unpacked", f))]);
    await waitFor(() => {
      try { return existsSync(uninstaller) && expected.every(([path, digest]) => hash(path) === digest); }
      catch { return false; }
    }, "installed NSIS payload");
  } else {
    assert.equal(hash(image, "sha512"), sha512);
    appDir = extractLinux("after");
  }
  const upgraded = await launch(win ? exe : join(appDir, "caisse-bzh"), version);
  assert.equal(theme(), "dark");
  await upgraded.waitForFunction(() => getComputedStyle(document.querySelector("#app main")).backgroundColor === "rgb(15, 23, 28)");
  console.log("PASS", stable, "->", version, "retry, SHA-512, install, cold start and profile");
} finally {
  server.close();
  server.closeAllConnections();
  await client?.close();
  if (win && existsSync(uninstaller)) {
    execFileSync(uninstaller, ["/S"], { timeout: 120000 });
    await waitFor(() => !existsSync(exe), "NSIS uninstall");
  }
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
