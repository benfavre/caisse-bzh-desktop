import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadSettings, saveSettings, printOptions, printProfile, changePrintProfile, cleanSettings, demoPdfOptions } from "../electron/printing.mjs";

test("silent printing only on a chosen printer that exists", () => {
  const printers = [{ name: "EPSON_TM_T20" }, { name: "Office" }];
  assert.deepEqual(printOptions({ printer: "EPSON_TM_T20" }, printers).silent, true);
  assert.equal(printOptions({ printer: "EPSON_TM_T20" }, printers).deviceName, "EPSON_TM_T20");
  assert.equal(printOptions({ printer: "" }, printers).silent, false);
  assert.equal(printOptions({ printer: "Unplugged" }, printers).silent, false, "a removed printer falls back to the dialog");
});
test("settings persist and a corrupt file falls back to defaults", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "cbzh-"));
  const f = path.join(dir, "settings.json");
  assert.equal((await loadSettings(f)).printer, "");
  await saveSettings(f, { printer: "EPSON_TM_T20", kiosk: true, junk: 1 });
  assert.deepEqual([(await loadSettings(f)).printer, (await loadSettings(f)).kiosk], ["EPSON_TM_T20", true]);
  await writeFile(f, "{not json");
  assert.equal((await loadSettings(f)).printer, "");
});
test("new settings are validated and default safely", async () => {
  const c = cleanSettings({ keepAwake: "no", zoom: 99, autostart: 1, lastVersion: "1.0.0; rm -rf /", bounds: { x: 0, y: 0, width: 50, height: 50 } });
  assert.equal(c.keepAwake, true, "screen kept awake unless explicitly disabled");
  assert.equal(c.zoom, 3);
  assert.equal(c.autostart, false);
  assert.equal(c.lastVersion, "");
  assert.equal(c.bounds, null, "absurd window size ignored");
  assert.deepEqual(cleanSettings({ bounds: { x: 10, y: 20, width: 1200, height: 800, maximized: true } }).bounds, { x: 10, y: 20, width: 1200, height: 800, maximized: true });
});
test("saved window reopens only on a connected screen", async () => {
  const { visibleBounds } = await import("../electron/printing.mjs");
  const b = { x: 2000, y: 100, width: 1200, height: 800, maximized: false };
  assert.equal(visibleBounds(b, [{ x: 0, y: 0, width: 1920, height: 1080 }]), null, "second screen unplugged");
  assert.deepEqual(visibleBounds(b, [{ x: 0, y: 0, width: 1920, height: 1080 }, { x: 1920, y: 0, width: 1920, height: 1080 }]), b);
});
test("linux autostart entry quotes the AppImage path", async () => {
  const { autostartDesktopEntry } = await import("../electron/printing.mjs");
  const e = autostartDesktopEntry('/home/a b/caisse "x" $HOME.AppImage');
  assert.match(e, /^Exec="\/home\/a b\/caisse \\"x\\" \\\$HOME\.AppImage"$/m);
  assert.match(e, /^Type=Application$/m);
});
test("start page setting is validated", async () => {
  assert.equal(cleanSettings({}).startPage, "caisse");
  assert.equal(cleanSettings({ startPage: "cuisine" }).startPage, "cuisine");
  assert.equal(cleanSettings({ startPage: "../evil" }).startPage, "caisse");
  assert.equal(cleanSettings({ startPage: "controle" }).startPage, "controle", "R2: a computer at a museum entrance");
  assert.equal(cleanSettings({ startPage: "fiscal" }).startPage, "caisse", "a shortcut is not a start page");
});


function configure(settings, patch) {
  for (const [key, value] of Object.entries(patch))
    settings = { ...settings, printerProfiles: changePrintProfile(settings, { name: settings.printer, key, value }) };
  return settings;
}

test("paper, confirmation, margins and copies are retained per queue and can be reset independently", async () => {
  const file = path.join(await mkdtemp(path.join(tmpdir(), "print-settings-")), "settings.json");
  const printers = [{ name: "Star" }, { name: "Office" }];
  let settings = configure(cleanSettings({ printer: "Star" }),
    { paper: "58", length: 300, copies: 3, color: "mono", background: false, confirm: true });
  settings = configure({ ...settings, printer: "Office" }, { paper: "A4", margins: "default", color: "color" });
  await saveSettings(file, settings);
  settings = await loadSettings(file);
  assert.deepEqual(printOptions(settings, printers), {
    silent: true, deviceName: "Office", pageSize: "A4", color: true, printBackground: true, margins: { marginType: "default" },
  });
  settings.printer = "Star";
  assert.deepEqual(printOptions(settings, printers), {
    silent: false, deviceName: "Star", pageSize: { width: 58000, height: 300000 },
    color: false, copies: 3, margins: { marginType: "none" }, printBackground: false,
  });
  assert.equal(printOptions(settings, printers, { demo: true }).copies, undefined);
  settings = configure(settings, { reset: true });
  assert.equal(printProfile(settings).copies, 1);
  assert.equal(printOptions(settings, printers).silent, false, "reset keeps explicit confirmation");
  assert.equal(printProfile({ ...settings, printer: "Office" }).paper, "A4");
});

test("disappearing queues never send multiple copies or the old format to a fallback printer", () => {
  const settings = configure({ printer: "Star" }, { paper: "80", copies: 2 });
  assert.deepEqual(printOptions(settings, []), { silent: false, printBackground: true });
  const dialog = configure({ ...settings, printer: "" }, { paper: "A4" });
  assert.deepEqual(printOptions(dialog, []), { silent: false, printBackground: true, pageSize: "A4" });
  const driver = configure(settings, { paper: "driver", margins: "printableArea" });
  const opts = printOptions(driver, [{ name: "Star" }]);
  assert.equal(opts.usePrinterDefaultPageSize, true);
  assert.equal(opts.pageSize, undefined);
  assert.equal(opts.margins.marginType, "printableArea");
});

test("format changes cannot enable unchecked options, send to a stale queue or set an unsafe copy count", () => {
  const settings = cleanSettings({ printer: "A", printerProfiles: [null,
    { name: "A", copies: 500, paper: "A0", color: "bad", margins: "custom", length: -1 }] });
  assert.deepEqual(printProfile(settings), printProfile({ printer: "A" }));
  for (const [key, value] of [["copies", 99], ["paper", "71"], ["confirm", "false"], ["length", 0], ["__proto__", {}]])
    assert.throws(() => configure(settings, { [key]: value }), /Invalid print setting/);
  assert.throws(() => changePrintProfile(settings, { name: "B", key: "copies", value: 2 }), /Printer changed/);
});

test("receipt widths are in microns for native jobs and inches for demo PDF", () => {
  for (const width of [58, 80]) {
    const settings = configure({ printer: "" }, { paper: String(width), length: 250 });
    assert.deepEqual(printOptions(settings).pageSize, { width: width * 1000, height: 250000 });
    assert.deepEqual(demoPdfOptions(printProfile(settings)).pageSize, { width: width / 25.4, height: 250 / 25.4 });
  }
});
