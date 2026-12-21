// Three independent room processes with private loopback TLS, actual process
// loss, and per-node journals. No shop account, public address or hardware.
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync, renameSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import WebSocket from "ws";
import { identity } from "../electron/service/network.mjs";
import { sampleService } from "../electron/service/board.mjs";
import { startService } from "../electron/service/hub.mjs";

const reserved = new Set();
const host = "127.0.0.1";
async function replica({ peers, index, key, token, dir }) {
  const file = join(dir, "replica-" + index);
  let isolated = false;
  const group = { peers, index, key, token, interval: 450, blocked: () => isolated };
  const room = await startService({
    boot: sampleService, config: { group }, persist() { throw Error("local commit"); },
    replica: {
      scope: "lab",
      load: () => existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined,
      save: value => {
        // Process-loss fixture. OS-cached writes keep the large workload independent of disk latency.
        writeFileSync(file + ".tmp", JSON.stringify(value));
        renameSync(file + ".tmp", file);
      },
    },
    submit: async ticket => {
      const sum = ticket.lines.reduce((a, i) => a + i.qty * (i.itemId === "galette" ? 950 : 350), 0);
      appendFileSync(join(dir, "register"), ticket.id + " " + sum + "\n");
      return { ok: true };
    },
  });
  const report = () => process.send({ primary: room.primary(), url: room.ownerUrl, host: room.diagnostics().host, index });
  const interval = setInterval(report, 150);
  process.on("message", cmd => {
    if (cmd === "stop") { clearInterval(interval); room.stop(); process.exit(0); }
    isolated = cmd === "partition";
    process.send({ event: cmd });
  });
  report();
}
if (process.argv[2] === "--node") {
  process.on("disconnect", () => process.exit(0));
  process.once("message", args => replica(args).catch(e => { console.error(e.message); process.exit(1); }));
} else {
  await run(Number(process.argv[2] || 5000));
}

async function port() {
  // Keep the ports out of the ephemeral range while a killed node restarts.
  for (let i = 0; i < 50; i++) {
    const p = randomInt(16000, 29000);
    if (reserved.has(p)) continue;
    const server = createServer().listen(p, host);
    try { await once(server, "listening"); }
    catch (e) { if (e.code === "EADDRINUSE") continue; throw e; }
    await new Promise(resolve => server.close(resolve));
    reserved.add(p);
    return p;
  }
  throw Error("No test ports");
}
async function until(test, label) {
  for (let i = 0; i < 14000; i++) {
    const v = test();
    if (v) return v;
    await wait(1);
  }
  throw Error("timeout " + label);
}
async function run(total) {
  assert.ok(Number.isInteger(total) && total >= 12 && total <= 10000);
  const dir = mkdtempSync(join(tmpdir(), "caisse-majority-"));
  const keys = await Promise.all([0, 1, 2].map(() => identity(host)));
  const peers = [];
  for (const k of keys) peers.push({ pin: k.pin, host, port: await port() });
  const token = randomBytes(32).toString("base64url");
  const nodes = [], states = [], devices = [], tickets = new Set();
  let primary, expected = 0, crashes = 0, partitions = 0, conflicts = 0;
  let retries = 0, order = 0;
  let seed = 230;
  const random = () => (seed = (1664525 * seed + 1013904223) >>> 0);
  const failures = new Map();
  for (let i = 0; i < 6; i++) {
    const span = Math.floor(total / 6);
    failures.set(i * span + 1 + random() % (span - 1), i % 2 ? "partition" : "crash");
  }
  function launch(index) {
    states[index] = null;
    const proc = nodes[index] = fork(new URL(import.meta.url), ["--node"]);
    proc.on("message", data => {
      if (nodes[index] !== proc) return;
      if (data.event) proc.emit("confirmed", data.event);
      else states[index] = data;
    });
    proc.on("exit", () => { if (nodes[index] === proc) states[index] = null; });
    proc.send({ index, peers, key: keys[index].tls.key, token, dir });
  }
  const who = async () => {
    const winner = await until(() => states.filter(s => s?.primary).length === 1 && states.find(s => s?.primary), "leader");
    return winner.index;
  };
  async function connect(device, target) {
    device.ws?.terminate();
    const url = new URL(target);
    const ws = device.ws = new WebSocket(url.origin.replace("http", "ws") + "/events", {
      origin: url.origin, ca: keys[primary].tls.cert, perMessageDeflate: false,
    });
    device.state = undefined;
    const transmit = (cmd, reply) => new Promise((resolve, reject) => {
      if (ws.readyState !== WebSocket.OPEN) return resolve(null);
      const timer = setTimeout(() => ws.terminate(), 20000);
      device.reply = m => {
        clearTimeout(timer);
        device.reply = null;
        if (m && (m.type !== reply || (m.type === "ack" && m.request !== cmd.request)))
          reject(Error(cmd.op + ": " + m.type + " " + m.reason));
        else resolve(m);
      };
      ws.send(JSON.stringify(cmd));
      if (cmd.dropReply) ws.terminate();
    });
    device.send = async (cmd, reply = "ack") => {
      const result = await transmit(cmd, reply);
      if (result) return result;
      if (device.code === 4003 || !cmd.request || ++retries > 20) throw Error("disconnected " + cmd.op);
      console.log("Reconnect", device.role, "during", cmd.op, "order", order, "close", device.code);
      await wait(800);
      primary = await who();
      await allBack();
      return device.send({ ...cmd, dropReply: false }, reply);
    };
    ws.on("close", code => {
      if (device.ws !== ws) return;
      device.code = code;
      device.reply?.(null);
    });
    ws.on("error", () => {});
    ws.on("open", () => ws.send(JSON.stringify({ key: device.owner ? url.hash.slice(1) : device.key })));
    ws.on("message", buf => {
      const m = JSON.parse(buf);
      if (device.ws !== ws) return;
      if (m.type === "state") device.state = m.snapshot;
      else if (m.type === "welcome") {
        assert.equal(m.role, device.role);
        device.key = m.key;
      } else device.reply?.(m);
    });
    await until(() => device.state, "connect " + device.role);
    return device;
  }
  function route() { return "https://" + host + ":" + peers[primary].port + "/"; }
  async function allBack() {
    await Promise.all(devices.map(d => connect(d, d.owner ? states[primary].url : route())));
    assert.ok(devices.every(d => d.state.host === primary + 1));
  }
  async function isolate(index, op) {
    const done = once(nodes[index], "confirmed");
    nodes[index].send(op);
    assert.equal((await done)[0], op);
  }
  try {
    [0,1,2].forEach(launch);
    primary = await who();
    const owner = await connect({ owner: true, role: "manager" }, states[primary].url);
    devices.push(owner);
    for (const role of ["cashier", "cashier", ...Array(5).fill("waiter"), "kitchen", "kitchen"]) {
      const invite = await owner.send({ op: "invite", role, name: "QA " + devices.length }, "invite");
      devices.push(await connect({ role, key: new URL(invite.link).hash.slice(1) }, route()));
    }
    console.log("Connected 3 tills, 5 tablets, 2 kitchens on a 3-process replicated room");
    const row = () => owner.state.tickets[0];
    const edit = (op, more = {}) => ({ op, id: row()?.id, revision: row()?.revision, request: randomUUID(), ...more });
    for (let n = 0; n < total; n++) {
      order = n + 1;
      const tablet = devices[3 + n % 5], kitchen = devices[8 + n % 2], cashier = devices[1 + n % 2];
      const open = edit("open", { table: "t" + n % 8 });
      const { opened } = await tablet.send(open);
      await until(() => row()?.id === opened, "open on till");
      assert.ok(!tickets.has(opened));
      tickets.add(opened);
      const product = random() % 3 ? "galette" : "jus";
      expected += product === "galette" ? 950 : 350;
      const add = edit("item", { product, delta: 1 });
      await tablet.send(add);
      await until(() => row()?.items.length, "item on till");
      if (failures.has(n)) {
        const old = primary;
        console.log("Test", failures.get(n), "at", n + 1, "host", old + 1);
        if (failures.get(n) === "crash") {
          const down = once(nodes[old], "exit");
          nodes[old].kill("SIGKILL");
          await down;
          crashes++;
        } else {
          await isolate(old, "partition");
          await until(() => !states[old]?.primary, "minority stepped down");
          partitions++;
        }
        primary = await who();
        assert.notEqual(old, primary);
        await allBack();
        assert.ok(devices.every(d => d.state.tickets.length === 1 && d.state.tickets[0].id === opened));
        if (failures.get(n) === "crash") launch(old);
        else await isolate(old, "heal");
        await until(() => states[old]?.host === primary + 1, "returning till").catch(e => {
          console.log("Expected host", primary + 1, "observed", states.map(s => s?.host)); throw e;
        });
        await tablet.send(add);
        assert.equal(row().items[0].qty, 1);
      }
      const stale = edit("item", { product, delta: 1 });
      await owner.send(edit("advance"));
      await cashier.send(stale, "error");
      conflicts++;
      await kitchen.send(edit("advance", { dropReply: n === Math.floor(total / 2) }));
      await until(() => row().stage === "ready", "ready");
      const transfer = edit("transfer");
      await cashier.send(transfer);
      await until(() => row().transfer === "sent", "transfer");
      await owner.send(transfer);
      await owner.send(edit("close"));
      assert.equal(owner.state.tickets.length, 0);
      if ((n + 1) % 250 === 0) console.log(n + 1, "orders verified");
    }
    const posted = readFileSync(join(dir, "register"), "utf8").trim().split("\n").map(line => line.split(" "));
    assert.equal(posted.length, total);
    for (const [id] of posted) assert.ok(tickets.delete(id));
    assert.equal(tickets.size, 0);
    assert.equal(posted.reduce((n, [, cents]) => n + Number(cents), 0), expected);
    console.log("PASS", total, "orders,", expected, "cents,", conflicts, "conflicts,", crashes, "host kills,", partitions, "partitions");
    console.log("PASS no missing or duplicate shared drafts after simultaneous reconnects");
  } finally {
    for (const device of devices) device.ws?.terminate();
    await Promise.all(nodes.map(async n => {
      if (!n || n.exitCode !== null || n.signalCode !== null) return;
      const done = once(n, "exit"); n.kill(); await done;
    }));
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}
