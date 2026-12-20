import { test } from "node:test";
import assert from "node:assert/strict";
import {
  cleanSettings,
  cashDrawerKickBase64,
  normalizeAzertyBarcode,
  exportableSettings,
  importableSettings,
  normalizePreferencesSection,
} from "../electron/printing.mjs";
import { extractCustomerDisplayState } from "../electron/customer-display.mjs";

test("v2.1 QoL and hardware settings validate safely and reject non-private LAN IPs", () => {
  const safe = cleanSettings({
    theme: "system",
    receiptAutoPrint: "manual",
    idleLockMinutes: 5,
    kioskTouchEscape: false,
    trayEnabled: false,
    networkPrinter: { enabled: true, host: "192.168.1.90", port: 9100, width: 58 },
    cashDrawer: { enabled: true, autoOpenOnCash: false, pin: 1 },
    scanner: { enabled: true, maxIntervalMs: 140, minLength: 8, azertyNormalize: true },
    audio: { enabled: true, volume: 0.6 },
    customerDisplay: { enabled: true, displayIndex: 2 },
  });
  assert.equal(safe.theme, "system");
  assert.equal(safe.receiptAutoPrint, "manual");
  assert.equal(safe.idleLockMinutes, 5);
  assert.equal(safe.kioskTouchEscape, false);
  assert.equal(safe.trayEnabled, false);
  assert.deepEqual(safe.networkPrinter, { enabled: true, host: "192.168.1.90", port: 9100, width: 58 });
  assert.deepEqual(safe.cashDrawer, { enabled: true, autoOpenOnCash: false, pin: 1 });
  assert.deepEqual(safe.scanner, { enabled: true, maxIntervalMs: 140, minLength: 8, azertyNormalize: true });
  assert.deepEqual(safe.audio, { enabled: true, volume: 0.6 });
  assert.deepEqual(safe.customerDisplay, { enabled: true, displayIndex: 2 });

  // Rejects public IPs, loopback, out-of-range idle timeouts, and invalid enums
  const hostile = cleanSettings({
    theme: "neon",
    receiptAutoPrint: "always",
    idleLockMinutes: 999,
    networkPrinter: { enabled: true, host: "8.8.8.8", port: 22, width: 120 },
    cashDrawer: { enabled: "yes", pin: 7 },
    scanner: { maxIntervalMs: 9999, minLength: 1 },
    audio: { volume: 5 },
    customerDisplay: { displayIndex: -3 },
  });
  assert.equal(hostile.theme, "light");
  assert.equal(hostile.receiptAutoPrint, "auto");
  assert.equal(hostile.idleLockMinutes, 0);
  assert.deepEqual(hostile.networkPrinter, { enabled: false, host: "", port: 9100, width: 80 });
  assert.deepEqual(hostile.cashDrawer, { enabled: false, autoOpenOnCash: true, pin: 0 });
  assert.deepEqual(hostile.scanner, { enabled: true, maxIntervalMs: 250, minLength: 3, azertyNormalize: true });
  assert.deepEqual(hostile.audio, { enabled: true, volume: 1 });
  assert.deepEqual(hostile.customerDisplay, { enabled: false, displayIndex: 1 });
});

test("ESC/POS cash drawer kick pulse emits exact pin 0 and pin 1 commands", () => {
  assert.deepEqual([...Buffer.from(cashDrawerKickBase64(0), "base64")], [0x1b, 0x70, 0x00, 0x19, 0xfa]);
  assert.deepEqual([...Buffer.from(cashDrawerKickBase64(1), "base64")], [0x1b, 0x70, 0x01, 0x19, 0xfa]);
});

test("AZERTY barcode normalizer converts unshifted French top-row scans without mangling alphanumeric SKUs", () => {
  assert.equal(normalizeAzertyBarcode("&é\"'(-è_çà"), "1234567890");
  assert.equal(normalizeAzertyBarcode("\"à&è-ààà&é\"'("), "3017600012345");
  assert.equal(normalizeAzertyBarcode("3017620422003"), "3017620422003");
  assert.equal(normalizeAzertyBarcode("SKU-BAG-42"), "SKU-BAG-42");
});

test("till configuration export/import strips host-specific bounds/scope and rejects invalid files", () => {
  const orig = cleanSettings({
    printer: "EPSON_TM_T88",
    theme: "dark",
    zoom: 1.2,
    scope: "lbqc_secret_slug",
    lastVersion: "2.0.1",
    bounds: { x: 100, y: 100, width: 1280, height: 800, maximized: true },
    scanner: { enabled: true, maxIntervalMs: 140, minLength: 6, azertyNormalize: true },
  });
  const exported = exportableSettings(orig);
  assert.equal(exported.format, "caisse-bzh-till-config-1");
  assert.equal("bounds" in exported.settings, false);
  assert.equal("scope" in exported.settings, false);
  assert.equal("lastVersion" in exported.settings, false);

  const imported = importableSettings(JSON.stringify(exported));
  assert.equal(imported.printer, "EPSON_TM_T88");
  assert.equal(imported.theme, "dark");
  assert.equal(imported.zoom, 1.2);
  assert.equal(imported.scanner.maxIntervalMs, 140);

  assert.throws(() => importableSettings('{"format":"wrong","settings":{}}'), /Invalid till configuration/);
  assert.throws(() => importableSettings("not-json"));
});

test("customer display state extraction tracks idle, live cart lines, and recent thanks screen", () => {
  const idle = extractCustomerDisplayState(null, { shopName: "Boulangerie Quimper", theme: "light" });
  assert.equal(idle.mode, "idle");
  assert.equal(idle.shopName, "Boulangerie Quimper");

  const cart = extractCustomerDisplayState({
    checkpoint: {
      draft: {
        lines: [
          { name: "Baguette Tradition", qty: 2, unitCents: 130 },
          { name: "Croissant", qty: 1, totalCents: 140 },
        ],
        totalCents: 400,
      },
    },
  }, { shopName: "Boulangerie Quimper", theme: "dark" });
  assert.equal(cart.mode, "cart");
  assert.equal(cart.theme, "dark");
  assert.equal(cart.lines.length, 2);
  assert.equal(cart.lines[0].lineCents, 260);
  assert.equal(cart.totalCents, 400);

  const thanks = extractCustomerDisplayState({ checkpoint: { draft: { lines: [] } } }, {
    shopName: "Boulangerie Quimper",
    lastSale: { totalCents: 400, changeCents: 600, method: "Espèces", at: Date.now() },
  });
  assert.equal(thanks.mode, "thanks");
  assert.equal(thanks.lastSale.changeCents, 600);
});

test("preferences section normalizer maps legacy aliases and never yields a blank panel", () => {
  assert.equal(normalizePreferencesSection("printers"), "printing");
  assert.equal(normalizePreferencesSection("drawer"), "printing");
  assert.equal(normalizePreferencesSection("labels"), "labels");
  assert.equal(normalizePreferencesSection("tpe"), "devices");
  assert.equal(normalizePreferencesSection("diagnostics"), "system");
  assert.equal(normalizePreferencesSection("nonexistent"), "general");
});
