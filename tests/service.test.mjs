import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { ServiceBoard, sampleService } from "../electron/service/board.mjs";
import { startService, serviceConfig } from "../electron/service/hub.mjs";
import { registerService } from "../electron/service/register.mjs";
import { MerchantBridge } from "../electron/merchant-bridge.mjs";

const open = (table = "t0") => ({ op: "open", request: randomUUID(), table });
const edit = (row, op, extra = {}) => ({ op, id: row.id, revision: row.revision, request: randomUUID(), ...extra });
const add = row => edit(row, "item", { product: "galette", delta: 1 });
const waitFor = async (fn, reason) => {
  for (let i = 0; i < 250; i++) {
    const result = fn();
    if (result) return result;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw Error("Missing " + reason);
};

async function client(t, link, opts = {}) {
  const url = new URL(link);
  const ws = new WebSocket(url.origin.replace(/^http/, "ws") + "/events", { origin: url.origin, ...opts });
  t.after(() => ws.terminate());
  const inbox = [];
  ws.on("message", raw => inbox.push(JSON.parse(raw.toString())));
  await once(ws, "open");
  const send = cmd => ws.send(JSON.stringify(cmd));
  send({ key: url.hash.slice(1) });
  return { ws, send, next: type => waitFor(() => {
    const i = inbox.findIndex(m => m.type === type);
    if (i !== -1) return inbox.splice(i, 1)[0];
  }, type) };
}

test("service defaults to loopback and requires TLS for anything else", () => {
  assert.deepEqual(serviceConfig({}), {});
  const config = { CAISSE_SERVICE_ORIGIN: "https://service.test", CAISSE_SERVICE_BIND: "192.168.1.12" };
  assert.throws(() => serviceConfig(config), /HTTPS/);
  assert.throws(() => serviceConfig({ ...config, CAISSE_SERVICE_BIND: "0.0.0.0" }));
  assert.throws(() => serviceConfig({ CAISSE_SERVICE_ORIGIN: "http://service.test" }));
  assert.throws(() => serviceConfig({ CAISSE_SERVICE_ORIGIN: "https://test:pass@service.test" }));
});

test("pair once, edit from a tablet, reconnect to the current state and revoke", async t => {
  const hub = await startService({ boot: sampleService, persist() {} });
  t.after(hub.stop);
  const owner = await client(t, hub.ownerUrl);
  assert.equal((await owner.next("welcome")).owner, true);
  owner.send({ op: "invite" });
  const invite = await owner.next("invite");
  assert.match(invite.image, /^data:image\/gif/);
  const tablet = await client(t, invite.link);
  const welcome = await tablet.next("welcome");
  assert.equal(welcome.owner, false);
  const stale = await client(t, invite.link);
  assert.equal((await once(stale.ws, "close"))[0], 4003);
  const cmd = open();
  tablet.send(cmd);
  await tablet.next("ack");
  tablet.send(cmd);
  await tablet.next("ack");
  await waitFor(() => hub.board.data.tickets.length === 1, "single ticket");
  const first = hub.board.data.tickets[0];
  owner.send(add(first));
  await owner.next("ack");
  tablet.send(edit(first, "move", { table: "t1" }));
  assert.equal((await tablet.next("error")).reason, "stale");
  tablet.send(edit(hub.board.data.tickets[0], "transfer"));
  assert.equal((await tablet.next("error")).reason, "locked");
  tablet.ws.terminate();
  await once(tablet.ws, "close");
  owner.send(edit(hub.board.data.tickets[0], "advance"));
  await owner.next("ack");
  const relink = hub.localOrigin + "/#" + welcome.key;
  const again = await client(t, relink);
  const state = (await again.next("state")).snapshot;
  assert.equal(state.tickets[0].stage, "preparing");
  assert.equal(state.tickets[0].items[0].qty, 1);
  owner.send({ op: "revoke" });
  assert.equal((await once(again.ws, "close"))[0], 4003);
  const revoked = await client(t, relink);
  assert.equal((await once(revoked.ws, "close"))[0], 4003);
});

test("table collisions, stale edits, receipt operations and failed writes cannot replace shared work", () => {
  let saved, fail = false;
  const options = { boot: sampleService, persist(data) {
    if (fail) throw Error("storage");
    saved = structuredClone(data);
  } };
  const b = new ServiceBoard(options);
  b.apply(open());
  assert.throws(() => b.apply(open()), /occupied/);
  const first = b.data.tickets[0];
  b.apply(add(first));
  assert.throws(() => b.apply(add(first)), /stale/);
  for (const op of ["refund", "settle", "print", "voidTicket", "closeShift", "concert"])
    assert.throws(() => b.apply(edit(b.data.tickets[0], op), true));
  fail = true;
  assert.throws(() => b.apply(add(b.data.tickets[0])), /storage/);
  assert.equal(b.data.tickets[0].items[0].qty, 1);
  const restored = new ServiceBoard({ ...options, saved });
  assert.deepEqual(restored.data, b.data);
  assert.throws(() => new ServiceBoard({ ...options, saved: { ...saved, scope: "other" } }));
});

test("local outage, service restart, ordered outbox sync and operator sign-out", async t => {
  const dir = mkdtempSync(join(tmpdir(), "caisse-service-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const shop = { id: "shop_test", name: "Test" };
  const state = { training: true, shift: { open: true }, tickets: {}, tables: {}, serviceDate: "2026-12-21" };
  const calls = [];
  let offline = true, published, ended = 0;
  const merchant = new MerchantBridge({
    dataDir: dir, offline: () => offline, safeStorage: {
      isEncryptionAvailable: () => true, encryptString: s => Buffer.from(s), decryptString: b => b.toString(),
    },
    fetchImpl: async (url, opts) => {
      assert.equal(new URL(url).pathname, "/api/register");
      if (offline) throw Error("offline");
      if (opts.method === "POST") {
        const { op, ticket } = JSON.parse(opts.body);
        calls.push(op);
        state.tickets[ticket.id] = ticket;
        state.tables[ticket.tableId] = { ticketId: ticket.id, status: "occupied" };
      }
      return Response.json({ ok: true, ...state, shop });
    },
  });
  merchant.session = { ready: true, shop: shop.id, training: true, staffId: "qa" };
  merchant.saveCachedBoot(shop.id, { shop }, { shop, state, establishment: sampleService.establishment });
  const start = () => registerService({ merchant, online: () => !offline, refresh: boot => { published = boot; }, ended: () => ended++ });
  const first = await start();
  t.after(first.close);
  const board = first.board;
  board.apply(open());
  board.apply(add(board.data.tickets[0]));
  const cmd = edit(board.data.tickets[0], "transfer");
  await board.apply(cmd, true);
  await board.apply(cmd, true);
  assert.equal(board.data.tickets[0].transfer, "queued");
  assert.equal(merchant.statusSummary().pendingQueue, 1);
  const draft = published.state.tickets[cmd.id];
  assert.equal(draft.lines[0].unit, 9.5);
  assert.equal(draft.lines[0].name, "Galette complète");
  assert.deepEqual(calls, []);
  first.close();
  const next = await start();
  t.after(next.close);
  const current = next.board;
  current.apply(edit(current.data.tickets[0], "advance"));
  assert.equal(current.data.tickets[0].stage, "preparing");
  assert.throws(() => current.apply(edit(current.data.tickets[0], "transfer"), true), /locked/);
  offline = false;
  await merchant.flushOfflineQueue();
  await next.sync();
  await merchant.flushOfflineQueue();
  assert.equal(current.data.tickets[0].transfer, "sent");
  assert.deepEqual(calls, ["saveTicket"]);
  assert.equal(merchant.statusSummary().pendingQueue, 0);
  merchant.signOut();
  await next.sync();
  assert.equal(ended, 2);
});

test("a missed acknowledgement selects the original ticket even after a second device opens another", () => {
  const b = new ServiceBoard({ boot: sampleService, persist() {} });
  const a = open(""), id = b.apply(a);
  assert.notEqual(b.apply(open("")), id);
  assert.equal(b.apply(a), id);
  assert.equal(b.data.tickets.length, 2);
});

test("a failed handoff cannot be resent as another order", async () => {
  let sends = 0;
  const board = new ServiceBoard({ boot: sampleService, persist() {}, submit: async () => {
    sends++;
    throw Error("acknowledgement lost");
  } });
  board.apply(open());
  board.apply(add(board.data.tickets[0]));
  const cmd = edit(board.data.tickets[0], "transfer");
  await board.apply(cmd, true);
  await board.apply(cmd, true);
  assert.equal(board.data.tickets[0].transfer, "review");
  assert.throws(() => board.apply(edit(board.data.tickets[0], "transfer"), true), /locked/);
  assert.equal(sends, 1);
});

test("a secure web client catches up after losing its route while local work continues", async t => {
  // A new trust root per test. No production certificates or outside connections.
  const { spawnSync } = await import("node:child_process");
  const { readFileSync } = await import("node:fs");
  const { createServer } = await import("node:net");
  const { get } = await import("node:https");
  const dir = mkdtempSync(join(tmpdir(), "caisse-local-tls-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const key = join(dir, "key.pem"), cert = join(dir, "cert.pem");
  const created = spawnSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
    "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", key, "-out", cert]);
  if (created.error?.code === "ENOENT") return t.skip("OpenSSL unavailable");
  assert.equal(created.status, 0);
  const reservation = createServer().listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  const origin = "https://127.0.0.1:" + port;
  const config = serviceConfig({ CAISSE_SERVICE_ORIGIN: origin, CAISSE_SERVICE_PORT: port,
    CAISSE_SERVICE_CERT: cert, CAISSE_SERVICE_KEY: key });
  const hub = await startService({ boot: sampleService, config, persist() {} });
  t.after(hub.stop);
  const tls = { ca: readFileSync(cert) };
  const page = await new Promise((resolve, reject) => get(origin, tls, res => {
    res.resume();
    resolve(res.statusCode);
  }).on("error", reject));
  assert.equal(page, 200);
  const local = await client(t, hub.ownerUrl);
  await local.next("welcome");
  local.send({ op: "invite" });
  const link = (await local.next("invite")).link;
  assert.equal(new URL(link).origin, origin);
  const remote = await client(t, link, tls);
  const { key: member } = await remote.next("welcome");
  remote.send(open());
  await remote.next("ack");
  remote.ws.terminate();
  await once(remote.ws, "close");
  local.send(add(hub.board.data.tickets[0]));
  await local.next("ack");
  local.send(edit(hub.board.data.tickets[0], "advance"));
  await local.next("ack");
  const back = await client(t, origin + "/#" + member, tls);
  const row = (await back.next("state")).snapshot.tickets[0];
  assert.equal(row.stage, "preparing");
  assert.equal(row.items[0].cents, 950);
  back.send(edit(row, "advance"));
  await back.next("ack");
  assert.equal(hub.board.data.tickets[0].stage, "ready");
});

test("late replies cannot overwrite a reopened service or re-send an uncertain draft", async t => {
  let answer, saved, posts = 0, revoked = false, ended = 0;
  const boot = { ...sampleService, state: { training: true, tables: {}, tickets: {} } };
  const merchant = {
    session: { shop: boot.shop.id, training: true }, active: () => true,
    serviceStore: () => ({ save: value => { saved = structuredClone(value); }, load: () => structuredClone(saved) }),
    statusSummary: () => ({ pending: [] }),
    readServiceState: async () => revoked ? { accessDenied: true } : boot.state,
    loadCachedBoot: () => ({ shopId: boot.shop.id, boot }),
    handle: () => { posts++; return new Promise(resolve => { answer = resolve; }); },
  };
  const start = () => registerService({ merchant, online: () => true, ended: () => ended++ });
  const a = await start();
  t.after(a.close);
  const old = a.board;
  old.apply(open());
  old.apply(add(old.data.tickets[0]));
  const late = old.apply(edit(old.data.tickets[0], "transfer"), true);
  assert.equal(saved.tickets[0].transfer, "sending");
  a.close();
  const b = await start();
  t.after(b.close);
  assert.equal(b.board.data.tickets[0].transfer, "review");
  b.board.apply(open("t1"));
  answer({ data: { j: { ok: true } } });
  await assert.rejects(late, /scope/);
  assert.equal(saved.tickets.length, 2);
  assert.equal(posts, 1);
  revoked = true;
  await b.sync();
  assert.equal(ended, 2);
  assert.equal(b.valid(), false);
});

test("the register rejects cross-shop reads and ends access on a revoked session", async t => {
  const dir = mkdtempSync(join(tmpdir(), "caisse-scope-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let status = 200;
  const merchant = new MerchantBridge({ dataDir: dir, fetchImpl: async () => Response.json({
    training: false, shop: { id: "another" }, tables: {}, tickets: {},
  }, { status }) });
  merchant.session = { ready: true, shop: "test" };
  assert.deepEqual(await merchant.readServiceState(), { accessDenied: true });
  status = 403;
  assert.deepEqual(await merchant.readServiceState(), { accessDenied: true });
  status = 503;
  assert.equal(await merchant.readServiceState(), null);
});
