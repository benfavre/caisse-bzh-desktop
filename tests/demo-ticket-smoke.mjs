// Run with electron tests/demo-ticket-smoke.mjs. No printer, shop account or network.
import { app, BrowserWindow } from "electron";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
app.setPath("userData", process.env.SMOKE_PROFILE || mkdtempSync(join(tmpdir(), "caisse-demo-")));
app.whenReady().then(async () => {
  app.setVersion(JSON.parse(readFileSync(new URL("../package.json", import.meta.url))).version);
  const w = new BrowserWindow({ show: false, width: 320, height: 900,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
  const wc = w.webContents;
  const file = fileURLToPath(new URL("../electron/test-ticket.html", import.meta.url));
  for (const width of [72, 58]) {
    const printer = width === 72 ? "TSP100" : "Test <img> " + "X".repeat(90);
    await w.loadFile(file, { query: { printer, v: app.getVersion() } });
    wc.setBackgroundThrottling(false);
    const report = await wc.executeJavaScript(`(() => {
      const amount = s => Math.round(parseFloat(s.replace(",", ".")) * 100);
      const cells = selector => [...document.querySelectorAll(selector)].map(e => amount(e.textContent));
      const rows = [...document.querySelectorAll("tbody tr")].map(r => [...r.cells].map(c => amount(c.textContent)));
      return { printer: document.getElementById("printer").textContent, text: document.body.innerText,
        width: document.body.getBoundingClientRect().width, items: cells(".items .row :last-child"),
        amounts: cells("body > .row:not(.detail) :last-child").slice(1), rows,
        totals: cells("tfoot td:not(:first-child)"), barcode: !!document.querySelector("svg path"),
        external: document.querySelectorAll("img, a, [src], form").length };
    })()`);
    assert.equal(report.printer, printer);
    assert.equal(report.external, 0);
    assert.equal(report.text.match(/TEST · AUCUN ENCAISSEMENT/g)?.length, 2);
    assert.ok(report.text.includes("Sans valeur fiscale") && report.barcode);
    assert.ok(report.width <= 72 * 96 / 25.4 + 0.1);
    const [subtotal, discount, total, cash, change] = report.amounts;
    assert.equal(report.items.reduce((a, b) => a + b), subtotal);
    assert.equal(subtotal + discount, total);
    assert.equal(cash - total, change);
    for (const [percent, net, tax, gross] of report.rows) {
      assert.equal(Math.round(net * percent / 10000), tax);
      assert.equal(net + tax, gross);
    }
    assert.deepEqual(report.totals, [4000, 655, total]);
    for (let i = 0; i < 3; i++)
      assert.equal(report.rows.reduce((sum, row) => sum + row[i + 1], 0), report.totals[i]);
    const pdf = await wc.printToPDF({ pageSize: { width: width / 25.4, height: 245 / 25.4 },
      margins: { top: 0, bottom: 0, left: 0, right: 0 }, printBackground: true });
    assert.equal(pdf.toString("latin1").match(/\/Type\s*\/Page\b/g)?.length, 1);
    if (process.env.DEMO_OUTPUT) writeFileSync(join(process.env.DEMO_OUTPUT, "demo-" + width + ".pdf"), pdf);
    console.log("OK", width, "mm", total, "cents");
  }
  w.destroy();
  app.quit();
}).catch(error => {
  console.error(error);
  app.exit(1);
});
