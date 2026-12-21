import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { MerchantBridge } from "../electron/merchant-bridge.mjs";
import { BrowserMerchantBridge } from "../web/web-bridge.mjs";
import { RegisterOutbox } from "../electron/register-outbox.mjs";
import { receiptHtml, printOutcome } from "../electron/receipt.mjs";

const session = () => ({ shop: "shop_a", cookie: "test", staffId: "alex", ready: true });
const draft = { op: "saveTicket", ticket: { id: "ticket-1", lines: [{ qty: 1 }] } };
const pay = { op: "settle", ticketId: "ticket-1" };
const ok = { ok: true, shop: { id: "shop_a" } };
const sealed = { ...ok, sale: { ticketId: pay.ticketId, seq: 1, hash: "a".repeat(64) } };
const doc = { version: 1, id: "r", shopId: "shop_a", source: sealed.sale,
  blocks: [{ text: "<shop>" }, { text: "TOTAL", right: "12,34 €" }] };
const register = async (b, payload) => (await b.handle({ op: "merchant/register", payload })).data;

function fixture(t, web) {
  const dir = mkdtempSync(join(tmpdir(), "caisse-outbox-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = new Map(), calls = [], notices = [];
  let result = null, serial = Promise.resolve();
  const request = async (_url, init) => {
    const headers = web ? Object.fromEntries(JSON.parse(init.body)[1].headers) : init.headers;
    calls.push(headers["Idempotency-Key"]);
    if (!result) throw new Error("offline");
    const [status, value] = result, body = typeof value === "string" ? value : JSON.stringify(value);
    return web ? Response.json({ value: { status, headers: [], body } }) : new Response(body, { status });
  };
  if (web) {
    for (const [k, value] of Object.entries({
      localStorage: { getItem: k => db.get(k) ?? null, setItem: (k,v) => db.set(k,v), removeItem: k => db.delete(k) },
      document: { querySelector: () => null }, fetch: request,
      navigator: { onLine: true, locks: { request: (_, work) => (serial = serial.then(work, work)) } },
    })) {
      const old = Object.getOwnPropertyDescriptor(globalThis, k);
      Object.defineProperty(globalThis, k, { value, configurable: true });
      t.after(() => old ? Object.defineProperty(globalThis, k, old) : delete globalThis[k]);
    }
  }
  return { calls, notices, dir, db, respond: (status, data) => { result = [status, data]; },
    open() {
      const opts = { dataDir: dir, fetchImpl: request, onToast: text => notices.push(text),
        onPrintReceipt: async () => { throw Error("paper jam"); }, log: { warn() {} } };
      const b = web ? new BrowserMerchantBridge(opts) : new MerchantBridge(opts);
      b.session = session();
      return b;
    } };
}

for (const web of [false, true]) {
  const name = web ? "PWA" : "Electron";
  test(name + " retains rejections and malformed replies, then replays once with the same key", async t => {
    const f = fixture(t, web);
    const b = f.open();
    assert.equal((await register(b, draft)).j.offlineQueued, true);
    for (const [status, body] of [[401,ok], [403,ok], [409,ok], [422,ok], [429,ok], [500,ok],
      [200, "{}"], [200,"<html>"], [200,{ ok:false }], [200,{ok:true, shop:{id:"other"}}], [202,{...ok, offlineQueued:true}]]) {
      f.respond(status, body);
      const next = f.open();
      assert.equal(await next.flushOfflineQueue(true), 0);
      assert.equal(next.outbox.status("shop_a").pendingQueue, 1);
    }
    const restored = f.open();
    f.respond(200, ok);
    assert.deepEqual(await Promise.all([restored.flushOfflineQueue(true), restored.flushOfflineQueue(true)]), [1,0]);
    assert.equal(f.calls.length, 13);
    assert.ok(f.calls[0]);
    assert.equal(new Set(f.calls).size, 1);
    assert.equal(f.open().outbox.status("shop_a").pendingQueue, 0);
  });
  test(name + " survives 201 edits, restores pending tickets, respects operator and shop, blocks settlement", async t => {
    const f = fixture(t, web), b = f.open();
    for (let n = 0; n < 201; n++)
      assert.equal((await register(b, { ...draft, ticket: {id: "t"+n} })).status, 202);
    const next = f.open();
    assert.equal(next.outbox.status("shop_a").pendingQueue, 201);
    assert.equal((await register(next, pay)).j.error, "drafts_pending");
    assert.equal(Object.keys(next.outbox.recover({shop:ok.shop,state:{tickets:{}}}).state.tickets).length, 201);
    next.session.shop = "other";
    assert.equal(await next.flushOfflineQueue(true), 0);
    next.session.shop = "shop_a";
    next.session.staffId = "other";
    assert.equal(await next.flushOfflineQueue(true), 0);
    assert.equal(f.calls.length, 1);
  });
  test(name + " requires explicit review before archiving a rejected draft", async t => {
    const f = fixture(t, web), b = f.open();
    f.respond(409, {ok:false, error:"conflict"});
    assert.equal((await register(b, draft)).status, 409);
    assert.equal(await b.flushOfflineQueue(), 0);
    const row = b.outbox.status("shop_a").pending[0];
    assert.ok(row.rejectedId);
    assert.ok(await b.outbox.reviewed("draft:" + row.rejectedId));
    assert.equal(f.open().outbox.status("shop_a").pendingQueue, 0);
  });
  test(name + " uncertain sale stays blocked through restart, print errors never invite another charge", async t => {
    const f = fixture(t, web);
    assert.equal((await register(f.open(), pay)).j.error, "payment_uncertain");
    const b = f.open();
    assert.equal((await register(b, pay)).j.error, "payment_uncertain");
    assert.equal(f.calls.length, 1);
    for (const reply of [[409,{}], [200,ok], [200,{...sealed,sale:{...sealed.sale,ticketId:"wrong"}}]]) {
      assert.ok(await b.outbox.reviewed(b.outbox.status("shop_a").payments[0].id));
      f.respond(...reply);
      assert.equal((await register(b, pay)).j.error, "payment_uncertain");
    }
    assert.ok(await b.outbox.reviewed(b.outbox.status("shop_a").payments[0].id));
    f.respond(200, { ...sealed, nativePrint: doc });
    assert.equal((await register(b, pay)).j.ok, true);
    assert.equal(f.open().outbox.status("shop_a").payments.length, 0);
    assert.match(f.notices.at(-1), /validée/);
  });
}

test("unreadable journal and quota errors fail before transmission", async () => {
  for (const raw of ["{", "{}", null]) {
    const s = session();
    let sends = 0;
    const queue = new RegisterOutbox({session:()=>s, load:()=>raw, save(){throw Error("disk full");}, send(){sends++;}});
    assert.equal((await queue.submit(draft)).status, 507);
    assert.equal((await queue.submit(pay)).status, 507);
    assert.equal(sends,0);
    assert.ok(queue.status(s.shop).storageError);
  }
});
test("Concert timeout blocks another debit after restart and never auto-replays", async t => {
  const f = fixture(t, false);
  let count = 0;
  const charge = async () => { count++; throw Error("lost reply"); };
  const msg = { idempotencyKey:"shop_a:ticket-1:1234:0", cents:1234, msg:"test" };
  for (let i=0; i<2; i++) assert.equal((await f.open().outbox.concert(msg,charge)).error,"payment_uncertain");
  assert.equal(count,1);
  assert.equal(await f.open().flushOfflineQueue(true),0);
});
test("no plaintext session fallback without a secure keyring", t => {
  const b = fixture(t, false).open();
  b.saveSession(session());
  assert.equal(existsSync(b.sessionFile), false);
  writeFileSync(b.sessionFile, "RAW1"+JSON.stringify(session()));
  assert.equal(b.loadSavedSession(), null);
  assert.equal(existsSync(b.sessionFile), false);
});
test("sealed print escapes content and never retries an ambiguous spool", () => {
  assert.match(receiptHtml(doc), /&lt;shop&gt;/);
  assert.match(receiptHtml(doc), /12,34 €/);
  assert.throws(() => receiptHtml({...doc, source:null}));
  assert.equal(printOutcome({ok:false,sent:true}),"uncertain");
  assert.equal(printOutcome({ok:false,sent:false}),"fallback");
});

for (const web of [false, true]) {
  test((web ? "PWA" : "Electron") + " double-click and stale recovery cannot charge or recreate a paid ticket", async t => {
    const f = fixture(t, web), b = f.open();
    f.respond(200, { ...sealed, nativePrint: { ...doc, source: {seq: 99,hash: "other"} } });
    const [one,two] = await Promise.all([register(b, pay), register(web ? f.open() : b, pay)]);
    assert.ok(one.j.ok);
    assert.equal(two.j.error, "already_paid");
    const restored = f.open();
    assert.equal((await register(restored, draft)).j.error, "already_paid");
    assert.equal((await register(restored, pay)).j.error, "already_paid");
    assert.equal(f.calls.length, 1);
    assert.equal(b.lastSealedPrint, null);
    assert.equal(restored.outbox.status("shop_a").payments.length,0);
    const cached = {shop:ok.shop,state:{tickets:{"ticket-1":draft.ticket}}};
    assert.deepEqual(restored.outbox.recover(cached).state.tickets,{});
  });
}

test("desktop tracks closed shifts and passes the matched sale to the printer only on first issue", async t => {
  const f = fixture(t, false);
  const bridge = f.open(), printed = [];
  bridge.onPrintReceipt = (receipt, options) => printed.push({ receipt, options });
  assert.equal(bridge.statusSummary().registerIdle, false);
  f.respond(200, { ...sealed, shift: { open: true }, tickets: {}, nativePrint: doc });
  await register(bridge, pay);
  assert.equal(bridge.statusSummary().registerIdle, false);
  assert.deepEqual(printed[0].options.sale, sealed.sale);
  await bridge.handle({ op: "merchant/printLast" });
  assert.equal(printed.length, 2);
  assert.equal(printed[1].options, undefined);
  f.respond(200, { ...ok, shift: null, tickets: {} });
  await register(bridge, { op: "closeShift" });
  assert.equal(bridge.statusSummary().registerIdle, true);
  assert.equal(bridge.lastSealedPrint, null);
  f.respond(200, { ...ok, shift: null, tickets: { open: draft.ticket } });
  await register(bridge, { ...draft, ticket: { id: "new" } });
  assert.equal(bridge.statusSummary().registerIdle, false);
});
