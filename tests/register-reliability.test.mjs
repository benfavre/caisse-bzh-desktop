import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync } from "node:fs";
import { WebSocketServer } from "ws";
import { DesktopRemoteSupport } from "../electron/remote-support.mjs";
import { WebOrderWatcher } from "../electron/web-orders.mjs";
import { MerchantBridge } from "../electron/merchant-bridge.mjs";
import { extractCustomerDisplayState } from "../electron/customer-display.mjs";

test("display includes every euro line and applies the register's discount rounding", () => {
  const draft = { lines: Array.from({ length: 25 }, () => ({ name: "Pain", qty: 1, unit: 1.3 })),
    discount: { type: "pct", value: 15 } };
  const display = extractCustomerDisplayState({ checkpoint: { draft } });
  assert.equal(display.lines.length, 25);
  assert.equal(display.lines[0].lineCents, 130);
  assert.equal(display.discountCents, 488);
  assert.equal(display.totalCents, 2762);
  const live = extractCustomerDisplayState({ checkpoint: null }, { liveTotalCents: 950 });
  assert.equal(live.mode, "cart");
  assert.equal(live.totalCents, 950);
});

function shop(t) {
  const dataDir = mkdtempSync(join(tmpdir(), "caisse-orders-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const f = { enabled: true, online: true, requests: 0, events: [], rows: [] };
  f.merchant = new MerchantBridge({ dataDir, fetchImpl: async (url, init) => {
    f.requests++;
    f.url = url;
    f.shop = init.headers["X-Pos-Shop"];
    if (f.error) throw Error("offline");
    if (f.delay) await f.delay;
    return Response.json({ ok: true, shop: { id: f.override || f.shop }, paired: true, orders: f.rows });
  } });
  f.merchant.session = { ready: true, shop: "shop_demo" };
  f.watcher = new WebOrderWatcher({ merchant: f.merchant, online: () => f.online,
    enabled: () => f.enabled, alert: count => f.events.push(count) });
  return f;
}
const row = (key, state = "received") => ({ order: { key, status: "processing" }, state });

test("webshop observes fresh orders, ignores historical and completed items and updates navigation cache", async t => {
  const f = shop(t);
  f.rows = [row("one")];
  await f.watcher.poll(0);
  assert.equal(f.url, "https://caisse.bzh/api/web-commandes");
  assert.equal(f.shop, "shop_demo");
  f.rows = [row("two"), row("three"), row("two"), row("four", "collected"), row("five", "cancelled")];
  await f.watcher.poll(10);
  assert.equal(f.requests, 1);
  await f.watcher.poll(30000);
  assert.deepEqual(f.events, [2]);
  const cache = f.merchant.trySync({ op: "merchant/api", path: "/api/web-commandes" });
  assert.equal(cache.data.j.orders[0].order.key, "two");
  f.rows = [row("one")];
  await f.watcher.poll(60000);
  assert.deepEqual(f.events, [2]);
});

test("webshop rejects stale or cross-shop replies, preserves payment connectivity and honors settings", async t => {
  const f = shop(t);
  f.enabled = false;
  await f.watcher.poll(0);
  assert.equal(f.requests, 0);
  f.enabled = true;
  await f.watcher.poll(0);
  f.rows = [row("one")];
  f.error = true;
  await f.watcher.poll(30000);
  assert.equal(f.merchant.networkOffline, false);
  f.error = false;
  f.override = "shop_other";
  await f.watcher.poll(60000);
  assert.deepEqual(f.events, []);
  f.override = null;
  let release;
  f.delay = new Promise(resolve => { release = resolve; });
  const pending = f.watcher.poll(90000);
  await f.watcher.poll(121000);
  assert.equal(f.requests, 4);
  f.merchant.session = { ready: true, shop: "shop_two" };
  release();
  await pending;
  await f.watcher.poll(150000);
  assert.deepEqual(f.events, []);
  f.rows.push(row("new"));
  f.online = false;
  await f.watcher.poll(180000);
  assert.deepEqual(f.events, []);
  f.online = true;
  await f.watcher.poll(210000);
  assert.deepEqual(f.events, [1]);
});

async function support(t) {
  const server = createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, sessionId: "test", code: "000-000", tabletToken: "fixture" }));
  });
  const sockets = new WebSocketServer({ server });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const remote = new DesktopRemoteSupport({});
  remote.origin = "http://127.0.0.1:" + server.address().port;
  t.after(async () => {
    await remote.stop(true);
    sockets.close();
    server.close();
  });
  const connection = once(sockets, "connection");
  const start = remote.start(false);
  const [ws, req] = await connection;
  assert.equal(req.headers.origin, remote.origin);
  return { remote, ws, start };
}

test("support waits for the relay handshake, defaults to view-only, stops and clears the code", async t => {
  const { remote, ws, start } = await support(t);
  ws.send(JSON.stringify({ type: "rs_ready", data: { peerPresent: false } }));
  const result = await start;
  assert.ok(result.ok && result.active && !result.controlGranted);
  await remote.stop(true);
  assert.equal(remote.active, false);
  assert.equal(remote.code, "");
  assert.equal(remote.frameTimer, null);
});

test("a dropped support socket before readiness never returns a usable code", async t => {
  const { remote, ws, start } = await support(t);
  ws.close();
  const result = await start;
  assert.equal(result.ok, false);
  assert.equal(remote.active, false);
  assert.ok(!result.code);
});

test("support relay delivers frames and accepts input only with a present peer and current consent",
  { timeout: 10000 }, async t => {
    const { remote, ws, start } = await support(t);
    const inputs = [];
    const overlay = [];
    let cursor;
    remote.onOverlayEvent = event => {
      overlay.push(event.type);
      if (event.type === "cursor") cursor?.();
    };
    remote.win = { isDestroyed: () => false, webContents: {
      sendInputEvent: event => inputs.push(event),
      capturePage: async () => ({ getSize: () => ({ width: 640, height: 480 }), toJPEG: () => Buffer.from("synthetic") }),
    } };
    const send = (type, data = {}) => ws.send(JSON.stringify({ type, data }));
    // A following cursor event proves the preceding input has been processed.
    const tap = async () => {
      const received = new Promise(resolve => { cursor = resolve; });
      send("rs_control", { kind: "tap", x: 0.5, y: 0 });
      send("rs_cursor");
      await received;
    };
    const frame = once(ws, "message");
    send("rs_ready", { peerPresent: true });
    assert.ok((await start).ok);
    assert.ok(overlay.includes("start_webrtc"));
    assert.equal(JSON.parse((await frame)[0]).type, "frame");
    await tap();
    assert.equal(inputs.length, 0);
    remote.setControlGranted(true);
    await tap();
    assert.deepEqual(inputs.map(e => e.type), ["mouseMove", "mouseDown", "mouseUp"]);
    assert.ok(inputs.every(e => e.y >= 44));
    remote.setMasked(true);
    await tap();
    remote.setControlGranted(false);
    remote.setMasked(false);
    await tap();
    remote.setControlGranted(true);
    send("rs_peer_left");
    await tap();
    assert.equal(inputs.length, 3);
    assert.ok(overlay.includes("clear"));
    assert.equal(remote.peerConnected, false);
  });
