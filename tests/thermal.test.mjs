import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { once } from "node:events";
import iconv from "iconv-lite";
import { thermalReceipt } from "../electron/thermal.mjs";
import { completedSale } from "../electron/customer-display.mjs";
import { cashDrawerKickBase64 } from "../electron/printing.mjs";
import { exchange } from "../electron/hardware.mjs";

const doc = { version: 1, kind: "sale", id: "ticket", shopId: "shop_a", source: { hash: "test", seq: 1 },
  copyNumber: 0, blocks: [{ text: "Épicerie", align: "center" }, { style: "rule" },
    { text: "2 × Galette de blé noir aux champignons de Paris", right: "12,34 €" },
    { text: "TOTAL TTC", right: "12,34 €", style: "title" }] };
const payload = { op: "settle", ticketId: "t1" };
const sale = { ticketId: "t1", total: 12.34, tip: 1, payments: [
  { method: "card", amount: 10 }, { method: "cash", amount: 3.34, change: 1.66 }] };

test("structured receipts preserve sealed text and totals on 58 and 80 mm rolls", () => {
  for (const [width, columns] of [[58, 32], [80, 48]]) {
    const bytes = Buffer.from(thermalReceipt(doc, width), "base64");
    const text = iconv.decode(bytes.subarray(5, -3), "cp858").replace(/\x1bE[\x00\x01]/g, "");
    assert.ok(text.includes("Épicerie"));
    assert.ok(text.includes("-".repeat(columns)));
    assert.ok(text.replace(/\s+/g, " ").includes(doc.blocks[2].text));
    assert.equal(text.match(/12,34 €/g).length, 2);
    for (const line of text.split("\n")) assert.ok(line.length <= columns);
  }
  assert.throws(() => thermalReceipt({ ...doc, blocks: [] }));
  const hostile = { ...doc, blocks: [{ text: "\x1bp\x00\x01\x02", right: "\x1dV\x00" }] };
  const data = Buffer.from(thermalReceipt(hostile), "base64").subarray(5, -3);
  assert.ok(!data.includes(27) && !data.includes(29));
});

test("change and tips come from the matched sale, copies cannot open a drawer", () => {
  const summary = completedSale(doc, payload, sale);
  assert.equal(summary.totalCents, 1334);
  assert.equal(summary.changeCents, 166);
  assert.equal(summary.method, "Carte + Espèces");
  assert.ok(summary.cash);
  for (const patch of [{ copyNumber: 1 }, { kind: "z" }, { kind: "refund" }])
    assert.equal(completedSale({ ...doc, ...patch }, payload, sale), null);
  for (const op of ["refund", "closeShift", "reprint"])
    assert.equal(completedSale(doc, { ...payload, op }, sale), null);
  assert.equal(completedSale(doc, payload, { ...sale, ticketId: "other" }), null);
  assert.equal(completedSale(doc, payload, { ...sale, payments: [sale.payments[0]] }).cash, false);
});

test("one local TCP printer receives the drawer pulse followed by the sealed receipt", async t => {
  const frames = [];
  const server = net.createServer(socket => {
    const chunks = [];
    socket.on("data", chunk => chunks.push(chunk));
    socket.on("end", () => {
      frames.push(Buffer.concat(chunks));
      if (frames.length === 2) server.emit("printed");
    });
  });
  t.after(() => server.close());
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const printed = once(server, "printed", { signal: AbortSignal.timeout(5000) });
  const kick = cashDrawerKickBase64(0);
  for (const data of [kick, thermalReceipt(doc, 80)]) {
    const result = await exchange({ host: "192.168.1.50", port: 9100, data, read: 0 }, {
      approve: async () => true,
      connect: () => net.connect(server.address().port, "127.0.0.1"),
    });
    assert.ok(result.ok, result.error);
  }
  await printed;
  assert.equal(frames[0].toString("base64"), kick);
  assert.ok(frames[1].includes("TOTAL TTC"));
  assert.ok(!frames[1].includes(Buffer.from(kick, "base64")));
});
