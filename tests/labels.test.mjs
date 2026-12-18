import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { cleanLabels, changeLabelSetting, LABEL_FORMATS, labelOptions, labelPdfOptions } from "../electron/labels.mjs";
import { cleanSettings, printOptions } from "../electron/printing.mjs";
import { isLabelPage, workstationUrl } from "../electron/security.mjs";

const printers = [{ name: "Zebra" }, { name: "Star" }];
test("stock routes keep the active shop and exclude other documents", () => {
  const pos = "https://caisse.bzh/app/s/shop_1/pos";
  assert.equal(workstationUrl("labels", "shop_1"), pos + "/stock/etiquettes");
  assert.equal(workstationUrl("labelHardware", "shop_1"), pos + "/peripheriques/autres");
  assert.equal(isLabelPage(pos + "/stock/etiquettes/?doc=demo"), true);
  assert.equal(isLabelPage("https://caisse.bzh/app/pos/stock/etiquettes"), true);
  for (const url of [pos, pos + "/stock/etiquettes/other", pos + "/other/pos/stock/etiquettes",
    "https://example.com/app/pos/stock/etiquettes", "https://caisse.bzh/app/stock/etiquettes"])
    assert.equal(isLabelPage(url), false);
});

test("label paper follows the editor, with one job copy independent of the till", () => {
  const s = cleanSettings({ printer: "Star", printerProfiles: [{ name: "Star", copies: 3 }],
    labels: { printer: "Zebra", format: "r-50x30", confirm: false } });
  for (const [id, f] of Object.entries(LABEL_FORMATS)) {
    const job = labelOptions(s.labels, id, printers);
    assert.equal(job.deviceName, "Zebra");
    assert.equal(job.silent, true);
    assert.equal(job.copies, 1);
    assert.equal(job.color, false);
    assert.deepEqual(job.pageSize, f.sheet ? "A4" : { width: f.width * 1000, height: f.height * 1000 });
    assert.deepEqual(labelPdfOptions(id).pageSize, f.sheet ? "A4" : { width: f.width / 25.4, height: f.height / 25.4 });
  }
  assert.equal(printOptions(s, printers).copies, 3);
  assert.equal(printOptions(s, printers).deviceName, "Star");
});

test("confirmation is required on a new or missing queue, even with driver paper", () => {
  const labels = cleanLabels({ printer: "Zebra", confirm: false, driverPaper: true });
  const selected = labelOptions(labels, "r-40x30", printers);
  assert.equal(selected.usePrinterDefaultPageSize, true);
  assert.equal(selected.pageSize, undefined);
  const missing = labelOptions(labels, "r-40x30", [printers[1]]);
  assert.equal(missing.silent, false);
  assert.equal(missing.deviceName, undefined);
  assert.equal(missing.usePrinterDefaultPageSize, undefined);
  assert.equal(changeLabelSetting(labels, "printer", "Star", printers).confirm, true);
  assert.equal(cleanSettings({ printer: "Star" }).labels.printer, "");
});

test("only installed queues, recognized layouts and typed options can be saved", () => {
  const defaults = cleanLabels();
  assert.deepEqual(cleanLabels({ format: "constructor", confirm: "false", mono: 0, printer: 1 }), defaults);
  for (const [key, value] of [["format", "__proto__"], ["format", "A3"], ["printer", "Missing"],
    ["mono", 1], ["confirm", "no"], ["copies", 99]])
    assert.throws(() => changeLabelSetting(defaults, key, value, printers));
  assert.throws(() => labelOptions(defaults, "constructor", printers));
  assert.throws(() => labelPdfOptions("unknown"));
});

test("the self-contained test label permits only its own inline script", () => {
  const html = readFileSync(new URL("../electron/test-label.html", import.meta.url), "utf8").replaceAll("\r\n", "\n");
  const script = html.match(/<script>([\s\S]+?)<\/script>/)[1];
  assert.ok(html.includes("script-src 'sha256-" + createHash("sha256").update(script).digest("base64") + "'"));
  assert.equal(script.match(/const bits = "([01]+)"/)[1].length, 95);
});
