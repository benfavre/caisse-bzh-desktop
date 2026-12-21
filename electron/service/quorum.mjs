// Fixed membership, single outstanding proposal per leader. A ballot belongs
// to one node. Persist promises before replying, accept full snapshots, and
// adopt the highest accepted ballot from a majority before serving clients.
// A timeout can trigger an election, never authorize a write.
import https from "node:https";
import { once } from "node:events";
import { X509Certificate, createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { WebSocket, WebSocketServer } from "ws";
import { endpoint } from "./network.mjs";

export function loadGroup(file) {
  const { peers, index, key, token } = JSON.parse(readFileSync(file, "utf8"));
  if (!Array.isArray(peers) || peers.length !== 3 || !Number.isInteger(index) || !peers[index] ||
    !/^[\w-]{43}$/.test(token) || typeof key !== "string") throw Error("configuration");
  const routes = peers.map(endpoint);
  if (new Set(routes.map(p => p.host + ":" + p.port)).size !== 3 ||
      new Set(routes.map(p => p.pin)).size !== 3) throw Error("membership");
  return { peers: routes, index, key, token };
}

const cert = peer => new X509Certificate(Buffer.from(peer.pin, "base64url")).toString();
const limit = 12 * 1024 * 1024;
async function body(stream) {
  let total = 0;
  const parts = [];
  for await (const part of stream) {
    total += part.length;
    if (total > limit) throw Error("capacity");
    parts.push(part);
  }
  return JSON.parse(Buffer.concat(parts).toString());
}

export async function startGroup({ group, scope, store, initial, valid, install, demote, attach }) {
  const { peers, index, key, token, blocked = () => false, interval = 600 } = group;
  const local = peers[index];
  const others = [0, 1, 2].filter(i => i !== index);
  const namespace = createHash("sha256").update(JSON.stringify([scope, peers.map(p => p.pin)])).digest("hex");
  const headers = { authorization: "Bearer " + token, "x-service": namespace, "x-node": String(index) };
  const authorized = req => !stopped && valid() && req.headers.authorization === headers.authorization &&
    req.headers["x-service"] === namespace && others.includes(Number(req.headers["x-node"])) &&
    !blocked(Number(req.headers["x-node"]));
  const agent = new https.Agent({ keepAlive: true, maxSockets: 4 });
  let record = store.load() || { scope: store.scope, promise: 0, accepted: null };
  let stopped = false, active = false, leader = null, campaigning = false, pending = false;
  let deadline = 0, reservedUntil = 0, round = record.promise, timer, committed;
  const pins = peers.map(cert);
  const now = () => performance.now();
  function defer() { deadline = now() + interval * (3 + index * 0.8 + Math.random() * 0.45); }
  function stepDown() {
    const serving = active;
    leader = null;
    active = false;
    if (serving) demote();
  }
  function save(next) {
    try { store.save(next); record = next; }
    catch {
      // The first file may already have reached disk. Never vote from the
      // previous in-memory promise when a second write fails.
      stopped = true;
      stepDown();
      throw Error("storage");
    }
  }
  function receive(msg, from) {
    const { term, op, value } = msg;
    if (!Number.isSafeInteger(term) || term <= 0 || term % 3 !== from) throw Error("term");
    if (op === "probe") {
      // A minority must not inflate its ballot during a network partition.
      // Healthy voters keep following their current host when a node returns.
      return { term: record.promise, eligible: !active && now() >= reservedUntil && (leader === null || now() >= deadline) };
    }
    if (term < record.promise) return { term: record.promise };
    if (term > record.promise) {
      stepDown();
      save({ ...record, promise: term });
    }
    defer();
    // Do not encourage another campaign between the prepare and first
    // heartbeat, especially when an isolated former leader returns.
    reservedUntil = deadline;
    if (op === "prepare") return { term, ok: true, accepted: record.accepted };
    if (op === "accept" && value?.term === term && Number.isSafeInteger(value.seq)) {
      if (record.accepted?.term === term && record.accepted.seq > value.seq) return { term };
      if (record.accepted?.term !== term || record.accepted.seq !== value.seq)
        save({ ...record, accepted: value });
    } else if (op !== "ping") throw Error("message");
    if (op === "ping") leader = from;
    return { term, ok: true, seq: record.accepted?.term === term ? record.accepted.seq : -1 };
  }
  const server = https.createServer({ cert: pins[index], key }, async (req, res) => {
    if (!authorized(req) || req.method !== "POST" || req.url !== "/vote") return res.writeHead(403).end();
    try {
      const msg = await body(req);
      if (!authorized(req)) return res.writeHead(403).end();
      res.end(JSON.stringify(receive(msg, Number(req.headers["x-node"]))));
    } catch { res.writeHead(503).end(); }
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4096, perMessageDeflate: false });
  server.on("upgrade", (req, socket, head) => {
    const direct = req.url === "/events" && req.headers.origin === "https://" + local.host + ":" + local.port;
    if (!direct && (!authorized(req) || !["/operator", "/member"].includes(req.url))) return socket.destroy();
    wss.handleUpgrade(req, socket, head, ws => {
      if (direct) return attach(ws, false, true);
      if (!active) return ws.close(1013);
      ws.operator = Number(req.headers["x-node"]) + 1;
      attach(ws, req.url === "/operator", true, true);
    });
  });
  server.listen(local.port, local.host);
  await once(server, "listening");

  function ask(i, msg) {
    if (stopped || blocked(i)) return Promise.reject(Error("offline"));
    const { host, port } = peers[i];
    return new Promise((resolve, reject) => {
      const req = https.request({ host, port, path: "/vote", method: "POST", ca: pins[i], agent, headers,
        signal: AbortSignal.timeout(Math.max(1000, interval * 2)) }, async res => {
        try {
          const answer = await body(res);
          if (blocked(i) || stopped || !valid()) throw Error("offline");
          if (msg.op === "probe") {
            if (!answer.eligible) throw Error("busy");
            return resolve(answer);
          }
          if (answer.term > record.promise) {
            stepDown();
            save({ ...record, promise: answer.term });
          }
          if (!answer.ok || answer.term !== msg.term) throw Error("superseded");
          resolve(answer);
        } catch (e) { reject(e); }
      });
      req.on("error", reject);
      req.end(JSON.stringify(msg));
    });
  }
  function check(term) {
    if (stopped || !valid() || term !== record.promise || term % 3 !== index) throw Error("quorum");
  }
  async function majority(msg) {
    const reply = await Promise.any(others.map(i => ask(i, msg)));
    check(msg.term);
    return reply;
  }
  async function accept(value) {
    check(value.term);
    save({ ...record, accepted: value });
    await majority({ op: "accept", term: value.term, value });
    check(value.term);
    committed = value;
  }
  async function campaign() {
    if (campaigning || pending || stopped || !valid()) return;
    campaigning = true;
    defer();
    stepDown();
    try {
      const probe = await Promise.any(others.map(i => ask(i, { op: "probe", term: 3 + index })));
      if (leader !== null || stopped || !valid()) return;
      const term = round = (Math.floor(Math.max(round, record.promise, probe.term) / 3) + 1) * 3 + index;
      save({ ...record, promise: term });
      const reply = await majority({ op: "prepare", term });
      check(term);
      const best = [record.accepted, reply.accepted].filter(Boolean)
        .sort((a, b) => b.term - a.term || b.seq - a.seq)[0];
      const snapshot = structuredClone(best?.snapshot ?? initial);
      // A predecessor may have submitted this draft before it disappeared.
      for (const t of snapshot.data.tickets) if (t.transfer === "sending") t.transfer = "review";
      await accept({ term, seq: 0, snapshot });
      check(term);
      install(snapshot);
      active = true;
      leader = index;
      defer();
    } catch { /* No majority or a newer ballot. Try again after the deadline. */ }
    finally { campaigning = false; }
  }
  async function pulse() {
    if (stopped || !valid()) return;
    if (!active) {
      if (now() >= deadline) await campaign();
      return;
    }
    const term = committed.term;
    try {
      await Promise.any(others.map(async i => {
        const response = await ask(i, { op: "ping", term });
        check(term);
        if (!pending && active && response.seq < committed.seq)
          await ask(i, { op: "accept", term, value: committed });
      }));
      check(term);
      if (active) defer();
    } catch {
      if (record.promise === term && now() >= deadline) stepDown();
    }
  }
  deadline = now() + (2 + index) * interval;
  timer = setInterval(() => void pulse(), interval);
  return {
    active: () => active && valid() && !stopped,
    leader: () => leader,
    async commit(snapshot) {
      if (!active || pending || !valid()) throw Error("quorum");
      pending = true;
      const { term, seq } = committed;
      try {
        await accept({ term, seq: seq + 1, snapshot });
        check(term);
        if (!active) throw Error("quorum");
        defer();
      } catch {
        stepDown();
        throw Error("quorum");
      } finally { pending = false; }
    },
    forward(client, owner, ownerKey) {
      const i = leader;
      if (i === null || i === index || blocked(i)) return client.close(1013);
      const { host, port } = peers[i];
      const upstream = new WebSocket("wss://" + host + ":" + port + (owner ? "/operator" : "/member"),
        { headers, ca: pins[i], handshakeTimeout: 3500, perMessageDeflate: false, maxPayload: limit });
      let hello, authenticated = false;
      const guard = setInterval(() => {
        if (!valid() || blocked(i) || leader !== i || !authenticated) client.terminate();
        else client.ping();
      }, 6000);
      client.on("error", () => client.terminate());
      client.on("close", () => { clearInterval(guard); upstream.terminate(); });
      upstream.on("error", () => upstream.terminate());
      upstream.on("close", code => client.close([4001, 4003].includes(code) ? code : 1013));
      upstream.on("open", () => { if (hello) { upstream.send(hello); hello = null; } });
      client.on("message", data => {
        if (!authenticated) {
          let parsed;
          try { parsed = JSON.parse(data); } catch { return client.terminate(); }
          if (owner && parsed?.key !== ownerKey) return client.close(4003);
          authenticated = true;
          hello = owner ? JSON.stringify({ key: "operator" }) : data.toString();
        }
        if (upstream.readyState === WebSocket.OPEN) upstream.send(hello || data.toString());
        if (upstream.readyState === WebSocket.OPEN) hello = null;
      });
      upstream.on("message", bytes => {
        if (client.readyState !== WebSocket.OPEN) return;
        const m = JSON.parse(bytes);
        if (owner && m.type === "welcome") m.key = ownerKey;
        client.send(JSON.stringify(m));
      });
    },
    stop() {
      stopped = true;
      clearInterval(timer);
      for (const ws of wss.clients) ws.terminate();
      wss.close();
      server.close();
      server.closeAllConnections();
      agent.destroy();
    },
  };
}
