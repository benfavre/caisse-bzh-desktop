import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:net";
import { randomBytes, randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import WebSocket from "ws";
import { startService, serviceConfig } from "../electron/service/hub.mjs";
import { identity } from "../electron/service/network.mjs";
import { sampleService } from "../electron/service/board.mjs";
import { tabletRelay } from "../electron/service/tablets.mjs";
import { connectStation } from "../electron/service/station.mjs";

const host = "127.0.0.1";
const secret = () => randomBytes(32).toString("base64url");
const command = (op, row, more = {}) => ({ op, id: row?.id, revision: row?.revision, request: randomUUID(), ...more });
async function port() {
  const net = createServer().listen(0, host);
  await once(net, "listening");
  const number = net.address().port;
  await new Promise(resolve => net.close(resolve));
  return number;
}
async function until(fn) {
  for (let i = 0; i < 500; i++) {
    const value = fn();
    if (value) return value;
    await wait(20);
  }
  throw Error("timeout: " + fn.toString().slice(0, 100));
}
function client(t, href, ca) {
  const url = new URL(href);
  const ws = new WebSocket(url.origin.replace("http", "ws") + url.pathname + "events", { origin: url.origin, ca });
  ws.on("error", () => {});
  t.after(() => ws.terminate());
  let state, welcome, closed;
  const replies = [];
  const send = cmd => ws.send(JSON.stringify(cmd));
  ws.on("open", () => send({ key: url.hash.slice(1) }));
  ws.on("close", code => closed = code);
  ws.on("message", bytes => {
    const m = JSON.parse(bytes);
    if (m.type === "state") state = m;
    else if (m.type === "welcome") welcome = m;
    else replies.push(m);
  });
  const next = type => until(() => {
    const i = replies.findIndex(m => m.type === type);
    return i >= 0 && replies.splice(i, 1)[0];
  });
  return { send, ws, next, get state() { return state; }, get auth() { return welcome; },
    get row() { return state?.snapshot.tickets[0]; }, get closed() { return closed; } };
}

test("outbound tablet relay, host approval, presence, reload and revocation", async t => {
  const p = await port(), { tls } = await identity(host);
  const origin = "https://" + host + ":" + p;
  const relay = { origin, token: secret(), ca: tls.cert };
  const proxy = await tabletRelay({ ...relay, port: p, tls });
  t.after(proxy.close);
  let saved;
  const hub = await startService({ boot: sampleService, config: { relay }, persist: d => saved = structuredClone(d) });
  t.after(hub.stop);
  const owner = client(t, hub.ownerUrl);
  await until(() => owner.state?.snapshot.relayReady);
  owner.send({ op: "invite", name: "Terrasse", tablet: true, role: "manager" });
  const { link } = await owner.next("invite");
  assert.equal(new URL(link).pathname, "/join/");
  const tablet = client(t, link, tls.cert);
  await tablet.next("waiting");
  const req = await until(() => owner.state.requests[0]);
  assert.equal(tablet.state, undefined);
  owner.send({ op: "approve", id: req.id, allow: true, role: "waiter" });
  await until(() => tablet.state);
  assert.equal(tablet.auth.role, "waiter");
  assert.ok(!JSON.stringify(saved).includes(tablet.auth.key));
  tablet.send(command("open", null, { table: "t1" }));
  await tablet.next("ack");
  tablet.send({ op: "presence", id: tablet.row.id, battery: 44 });
  await until(() => owner.state.devices[0].battery === 44);
  assert.equal(owner.state.snapshot.editing[0].name, "Terrasse");
  tablet.ws.terminate();
  const back = client(t, origin + "/join/#" + tablet.auth.key, tls.cert);
  await until(() => back.row);
  owner.send({ op: "revoke", id: owner.state.devices[0].id });
  assert.equal(await until(() => back.closed), 4003);
  assert.equal(saved.devices.length, 0);
});

test("majority takes over, minority cannot commit, old node catches up and revoked devices stay out", async t => {
  const keys = await Promise.all([0, 1, 2].map(() => identity(host)));
  const peers = [];
  for (const k of keys) peers.push({ pin: k.pin, host, port: await port() });
  const token = secret(), hubs = [], records = [];
  const offline = new Set();
  async function launch(index) {
    const group = { peers, index, key: keys[index].tls.key, token, interval: 110,
      blocked: other => offline.has(index) || offline.has(other) };
    const hub = hubs[index] = await startService({ boot: sampleService, config: { group }, persist() {},
      replica: { scope: "scope", load: () => structuredClone(records[index]), save: d => records[index] = structuredClone(d) } });
    t.after(hub.stop);
    return hub;
  }
  await Promise.all([0,1,2].map(launch));
  const lead = await until(() => hubs.find(h => h.primary()));
  const position = hubs.indexOf(lead);
  const owner = client(t, lead.ownerUrl);
  await until(() => owner.state);
  owner.send({ op: "invite", role: "waiter", wifi: true });
  const invite = await owner.next("invite");
  const station = await connectStation(invite.link, { timeout: 800 });
  t.after(station.close);
  const tablet = client(t, station.url);
  await until(() => tablet.state);
  tablet.send(command("open", null, { table: "t0" }));
  await tablet.next("ack");
  const id = tablet.row.id;
  const add = command("item", tablet.row, { product: "galette", delta: 1 });
  tablet.send(add);
  await tablet.next("ack");
  offline.add(position);
  tablet.send(command("move", tablet.row, { table: "t1" }));
  await until(() => tablet.closed);
  const takeover = await until(() => hubs.find((h,i) => i !== position && h.primary()));
  assert.equal(takeover.board.data.tickets[0].table, "t0");
  assert.equal(lead.primary(), false);
  lead.stop();
  const restored = client(t, station.url);
  await until(() => restored.row);
  assert.equal(restored.row.id, id);
  restored.send(add);
  await restored.next("ack");
  assert.equal(restored.row.items[0].qty, 1);
  restored.send(command("advance", restored.row));
  await restored.next("ack");
  offline.clear();
  const old = await launch(position);
  await until(() => old.diagnostics().host > 0);
  const returning = client(t, old.ownerUrl);
  await until(() => returning.row);
  assert.equal(returning.row.stage, "preparing");
  returning.send({ op: "revoke", id: returning.state.devices[0].id });
  await until(() => restored.closed);
  assert.equal(restored.closed, 4003);
  await until(() => records.every(d => d.accepted?.snapshot.data.devices.length === 0));
});

test("tablet routes require trusted HTTPS origins and bounded lists", () => {
  const ok = "https://a.example, https://b.example/";
  assert.deepEqual(serviceConfig({ CAISSE_TABLET_ROUTES: ok }).tabletRoutes, ["https://a.example", "https://b.example"]);
  for (const bad of [ok + "," + ok, "http://a.example", "https://a.example/join", "https://user@a.example"]) {
    assert.throws(() => serviceConfig({ CAISSE_TABLET_ROUTES: bad }));
  }
  assert.throws(() => serviceConfig({ CAISSE_JOIN_ORIGIN: "https://a.example" }));
});

test("host loss during a draft handoff requires reconciliation and cannot resubmit", async t => {
  const keys = await Promise.all([0, 1, 2].map(() => identity(host)));
  const peers = [];
  for (const k of keys) peers.push({ pin: k.pin, host, port: await port() });
  const token = secret(), hubs = [], sent = [], records = [];
  let release;
  const paused = new Promise(resolve => { release = resolve; });
  t.after(() => release());
  for (let index = 0; index < 3; index++) {
    const group = { peers, index, key: keys[index].tls.key, token, interval: 150 };
    const hub = await startService({ boot: sampleService, config: { group }, persist() {},
      submit: async draft => { sent.push(draft.id); await paused; return { ok: true }; },
      replica: { scope: "scope", load: () => records[index], save: d => records[index] = structuredClone(d) } });
    t.after(hub.stop);
    hubs.push(hub);
  }
  const first = await until(() => hubs.find(h => h.primary()));
  const owner = client(t, first.ownerUrl);
  await until(() => owner.state);
  owner.send(command("open", null, { table: "t0" }));
  await owner.next("ack");
  owner.send(command("item", owner.row, { product: "jus", delta: 1 }));
  await owner.next("ack");
  const transfer = command("transfer", owner.row);
  owner.send(transfer);
  await until(() => sent.length);
  assert.ok(records.filter(r => r?.accepted?.snapshot.data.tickets[0]?.transfer === "sending").length >= 2);
  first.stop();
  const next = await until(() => hubs.find(h => h.primary()));
  assert.notEqual(first, next);
  const resumed = client(t, next.ownerUrl);
  await until(() => resumed.row);
  assert.equal(resumed.row.transfer, "review");
  release();
  resumed.send(transfer);
  await resumed.next("ack");
  resumed.send(command("transfer", resumed.row));
  assert.equal((await resumed.next("error")).reason, "locked");
  assert.deepEqual(sent, [transfer.id]);
  await next.reconcile({ tickets: { [transfer.id]: {} }, tables: {} });
  await until(() => resumed.row.transfer === "sent");
});
