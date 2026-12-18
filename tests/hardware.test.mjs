import { test, after } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { isPrivateIPv4, allowedPort, cleanRequest, checkTarget, exchange, TargetStore, caps, portUse } from "../electron/hardware.mjs";

const servers = [];
after(() => { for (const s of servers) s.close(); });

// A local server stands for the device; the exchange is routed to it by the
// test's connect(), since a real target must be a private address.
function serve(onData) {
  return new Promise((resolve) => {
    const conns = { n: 0, got: [] };
    const srv = net.createServer((sock) => {
      conns.n++;
      sock.on("data", (d) => { conns.got.push(d.toString("binary")); onData(sock, d, conns); });
      sock.on("error", () => {});
    });
    servers.push(srv);
    srv.listen(0, "127.0.0.1", () => resolve({ port: srv.address().port, conns }));
  });
}
const routeTo = (port) => () => net.connect({ host: "127.0.0.1", port });
const yes = async () => true;
const b64 = (s) => Buffer.from(s, "binary").toString("base64");
const unb64 = (s) => Buffer.from(s || "", "base64").toString("binary");

// Caisse-AP answers of the bench (hypothesis of hardware.md 3.2)
const f = (t, v) => t + String(v.length).padStart(3, "0") + v;
function caisseAp(mode) {
  return (sock, d) => {
    const req = d.toString("binary");
    const cb = /CB(\d{3})/.exec(req);
    const amount = cb ? req.substr(req.indexOf("CB") + 5, Number(cb[1])) : "000";
    if (mode === "hang") return;
    if (mode === "drop") { sock.destroy(); return; }
    const ans = mode === "decline" ? f("AE", "01") + f("AF", "05") : f("AE", "10") + f("CA", "01") + f("CB", amount) + f("CD", "0") + f("CE", "978") + f("CC", "CB ");
    sock.write(Buffer.from(ans.slice(0, 7), "binary"));
    setTimeout(() => sock.write(Buffer.from(ans.slice(7), "binary")), 30);
  };
}
const REQ = "CZ0040300CJ012012345678901CA00201CE003978BA0010CD0010CB0042300";

test("targets: private IPv4 only, no name, no loopback, allowed ports", () => {
  for (const ip of ["10.0.0.1", "172.16.0.1", "172.31.255.254", "192.168.1.50"]) assert.ok(isPrivateIPv4(ip), ip);
  for (const ip of ["8.8.8.8", "127.0.0.1", "169.254.1.2", "172.32.1.1", "192.168.1.0", "192.168.1.255", "192.168.001.1", "caisse.local", "", "::1"]) assert.equal(isPrivateIPv4(ip), false, ip);
  for (const p of [9100, 8888, 6001, 4005, 1024, 65535]) assert.ok(allowedPort(p), String(p));
  for (const p of [22, 80, 443, 0, 70000, 9100.5, "9100"]) assert.equal(allowedPort(p), false, String(p));
  assert.equal(checkTarget(cleanRequest({ host: "8.8.8.8", port: 9100 })), "not_private");
  assert.equal(checkTarget(cleanRequest({ host: "192.168.1.50", port: 22 })), "bad_port");
  assert.equal(portUse(8888), "terminal de paiement");
  assert.deepEqual(caps("1.5.0"), { tcp: true, readIdle: true, probe: true, spool: true, version: "1.5.0" });
});

test("refusals send nothing: public address, loopback, port 22, not approved, too large", async () => {
  for (const req of [{ host: "8.8.8.8", port: 9100 }, { host: "127.0.0.1", port: 9100 }, { host: "192.168.1.50", port: 22 }]) {
    const r = await exchange({ ...req, data: b64("x") }, { approve: yes });
    assert.equal(r.sent, false); assert.equal(r.ok, false);
  }
  const { port, conns } = await serve(() => {});
  const no = await exchange({ host: "192.168.1.50", port: 9100, data: b64("x") }, { approve: async () => false, connect: routeTo(port) });
  assert.deepEqual(no, { ok: false, sent: false, reply: "", error: "not_approved" });
  const big = await exchange({ host: "192.168.1.50", port: 9100, data: Buffer.alloc(600 * 1024).toString("base64") }, { approve: yes, connect: routeTo(port) });
  assert.equal(big.error, "too_large");
  assert.equal(conns.n, 0);
});

test("a printer: the bytes arrive, the two status bytes come back", async () => {
  const { port, conns } = await serve((sock) => sock.write(Buffer.from([0x12, 0x12])));
  const r = await exchange({ host: "192.168.1.50", port: 9100, data: b64("\x10\x04\x02\x10\x04\x04"), read: 2, readTimeoutMs: 800 }, { approve: yes, connect: routeTo(port) });
  assert.deepEqual(r, { ok: true, sent: true, reply: Buffer.from([0x12, 0x12]).toString("base64"), error: "" });
  assert.equal(conns.got.join(""), "\x10\x04\x02\x10\x04\x04");
});

test("a printer that never answers: ok with an empty reply after the read time", async () => {
  const { port } = await serve(() => {});
  const r = await exchange({ host: "192.168.1.50", port: 9100, data: b64("page"), read: 2, readTimeoutMs: 150 }, { approve: yes, connect: routeTo(port) });
  assert.deepEqual(r, { ok: true, sent: true, reply: "", error: "" });
});

test("nothing listening: connect, not sent", async () => {
  const srv = net.createServer(); servers.push(srv);
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const dead = srv.address().port; srv.close();
  const r = await exchange({ host: "192.168.1.50", port: 9100, data: b64("x"), timeoutMs: 1500 }, { approve: yes, connect: routeTo(dead) });
  assert.equal(r.sent, false); assert.equal(r.error, "connect");
});

test("Caisse-AP: approved answer in two chunks, read until the terminal is silent", async () => {
  const { port, conns } = await serve(caisseAp("approve"));
  const r = await exchange({ host: "192.168.1.60", port: 8888, data: b64(REQ), read: 4096, readTimeoutMs: 5000, readIdleMs: 200 }, { approve: yes, connect: routeTo(port) });
  assert.equal(r.ok, true); assert.equal(r.sent, true);
  assert.ok(unb64(r.reply).startsWith("AE00210CA00201CB0042300"));
  assert.equal(conns.n, 1);
});

test("Caisse-AP: declined is an answer; a terminal that hangs or drops gives sent with no answer (the page says unknown)", async () => {
  const d = await serve(caisseAp("decline"));
  const r = await exchange({ host: "192.168.1.60", port: 8888, data: b64(REQ), read: 4096, readTimeoutMs: 5000, readIdleMs: 150 }, { approve: yes, connect: routeTo(d.port) });
  assert.equal(unb64(r.reply), "AE00201AF00205");
  const h = await serve(caisseAp("hang"));
  const hang = await exchange({ host: "192.168.1.60", port: 8888, data: b64(REQ), read: 4096, readTimeoutMs: 200, readIdleMs: 150 }, { approve: yes, connect: routeTo(h.port) });
  assert.deepEqual(hang, { ok: true, sent: true, reply: "", error: "" });
  const x = await serve(caisseAp("drop"));
  const drop = await exchange({ host: "192.168.1.60", port: 8888, data: b64(REQ), read: 4096, readTimeoutMs: 2000, readIdleMs: 150 }, { approve: yes, connect: routeTo(x.port) });
  assert.equal(drop.sent, true); assert.equal(drop.reply, "");
});

test("one exchange at a time on a target; a probe connects and writes nothing", async () => {
  const { port, conns } = await serve(caisseAp("hang"));
  const first = exchange({ host: "192.168.1.60", port: 8888, data: b64(REQ), read: 4096, readTimeoutMs: 300 }, { approve: yes, connect: routeTo(port) });
  const second = await exchange({ host: "192.168.1.60", port: 8888, data: b64(REQ), read: 4096, readTimeoutMs: 300 }, { approve: yes, connect: routeTo(port) });
  assert.deepEqual(second, { ok: false, sent: false, reply: "", error: "busy" });
  await first;
  const before = conns.got.length;
  const probe = await exchange({ host: "192.168.1.60", port: 8888, data: "" }, { approve: yes, connect: routeTo(port) });
  assert.deepEqual(probe, { ok: true, sent: false, reply: "", error: "" });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(conns.got.length, before);
});

test("approved targets are asked once and kept in their own file", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "hw-targets-"));
  try {
    const file = path.join(dir, "hw-targets.json");
    const store = new TargetStore(file);
    const { port } = await serve(() => {});
    let asked = 0;
    const approve = async () => { asked++; return true; };
    await exchange({ host: "192.168.1.50", port: 9100, data: b64("x") }, { store, approve, connect: routeTo(port) });
    await exchange({ host: "192.168.1.50", port: 9100, data: b64("y") }, { store, approve, connect: routeTo(port) });
    assert.equal(asked, 1);
    const again = new TargetStore(file);
    assert.equal(await again.has("192.168.1.50", 9100), true);
    assert.equal(JSON.parse(await readFile(file, "utf8"))[0].host, "192.168.1.50");
    assert.equal(await again.forget("192.168.1.50:9100"), true);
    assert.equal(await new TargetStore(file).has("192.168.1.50", 9100), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("hard limit: a device that accepts the connection but never reads ends the exchange", async () => {
  const { hardLimitMs } = await import("../electron/hardware.mjs");
  assert.equal(hardLimitMs({ timeoutMs: 8000, readTimeoutMs: 0 }), 13000);
  assert.equal(hardLimitMs({ timeoutMs: 190000, readTimeoutMs: 190000 }), 195000);
  // A fake socket: connects, then the write never calls back.
  const { EventEmitter } = await import("node:events");
  const sock = new EventEmitter();
  sock.write = () => true;
  sock.destroy = () => {};
  const started = Date.now();
  const p = exchange({ host: "192.168.1.60", port: 9100, data: b64("\x1b@hello"), timeoutMs: 100, read: 0 },
    { approve: yes, connect: () => { setImmediate(() => sock.emit("connect")); return sock; } });
  const r = await p;
  assert.equal(r.ok, false);
  assert.equal(r.sent, true);
  assert.equal(r.error, "timeout");
  assert.ok(Date.now() - started >= 5000 && Date.now() - started < 8000);
});
