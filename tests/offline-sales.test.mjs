import test from "node:test";
import assert from "node:assert/strict";
import { createHash, verify } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MerchantBridge } from "../electron/merchant-bridge.mjs";
import { createJournal, nativeMessage } from "../electron/journal.mjs";
import { AotWorkerHost, resolveAotDir } from "../electron/aot-worker.mjs";
import { receiptHtml } from "../electron/receipt.mjs";
const K = globalThis.CaisseKernel;
const shop = { id: "shop_demo", name: "Test" };
const staff = { id: "staff_test", name: "Test", role: "cashier" };
const establishment = { name: shop.name, kind: "restaurant",
  categories: [{ id: "food", name: "Galettes", vat: 0.1 }],
  menu: [{ id: "gal", catId: "food", name: "Galette", price: 9.5, vat: 0.1 }],
  floor: { width: 800, height: 500, sections: [], tables: [] }, features: { floor: false, kitchen: false } };
const ticket = (id = "tk_1") => ({ id, type: "counter", lines: [
  { lineId: "ln_test", itemId: "gal", name: "Galette", qty: 1, unit: 9.5, vat: 0.1, mods: [] },
] });
const boot = { shop, shops: [shop], staff, establishment, liveMerchant: true,
  state: { training: true, shift: { open: true, openedAt: new Date().toISOString(), float: 100 },
    sales: [], tickets: {}, tables: {}, summary: { salesCount: 0 } } };
const registerId = "off_1234567890";
const genesis = K.chainStart(shop.id, registerId).head;
const chainKey = "b".repeat(64);
const pay = (id = "tk_1") => ({ op: "settle", ticketId: id, payments: [{ method: "cash", amount: 9.5 }] });
const register = async (b, payload, offlineTicket) =>
  (await b.handle({ op: "merchant/register", payload, offlineTicket })).data.j;
const draft = (b, id) => register(b, { op: "saveTicket", ticket: ticket(id) });
const settle = (b, id) => register(b, pay(id), { ...ticket(id), total: 9.5 });

async function fixture(t, changes = {}) {
  const dir = mkdtempSync(join(tmpdir(), "caisse-offline-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const f = { dir, offline: false, sent: [], prints: [], messages: [], ack: genesis, ...changes };
  const safeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: str => Buffer.from(Buffer.from(str).toString("base64")),
    decryptString: buf => Buffer.from(buf.toString(), "base64").toString(),
  };
  f.request = async (url, init) => {
    if (f.offline) throw Error("offline");
    const path = new URL(url).pathname;
    const body = init.body ? JSON.parse(init.body) : null;
    if (path === "/api/offline/rules") return Response.json({ ok: true, shopId: shop.id,
      rules: { v: 1, stock: "refuse", loyalty: "later", ...f.rules } });
    if (path === "/api/offline/lease") {
      f.leaseRequest = body;
      if (f.denied) return Response.json({ ok: false, error: f.denied }, { status: 403 });
      return Response.json({ ok: true, serverTime: new Date().toISOString(), ack: f.ack,
        rev: "menu1", provNext: f.ack.seq + 1, establishment: f.establishment || establishment, chainKey,
        native: { on: !!body.nativePub }, lease: { id: "lease_test", shopId: shop.id, registerId, code: "TEST",
          validUntil: new Date(Date.now() + 3600000).toISOString(), mac: "a".repeat(64), training: true,
          staff, limits: { maxSales: 50, methods: ["cash", "card"], ...f.limits }, ...f.lease } });
    }
    f.sent.push({ path, body, headers: init.headers });
    if (path === "/api/offline/sync") {
      if (f.sync) return f.sync(body);
      const e = body.entries.at(-1);
      f.ack = { seq: e.localSeq, hash: e.hash };
      return Response.json({ ok: true, ack: f.ack, results: body.entries.map(e => ({
        localSeq: e.localSeq, status: "sealed", fiscalNo: e.localSeq + 40 })) });
    }
    if (f.onlineReply) return f.onlineReply(body);
    throw Error("unexpected request");
  };
  f.open = async () => {
    const b = new MerchantBridge({ dataDir: dir, safeStorage, fetchImpl: f.request, offline: () => f.offline,
      journal: createJournal({ dir: join(dir, "journal"), safeStorage }),
      onPrintReceipt: doc => { f.prints.push(doc); if (f.jam) throw Error("jam"); },
      onToast: msg => f.messages.push(msg) });
    const cached = await b.restoreCachedForInstantBoot();
    if (cached) f.recovered = cached.boot;
    else {
      b.session = { ready: true, shop: shop.id, staffId: staff.id, cookie: "test", summary: { shop, staff } };
      b.saveSession(b.session);
      b.saveCachedBoot(shop.id, b.session.summary, boot);
      await b.outbox.prepare(boot, true);
    }
    return b;
  };
  f.bridge = await f.open();
  f.offline = true;
  return f;
}

test("pinned public kernel checksum", () => {
  const src = readFileSync(new URL("../electron/vendor/offline-kernel.js", import.meta.url));
  assert.equal(createHash("sha256").update(src).digest("hex"), "2a4339e312a2f7ddbafca5b71f20992f0382416f471afea6473d67b964a8e1de");
});

test("signed sale survives a printer fault, restart, duplicate actions and a lost acknowledgement", async t => {
  const f = await fixture(t, { jam: true }), b = f.bridge;
  assert.equal(b.statusSummary().offlineSales.ready, true);
  assert.equal((await draft(b)).offlineQueued, true);
  const [sale, again] = await Promise.all([settle(b), settle(b)]);
  assert.equal(sale.offline, true);
  assert.equal(again.error, "already_paid");
  assert.equal(sale.sale.vat[0].tva, 0.86);
  assert.equal(sale.sale.fiscalNo, undefined);
  assert.match(receiptHtml(f.prints[0]), /TICKET PROVISOIRE H-TEST-000001/);
  assert.equal(f.prints.length, 1);
  assert.equal(f.sent.length, 0);
  assert.ok(!JSON.stringify(sale).includes(chainKey));
  assert.ok(!JSON.stringify(b.statusSummary()).includes(f.leaseRequest.regSecret));
  const next = await f.open();
  assert.equal(next.statusSummary().offlineSales.pending.length, 1);
  assert.equal((await draft(next)).error, "already_paid");
  assert.equal((await register(next, { op: "closeShift" })).error, "sales_pending");
  f.offline = false;
  f.sync = () => { throw Error("response dropped"); };
  assert.equal(await next.flushOfflineQueue(true), 0);
  assert.equal(next.statusSummary().offlineSales.pending.length, 1);
  const req = f.sent[0], e = req.body.entries[0];
  assert.equal(req.path, "/api/offline/sync");
  assert.equal(req.headers.Cookie, "test");
  assert.equal(K.verifyEntry(e, genesis, chainKey).ok, true);
  assert.ok(verify("sha256", nativeMessage(shop.id, registerId, 1, e.hash),
    { key: Buffer.from(f.leaseRequest.nativePub, "hex"), format: "der", type: "spki" }, Buffer.from(e.nsig, "hex")));
  f.sync = null;
  const restarted = await f.open();
  assert.equal(await restarted.flushOfflineQueue(true), 1);
  assert.deepEqual(f.sent[1].body, req.body);
  assert.equal(restarted.statusSummary().offlineSales.recent[0].fiscalNo, 41);
  assert.equal((await draft(await f.open())).error, "already_paid");
  assert.equal(f.sent.length, 2);
});

test("only matching acknowledgement prefixes advance, held sales stay visible for review", async t => {
  const f = await fixture(t), b = f.bridge;
  for (const id of ["tk_1","tk_2"]) {
    await draft(b, id);
    assert.ok((await settle(b, id)).offline);
  }
  f.offline = false;
  f.sync = body => Response.json({ ok: true, ack: { seq: 2, hash: "a".repeat(64) },
    results: body.entries.map(e => ({ localSeq: e.localSeq, status: "sealed" })) });
  assert.equal(await b.flushOfflineQueue(), 0);
  assert.equal(b.statusSummary().offlineSales.pending.length, 2);
  f.sync = body => Response.json({ ok: true, ack: { seq: 1, hash: body.entries[0].hash },
    results: [{ localSeq: 1, status: "held", reason: "sale_check" }] });
  assert.equal(await b.flushOfflineQueue(), 1);
  const restarted = await f.open();
  assert.equal(restarted.statusSummary().offlineSales.pending.length, 1);
  assert.equal(restarted.statusSummary().offlineSales.held.length, 1);
  assert.ok(!JSON.stringify(restarted.statusSummary()).includes("nsig"));
  f.sync = null;
  assert.equal(await restarted.flushOfflineQueue(true), 1);
  assert.equal(f.sent.at(-1).body.entries[0].localSeq, 2);
  assert.equal(restarted.statusSummary().offlineSales.held.length, 1);
});

test("offline settlement enforces scope, shop limits, receipts and exact payment cents", async t => {
  for (const [options, error] of [
    [{ denied: "real_scope_closed" }, "real_scope_closed"],
    [{ lease: { staff: { ...staff, id: "someone_else" } } }, "operator"],
    [{ lease: { training: false } }, "operator"],
    [{ lease: { shopId: "shop_other" } }, "unprepared"],
    [{ lease: { validUntil: "2000-01-01" } }, "unprepared"],
    [{ limits: { maxSales: 0 } }, "limit"],
    [{ limits: { maxCashCents: 949 } }, "limit"],
    [{ limits: { cashUnitMaxCents: 950 } }, "limit"],
    [{ limits: { methods: ["card"] } }, "method"],
    [{ rules: { saleMaxEur: 9 } }, "limit"],
    [{ establishment: { ...establishment, menu: [{ ...establishment.menu[0], nativeStockTracked: true }] } }, "stock"],
  ]) {
    const f = await fixture(t, options);
    await draft(f.bridge);
    assert.equal((await settle(f.bridge)).error, error);
    assert.equal(f.prints.length + f.sent.length, 0);
    assert.equal(f.bridge.statusSummary().pendingQueue, 1);
  }
  const f = await fixture(t);
  await draft(f.bridge);
  for (const amount of [9.499, 9.49, 9.51, -1, null]) {
    const bad = { ...pay(), payments: [{ method: "cash", amount }] };
    assert.equal((await register(f.bridge, bad, { ...ticket(), total: 9.5 })).error, "amount");
  }
  assert.equal((await register(f.bridge, pay(), { ...ticket(), total: 9.49 })).error, "amount");
  assert.equal(f.prints.length, 0);
  const mixed = await register(f.bridge, { ...pay(), tip: 1, payments: [
    { method: "cash", amount: 5, tendered: 10 }, { method: "card", amount: 5.5 },
  ] }, { ...ticket(), total: 9.5 });
  assert.equal(mixed.sale.payments[0].change, 5);
  assert.equal(mixed.sale.tip, 1);
});

test("a failed commit keeps the draft, a crash after commit cannot resurrect it", async t => {
  const f = await fixture(t), b = f.bridge;
  await draft(b);
  const write = b.outbox.sales.store.write;
  b.outbox.sales.store.write = () => { throw Error("disk full"); };
  assert.equal((await settle(b)).error, "storage_unavailable");
  assert.equal(f.prints.length, 0);
  assert.equal(b.statusSummary().pendingQueue, 1);
  b.outbox.sales.store.write = write;
  b.outbox.save = () => { throw Error("crash during cleanup"); };
  assert.equal((await settle(b)).ok, true);
  const next = await f.open();
  assert.equal(next.statusSummary().pendingQueue, 0);
  assert.deepEqual(f.recovered.state.tickets, {});
  assert.equal((await settle(next)).error, "already_paid");
  f.offline = false;
  assert.equal(await next.flushOfflineQueue(true), 1);
  assert.deepEqual(f.sent.map(r => r.path), ["/api/offline/sync"]);
  writeFileSync(join(f.dir, "offline-sales-shop_demo.bin"), "torn");
  const broken = await f.open();
  assert.equal((await draft(broken, "tk_other")).error, "storage_unavailable");
  assert.equal(broken.statusSummary().storageError, true);
});

test("an uncertain online payment never falls through to a local sale", async t => {
  const f = await fixture(t), b = f.bridge;
  f.offline = false;
  f.onlineReply = body => {
    if (body.op === "saveTicket") return Response.json({ ok: true });
    throw Error("timeout after transmission");
  };
  await draft(b);
  assert.equal((await settle(b)).error, "payment_uncertain");
  f.offline = true;
  const next = await f.open();
  assert.equal((await draft(next)).error, "payment_uncertain");
  assert.equal((await settle(next)).error, "payment_uncertain");
  assert.equal(f.prints.length, 0);
  assert.equal(next.statusSummary().offlineSales.pending.length, 0);
});

function action(node, name) {
  if (!Array.isArray(node)) return -1;
  if (node[1]?.["data-act"] === name && node[3] >= 0) return node[3];
  for (const c of node[2] || []) {
    const i = action(c, name);
    if (i >= 0) return i;
  }
  return -1;
}

test("compiled Electron worker completes a real merchant checkout with the network disabled", async t => {
  const aot = resolveAotDir({ appPath: process.cwd(), isPackaged: false });
  if (!aot) return t.skip("Build the native register to run the checkout integration test");
  const f = await fixture(t);
  const host = new AotWorkerHost({ ...aot, onRequest: f.bridge });
  try {
    await host.setViewport(1366, false);
    let frame = await host.dispatch({ tab: 0, trainingTools: true, merchantBoot: { ...boot, offlineCached: true } });
    for (const name of ["quick","prod:gal","topay","pm:cash","cash-ok","settle"]) {
      const index = action(frame.tree, name);
      assert.ok(index >= 0, name);
      frame = await host.dispatch({ index, page: frame.active || 0 });
    }
    assert.equal(f.prints.length, 1, f.messages.join(" "));
    assert.ok(JSON.stringify(frame.tree).includes("H-TEST-000001"));
    assert.equal(f.sent.length, 0);
    assert.equal(f.bridge.statusSummary().offlineSales.pending.length, 1);
  } finally { await host.close(); }
});

test("network loss during draft save enables local checkout, a rejected save does not", async t => {
  const f = await fixture(t), b = f.bridge;
  f.offline = false;
  f.onlineReply = () => { throw Error("offline"); };
  assert.equal((await draft(b)).offlineQueued, true);
  assert.equal((await settle(b)).offline, true);
  assert.deepEqual(f.sent.map(r => r.body.op), ["saveTicket"]);
  const other = await fixture(t);
  other.offline = false;
  other.onlineReply = () => Response.json({ ok: false, error: "forbidden" }, { status: 403 });
  assert.equal((await draft(other.bridge)).error, "forbidden");
  other.offline = true;
  await draft(other.bridge);
  assert.equal((await settle(other.bridge)).error, "drafts_pending");
  assert.equal(other.prints.length, 0);
});

test("stale tabs, clock rollback and expired leases fail closed without losing the draft", async t => {
  const f = await fixture(t), b = f.bridge;
  await draft(b);
  const stale = ticket();
  stale.lines[0].qty = 2;
  assert.equal((await register(b, pay(), { ...stale, total: 9.5 })).error, "amount");
  const sales = b.outbox.sales;
  const m = sales.record;
  await sales.save({ ...m, floor: Date.now() + 180000 });
  assert.equal((await settle(b)).error, "clock");
  await sales.save({ ...m, lease: { ...m.lease, validUntil: "2000-01-01" } });
  assert.equal((await settle(b)).error, "expired");
  assert.equal(f.prints.length, 0);
  assert.equal(b.statusSummary().pendingQueue, 1);
});

test("long outages drain in ordered batches under one sync id", async t => {
  const f = await fixture(t), b = f.bridge;
  for (let i=0; i<21; i++) {
    await draft(b, "tk_" + i);
    assert.ok((await settle(b, "tk_" + i)).ok);
  }
  f.offline = false;
  assert.deepEqual(await Promise.all([b.flushOfflineQueue(), b.flushOfflineQueue()]), [21, 0]);
  assert.deepEqual(f.sent.map(r => r.body.entries.length), [20,1]);
  assert.equal(f.sent[0].body.syncId, f.sent[1].body.syncId);
  assert.equal(K.verifyLocalChain(f.sent.flatMap(r => r.body.entries), genesis, chainKey).ok, true);
});
