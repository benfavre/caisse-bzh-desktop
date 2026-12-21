import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { setTimeout as wait } from "node:timers/promises";
import WebSocket from "ws";
import { ServiceBoard, sampleService } from "../electron/service/board.mjs";
import { WebDesk } from "../electron/service/web-desk.mjs";
import { registerService } from "../electron/service/register.mjs";
import { identity, advertise, discover } from "../electron/service/network.mjs";
import { connectStation } from "../electron/service/station.mjs";
import { startService } from "../electron/service/hub.mjs";
import { MerchantBridge } from "../electron/merchant-bridge.mjs";
import { PrintQueue } from "../electron/print-queue.mjs";
import { exchange } from "../electron/hardware.mjs";
import { healthLine } from "../electron/service/health.mjs";
import { windowsStorageReady } from "../electron/windows-storage.mjs";

const open = (table = "") => ({ op: "open", request: randomUUID(), table });
const edit = (row, op, extra = {}) => ({ op, id: row.id, revision: row.revision, request: randomUUID(), ...extra });
const add = (row, product = "galette", extra = {}) => edit(row, "item", { product, delta: 1, ...extra });
const amount = b => b.data.tickets.flatMap(t => t.items).reduce((sum, i) => sum + i.cents * i.qty, 0);
const trials = process.env.SHOP_STRESS === "1" ? 1000 : 20;

async function until(get, name) {
  for (let i = 0; i < 500; i++) {
    const value = get();
    if (value) return value;
    await wait(10);
  }
  throw Error("Timeout " + name);
}
async function endpointPort() {
  const net = createServer().listen(0, "127.0.0.1");
  await once(net, "listening");
  const port = net.address().port;
  await new Promise(resolve => net.close(resolve));
  return port;
}

async function device(t, link) {
  const url = new URL(link);
  const ws = new WebSocket(url.origin.replace(/^http/, "ws") + "/events", { origin: url.origin });
  t.after(() => ws.terminate());
  const messages = [];
  let snapshot, state;
  ws.on("message", data => {
    const m = JSON.parse(data);
    if (m.type === "state") { state = m; snapshot = m.snapshot; }
    else messages.push(m);
  });
  const next = type => until(() => {
    const found = messages.findIndex(msg => msg.type === type);
    if (found >= 0) return messages.splice(found, 1)[0];
  }, type);
  const send = msg => ws.send(JSON.stringify(msg));
  await once(ws, "open");
  send({ key: url.hash.slice(1) });
  const welcome = await next("welcome");
  await until(() => snapshot, "initial state");
  return { ws, welcome, send, next, get state() { return state; }, get row() { return snapshot.tickets[0]; } };
}

test("variants, notes, permissions, splitting and merging preserve the exact amount", () => {
  const board = new ServiceBoard({ boot: sampleService, persist() {} });
  const row = () => board.data.tickets[0];
  assert.throws(() => board.apply(open(), "kitchen"), /locked/);
  board.apply(open("t0"));
  assert.throws(() => board.apply(add(row(), "tartine")), /variant/);
  assert.throws(() => board.apply(add(row(), "tartine", { variantId: "petite", mods: ["unknown"] })), /modifiers/);
  const change = () => add(row(), "tartine", { variantId: "grande", mods: ["oeuf"], note: "Sans sel", cents: 1 });
  board.apply(change()); board.apply(change());
  board.apply(add(row(), "tartine", { variantId: "petite", mods: ["salade"] }));
  assert.equal(row().items.length, 2);
  assert.equal(amount(board), 2250);
  const split = edit(row(), "split", { lineId: row().items[0].lineId, qty: 1 });
  assert.throws(() => board.apply(split, "waiter"), /locked/);
  board.apply(split, "cashier");
  assert.equal(board.data.tickets.length, 2);
  assert.equal(amount(board), 2250);
  const second = board.data.tickets[1];
  assert.equal(second.items[0].note, "Sans sel");
  const merge = edit(row(), "merge", { other: second.id, otherRevision: second.revision });
  board.apply(edit(second, "note", { lineId: second.items[0].lineId, note: "Sans beurre" }));
  assert.throws(() => board.apply(merge, "cashier"), /stale/);
  board.apply({ ...merge, otherRevision: second.revision + 1 }, "manager");
  assert.equal(board.data.tickets.length, 1);
  assert.equal(amount(board), 2250);
  board.apply(edit(row(), "advance"), "kitchen");
  assert.throws(() => board.apply(add(row()), "waiter"), /locked/);
});

test("secure pairing, station certificate, discovery and individual device revocation", async t => {
  const host = "127.0.0.1";
  const { tls, pin } = await identity(host);
  const port = await endpointPort();
  const origin = "https://" + host + ":" + port;
  const server = await startService({ boot: sampleService, persist() {}, config: { origin, bind: host, port, tls } });
  t.after(server.stop);
  const udpPort = await endpointPort();
  const stop = advertise({ host, port, pin }, udpPort);
  t.after(stop);
  const matches = await discover([{ host, broadcast: host }], udpPort);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].pin, pin);
  const owner = await device(t, server.ownerUrl);
  const pair = async (role, name) => {
    owner.send({ op: "invite", role, name });
    const invite = await owner.next("invite");
    const bridge = await connectStation("caisse220:" + JSON.stringify({ ...matches[0], key: new URL(invite.link).hash.slice(1) }));
    t.after(bridge.close);
    return device(t, bridge.url);
  };
  const kitchen = await pair("kitchen", "Cuisine");
  const waiter = await pair("waiter", "Terrasse");
  assert.equal(kitchen.welcome.role, "kitchen");
  assert.equal(waiter.welcome.owner, false);
  assert.equal(waiter.state.devices, undefined);
  kitchen.send(open());
  assert.equal((await kitchen.next("error")).reason, "locked");
  waiter.send(open("t1"));
  await waiter.next("ack");
  await until(() => kitchen.row, "kitchen table");
  assert.equal(kitchen.row.table, "t1");
  const record = await until(() => owner.state.devices.find(d => d.name === "Terrasse"), "member");
  const closed = once(waiter.ws, "close");
  owner.send({ op: "revoke", id: record.id });
  assert.equal((await closed)[0], 4003);
  assert.equal(kitchen.ws.readyState, WebSocket.OPEN);
});

test("webshop feed excludes customer data, gates changes and rejects an old revision", async () => {
  const feed = { ok: true, paired: true, canMove: true, orders: [
    { state: "received", rev: 3, next: ["preparing"], pickup: true,
      order: { key: "private-id", number: "501", billing: { phone: "SECRET" }, items: [{ name: "Jus", quantity: 2 }] } },
  ] };
  let requests = 0;
  const web = new WebDesk(async change => {
    assert.deepEqual(change, { key: "private-id", to: "preparing", rev: 3 });
    requests++;
    return { ...feed, orders: [{ ...feed.orders[0], rev: 4, state: "preparing", next: ["ready"] }] };
  }, () => {});
  web.accept(feed);
  assert.doesNotMatch(JSON.stringify(web.orders), /SECRET|private-id/);
  const old = web.orders[0];
  await web.advance(old);
  await assert.rejects(web.advance(old), /stale/);
  assert.equal(requests, 1);
  assert.equal(web.orders[0].stage, "preparing");
});

test("damaged primary restored from backup and unreadable stores fail closed", t => {
  const dir = mkdtempSync(join(tmpdir(), "service-recover-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const merchant = new MerchantBridge({ dataDir: dir, safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: s => Buffer.from(s).reverse(), decryptString: b => Buffer.from(b).reverse().toString(),
  } });
  const scope = "test/false/day";
  const data = { scope, tickets: [{ id: "keep-ticket" }] };
  merchant.serviceStore(scope, true).save(data);
  const primary = join(dir, readdirSync(dir).find(f => f.startsWith("service-") && f.endsWith(".bin")));
  assert.ok(!readFileSync(primary).includes("keep-ticket"));
  writeFileSync(primary, "broken");
  assert.deepEqual(merchant.serviceStore(scope, true).load(), data);
  assert.deepEqual(readFileSync(primary), readFileSync(primary + ".backup"));
  writeFileSync(primary, "broken");
  writeFileSync(primary + ".backup", "broken");
  assert.throws(() => merchant.serviceStore(scope, true).load());
  assert.equal(merchant.serviceStore(scope + "2", true).load(), null);
});

test("printer reconnect retries unsent receipts only, including after process loss", async t => {
  const net = await import("node:net");
  let saved, online = false;
  const received = [];
  const printer = createServer(socket => {
    const bytes = [];
    socket.on("data", data => bytes.push(data));
    socket.on("end", () => received.push(Buffer.concat(bytes).toString()));
  }).listen(0, "127.0.0.1");
  t.after(() => printer.close());
  await once(printer, "listening");
  const config = {
    scope: "shop",
    store: { load: () => structuredClone(saved), save: value => { saved = structuredClone(value); } },
    send: job => exchange({ data: job.bytes, host: "192.168.10.15", port: 9100, read: 0, timeoutMs: 2000 }, {
      approve: async () => true,
      connect: () => {
        if (online) return net.connect(printer.address().port, "127.0.0.1");
        const s = new net.Socket();
        process.nextTick(() => s.destroy(Error("disconnected")));
        return s;
      },
    }),
  };
  let queue = new PrintQueue(config);
  for (let i = 0; i < 10; i++) {
    const job = { id: String(i), target: "test", bytes: Buffer.from("sealed-" + i).toString("base64") };
    assert.ok(queue.enqueue(job));
    assert.equal(queue.enqueue(job), false);
  }
  await queue.drain();
  assert.equal(queue.status().queued, 10);
  assert.equal(queue.status().review, 0);
  assert.equal(received.length, 0);
  queue = new PrintQueue(config);
  online = true;
  await Promise.all([queue.drain(), queue.drain()]);
  await until(() => received.length === 10, "printed page");
  assert.deepEqual(received, Array.from({ length: 10 }, (_, n) => "sealed-" + n));
  assert.equal(queue.status().queued, 0);
  const review = new PrintQueue({ ...config, send: async () => ({ sent: true, ok: false }) });
  review.enqueue({ id: "uncertain", target: "test", bytes: "AA==" });
  await review.drain();
  assert.equal(review.status().review, 1);
  saved.jobs[0].state = "sending";
  queue = new PrintQueue(config);
  await queue.drain();
  assert.equal(queue.status().review, 1);
  assert.equal(received.length, 10);
  assert.equal(queue.reviewed("uncertain"), true);
  assert.equal(queue.status().queued, 0);
});

test("Manage health summary only exposes operational counters", () => {
  const sensitive = { pendingQueue: 8, name: "private-name", ticket: "private-ticket", cookie: "private-cookie" };
  const msg = healthLine({ version: "2.2.0", register: sensitive, print: { queued: 2, review: 1 }, service: sensitive });
  assert.doesNotMatch(msg, /private/);
  assert.match(msg, /8 brouillons/);
  assert.match(msg, /2 impressions dont 1/);
});

function reply(client, cmd) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { client.ws.off("message", read); reject(Error("Missing reply " + cmd.op)); }, 5000);
    function read(data) {
      const m = JSON.parse(data);
      if (m.type !== "error" && !(m.type === "ack" && m.request === cmd.request)) return;
      clearTimeout(timer);
      client.ws.off("message", read);
      resolve(m);
    }
    client.ws.on("message", read);
    client.send(cmd);
  });
}
async function accepted(client, cmd) {
  const answer = await reply(client, cmd);
  assert.equal(answer.type, "ack", cmd.op + " " + answer.reason);
  return answer;
}

test("virtual shop: concurrent cashiers, tablet, kitchen, lost acknowledgements and intermittent web", async t => {
  const ids = new Set(), waiting = new Map(), posts = new Map();
  let disconnected = false, saved;
  const register = ticket => {
    posts.set(ticket.id, (posts.get(ticket.id) || 0) + 1);
    assert.equal(ticket.lines.length, 1);
    assert.equal(ticket.lines[0].qty, 1);
  };
  const hub = await startService({
    boot: sampleService, persist: data => { saved = structuredClone(data); },
    submit: async ticket => {
      if (disconnected) waiting.set(ticket.id, ticket);
      else register(ticket);
      return { ok: true, offlineQueued: disconnected };
    },
  });
  t.after(hub.stop);
  const host = await device(t, hub.ownerUrl);
  const pair = role => device(t, hub.inviteCompanion(hub.localOrigin, role));
  const cashier = await pair("cashier"), tablet = await pair("waiter");
  let kitchen = await pair("kitchen"), outages = 0;
  let seed = 220;
  const roll = () => (seed = (1664525 * seed + 1013904223) >>> 0);
  const row = () => hub.board.data.tickets[0];
  const competing = async (left, right) => {
    const both = await Promise.all([left, right]);
    assert.deepEqual(both.map(m => m.type).sort(), ["ack", "error"]);
    assert.equal(both.find(m => m.type === "error").reason, "stale");
  };
  for (let n = 0; n < trials; n++) {
    const cmd = open("t" + (n % 8));
    const { opened } = await accepted(tablet, cmd);
    assert.equal((await accepted(tablet, cmd)).opened, opened);
    assert.ok(!ids.has(opened));
    ids.add(opened);
    await competing(reply(cashier, add(row())), reply(tablet, add(row(), "jus")));
    assert.equal(row().items.length, 1);
    assert.equal(row().items[0].qty, 1);
    const drop = roll() % 23 === 0;
    if (drop) {
      const shut = once(kitchen.ws, "close");
      kitchen.ws.terminate();
      await shut;
    }
    await accepted(tablet, edit(row(), "advance"));
    if (drop) {
      kitchen = await device(t, hub.localOrigin + "/#" + kitchen.welcome.key);
      assert.equal(kitchen.row.stage, "preparing");
    }
    await accepted(kitchen, edit(row(), "advance"));
    disconnected = roll() % 5 === 0;
    const handoff = edit(row(), "transfer");
    await competing(reply(cashier, handoff), reply(host, edit(row(), "transfer")));
    if (disconnected) {
      assert.equal(row().transfer, "queued");
      assert.equal(waiting.size, 1);
      assert.equal(posts.has(row().id), false);
      outages++;
      disconnected = false;
      register(waiting.get(row().id));
      waiting.clear();
      hub.board.reconcile({ tickets: { [row().id]: {} }, tables: {} });
    }
    assert.equal(row().transfer, "sent");
    assert.equal((await reply(cashier, edit(row(), "settle"))).type, "error");
    await accepted(kitchen, edit(row(), "advance"));
    await accepted(host, edit(row(), "close"));
    assert.equal(saved.tickets.length, 0);
  }
  assert.equal(posts.size, trials);
  assert.ok([...posts.values()].every(n => n === 1));
  assert.equal(waiting.size, 0);
  console.log("PASS", trials, "shared orders,", trials * 2, "stale edits rejected,", outages, "outages, no duplicate drafts");
});

test("late retry still finds an open ticket after the request cache rolls over", () => {
  const board = new ServiceBoard({ boot: sampleService, persist: () => {} });
  const first = open();
  const id = board.apply(first);
  for (let i = 0; i < 515; i++) board.apply(edit(board.data.tickets[0], "move", { table: i % 2 ? "t1" : "" }));
  assert.equal(board.apply(first), id);
  assert.equal(board.data.tickets.length, 1);
});

test("Windows protects first-launch records only after profile storage is persisted", async t => {
  const dir = mkdtempSync(join(tmpdir(), "service-windows-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const storage = { isEncryptionAvailable: () => true };
  const path = join(dir, "Local State");
  assert.equal(await windowsStorageReady(dir, storage, 0), false);
  writeFileSync(path, "{}");
  assert.equal(await windowsStorageReady(dir, storage, 0), false);
  const ready = windowsStorageReady(dir, storage, 2000);
  await wait(20);
  writeFileSync(path, JSON.stringify({ os_crypt: { encrypted_key: "test-only" } }));
  assert.equal(await ready, true);
  assert.equal(await windowsStorageReady(dir, { isEncryptionAvailable: () => false }, 0), false);
});

test("failed persistence after a print holds the job for review without a second dispatch", async () => {
  let sends = 0;
  const queue = new PrintQueue({
    scope: "shop", send: async () => { sends++; return { ok: true }; },
    store: { load: () => null, save: data => { if (!data.jobs.length) throw Error("disk"); } },
  });
  queue.enqueue({ id: "paper", target: "test", bytes: "AA==" });
  await assert.rejects(queue.drain(), /disk/);
  assert.equal(queue.status().review, 1);
  await queue.drain();
  assert.equal(sends, 1);
});

test("shared web changes require a cashier and matching non-training shop, then refresh once", async t => {
  const dir = mkdtempSync(join(tmpdir(), "service-web-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const shop = { id: "shop_virtual", name: "Test" };
  let posts = 0;
  const feed = () => ({ ok: true, shop, paired: true, canMove: true, orders: [
    { order: { key: "qa", number: "1", items: [] }, state: posts ? "preparing" : "received",
      next: [posts ? "ready" : "preparing"], rev: posts, pickup: true },
  ] });
  const merchant = new MerchantBridge({ dataDir: dir,
    safeStorage: { isEncryptionAvailable: () => true, encryptString: s => Buffer.from(s), decryptString: b => b.toString() },
    fetchImpl: async (url, opts) => {
      assert.equal(new URL(url).pathname, "/api/web-commandes");
      assert.equal(opts.headers["X-Pos-Shop"], shop.id);
      if (opts.method === "POST") {
        assert.deepEqual(JSON.parse(opts.body), { key: "qa", to: "preparing", rev: 0 });
        posts++;
        return Response.json({ ok: true });
      }
      return Response.json(feed());
    },
  });
  let online = false;
  async function start(training) {
    merchant.session = { ready: true, shop: shop.id, training, staffId: "qa" };
    merchant.saveCachedBoot(shop.id, { shop }, { ...sampleService, shop, state: { training, tables: {}, tickets: {} } });
    const service = await registerService({ merchant, online: () => online, ended() {}, refresh() {} });
    t.after(service.close);
    return service;
  }
  const demo = await start(true);
  demo.updateWeb(feed());
  assert.equal(demo.board.web.orders.length, 0);
  demo.close();
  const live = await start(false);
  live.updateWeb({ ...feed(), shop: { id: "other_shop" } });
  assert.equal(live.board.web.orders.length, 0);
  live.updateWeb(feed());
  const cmd = edit(live.board.web.orders[0], "web");
  assert.throws(() => live.board.apply(cmd, "waiter"), /locked/);
  await assert.rejects(live.board.apply(cmd, "cashier"), /web/);
  online = true;
  await live.board.apply(cmd, "cashier");
  assert.equal(live.board.web.orders[0].stage, "preparing");
  await assert.rejects(live.board.apply(cmd, "cashier"), /stale/);
  assert.equal(posts, 1);
});
