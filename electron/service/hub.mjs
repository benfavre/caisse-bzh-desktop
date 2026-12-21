import http from "node:http";
import https from "node:https";
import { readFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { WebSocketServer, WebSocket } from "ws";
import QRCode from "qrcode-generator";
import { isPrivateIPv4 } from "../hardware.mjs";
import { adapters, advertise, identity } from "./network.mjs";
import { ServiceBoard } from "./board.mjs";

import { loadGroup, startGroup } from "./quorum.mjs";
import { relayConfig, linkRelay, tabletFiles } from "./tablets.mjs";

const digest = value => createHash("sha256").update(value).digest("base64url");
const secret = () => randomBytes(32).toString("base64url");
const files = new Map([
  ["/", ["index.html", "text/html"]], ["/service.js", ["service.js", "text/javascript"]],
  ["/service.css", ["service.css", "text/css"]],
].map(([route, [file, type]]) => [route, { type, body: readFileSync(new URL(file, import.meta.url)) }]));

export function serve(req, res) {
  if (req.url.startsWith("/join")) return tabletFiles(req, res);
  const file = files.get(req.url);
  if (!file || req.method !== "GET") return res.writeHead(404).end();
  res.writeHead(200, {
    "Content-Type": file.type + "; charset=utf-8", "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  });
  res.end(file.body);
}

// The operator window always uses loopback. A trusted HTTPS origin may reach
// the same board via a loopback reverse proxy or a private TLS interface.
export function serviceConfig(env = process.env) {
  const extra = {};
  if (env.CAISSE_TILL_GROUP) extra.group = loadGroup(env.CAISSE_TILL_GROUP);
  if (env.CAISSE_JOIN_ORIGIN) extra.relay = relayConfig(env);
  if (env.CAISSE_TABLET_ROUTES) {
    extra.tabletRoutes = env.CAISSE_TABLET_ROUTES.split(",").map(value => {
      const url = new URL(value.trim());
      if (url.protocol !== "https:" || url.href !== url.origin + "/") throw Error("Adresse tablette invalide");
      return url.origin;
    });
    if (extra.tabletRoutes.length > 3) throw Error("Trois adresses locales au maximum");
  }
  if (!env.CAISSE_SERVICE_ORIGIN) return extra;
  const url = new URL(env.CAISSE_SERVICE_ORIGIN);
  const bind = env.CAISSE_SERVICE_BIND || "127.0.0.1";
  const port = Number(env.CAISSE_SERVICE_PORT || 9443);
  if (url.protocol !== "https:" || url.href !== url.origin + "/" ||
      (bind !== "127.0.0.1" && !isPrivateIPv4(bind)) || !Number.isInteger(port) || port < 1024 || port > 65535)
    throw Error("Configuration HTTPS du service invalide");
  const tls = env.CAISSE_SERVICE_CERT && env.CAISSE_SERVICE_KEY
    ? { cert: readFileSync(env.CAISSE_SERVICE_CERT), key: readFileSync(env.CAISSE_SERVICE_KEY) } : null;
  if (!tls && bind !== "127.0.0.1") throw Error("Certificat HTTPS requis pour le réseau local");
  return { origin: url.origin, bind, port, tls, ...extra };
}

export async function startService({ config = {}, valid = () => true, status = () => ({}), replica, ...options }) {
  const ownerKey = secret();
  const members = new Map();
  const waiting = new Map();
  const webOrigin = config.relay?.origin || config.origin;
  const tabletRoutes = config.tabletRoutes || (config.relay && config.origin ? [config.origin] : []);
  let group, disconnectRelay, relayReady = false, epoch = 0, queue = Promise.resolve();
  const available = () => !stopped && valid() && (!config.group || group?.active());
  const enqueue = action => {
    const run = queue.then(action);
    queue = run.catch(() => {});
    return run;
  };
  let lan, opening = false, unpublish;
  const roles = ["waiter", "cashier", "manager", "kitchen"];
  const publicDevice = (key, device) => ({ ...device, connected: [...clients].some(s =>
    s.member === key && s.readyState === WebSocket.OPEN) });
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 4096, perMessageDeflate: false });
  const servers = [];
  let invite, stopped = false, previousStatus;
  const board = new ServiceBoard({ ...options, changed: broadcast });
  const clients = new Set();
  function install({ data, devices = [] }) {
    board.data = structuredClone(data);
    members.clear();
    for (const [hash, device] of devices) if (device.expires > Date.now()) members.set(hash, { ...device });
  }
  install({ data: board.data, devices: board.data.devices });
  function demote() {
    epoch++;
    invite = null;
    waiting.clear();
    disconnectRelay?.();
    disconnectRelay = null;
    for (const ws of clients) ws.close(1013);
  }
  async function commit(data, list = members) {
    if (!available()) throw Error("quorum");
    const devices = structuredClone([...list]);
    const next = { ...data, devices };
    if (group) await group.commit({ data: next });
    else options.persist(next);
    if (!available()) throw Error("quorum");
    board.data = next;
  }
  function stage() {
    const draft = Object.create(board);
    draft.persist = draft.changed = () => {};
    draft.send = () => {};
    return draft;
  }
  async function apply(cmd, actor) {
    if (!group) return board.apply(cmd, actor);
    if (cmd.op === "web") {
      await commit(board.data);
      return board.apply(cmd, actor);
    }
    const start = epoch;
    const draft = stage();
    const result = draft.apply(cmd, actor);
    if (draft.data === board.data) return result;
    await commit(draft.data);
    broadcast();
    if (cmd.op === "transfer") {
      if (start !== epoch || !available()) throw Error("quorum");
      await ServiceBoard.prototype.send.call(draft, cmd.id);
      if (start !== epoch || !available()) throw Error("quorum");
      await commit(draft.data);
      broadcast();
    }
    return result;
  }
  async function reconcile(state, pending) {
    if (!group) return board.reconcile(state, pending);
    return enqueue(async () => {
      if (!available()) return;
      const draft = stage();
      draft.reconcile(state, pending);
      if (draft.data !== board.data) await commit(draft.data);
      board.online = draft.online;
      board.occupied = draft.occupied;
      broadcast();
    });
  }
  function send(ws, data) {
    if (ws.readyState !== WebSocket.OPEN) return;
    if (ws.bufferedAmount > 1024 * 1024) return ws.terminate();
    ws.send(JSON.stringify(data));
  }
  function broadcast() {
    if (!valid()) return stop();
    const count = [...clients].filter(ws => ws.member && !ws.owner).length;
    const health = status();
    previousStatus = JSON.stringify(health);
    const editing = [...clients].filter(c => c.focus && (c.owner || members.has(c.member)))
      .map(c => ({ id: c.focus, name: c.owner ? "Caisse " + (c.operator || 1) : members.get(c.member).name }));
    const snapshot = { ...board.snapshot(), ...health, editing, host: group ? config.group.index + 1 : null, relayReady };
    const devices = [...members].map(([key, member]) => publicDevice(key, member));
    for (const ws of clients) if (ws.owner || members.has(ws.member))
      send(ws, { type: "state", snapshot, count, devices: ws.owner ? devices : undefined,
        requests: ws.owner ? [...waiting.values()].map(({ id, name, role }) => ({ id, name, role })) : undefined,
        lan: ws.owner && lan ? { host: lan.host, fingerprint: lan.fingerprint } : undefined });
  }
  function stop() {
    if (stopped) return;
    stopped = true;
    clearInterval(heartbeat);
    clearInterval(relayTimer);
    group?.stop();
    disconnectRelay?.();
    for (const ws of clients) ws.terminate();
    sockets.close();
    for (const server of servers) { server.close(); server.closeAllConnections(); }
    unpublish?.();
    members.clear();
    invite = null;
  }
  const heartbeat = setInterval(() => {
    if (!valid()) return stop();
    for (const [id, request] of waiting) if (request.until < Date.now()) {
      waiting.delete(id);
      request.ws.close(4003);
      broadcast();
    }
    if (JSON.stringify(status()) !== previousStatus) broadcast();
    for (const ws of clients) {
      if (members.get(ws.member)?.expires < Date.now()) { ws.close(4003); continue; }
      if (!ws.alive) ws.terminate();
      else { ws.alive = false; ws.ping(); }
    }
  }, 10000);
  heartbeat.unref();

  const relayTimer = setInterval(() => {
    if (config.relay && available() && !disconnectRelay)
      disconnectRelay = linkRelay(config.relay, ws => connect(ws, false, false), ready => {
        relayReady = ready;
        if (available()) broadcast();
      });
  }, 500);
  relayTimer.unref();
  let localOrigin;
  function inviteCompanion(origin = config.origin || localOrigin, role = "waiter", name = "", wifi = false) {
    for (const [key, m] of members) if (m.expires <= Date.now()) members.delete(key);
    if (members.size + waiting.size >= 32) throw Error("capacity");
    invite = { key: secret(), until: Date.now() + 120000, role: roles.includes(role) ? role : "waiter",
      name: String(name || "").trim().slice(0, 40) || "Poste " + (members.size + 1),
      code: wifi ? randomBytes(6).toString("hex").toUpperCase() : null, attempts: 0 };
    return origin + "/#" + invite.key;
  }
  async function enableLan(ws, host) {
    if (lan || opening || !adapters().some(n => n.host === host)) return;
    opening = true;
    try {
      const cert = await identity(host);
      if (stopped || !valid()) return;
      const port = await listen(host, 0, cert.tls, "lan");
      if (stopped || !valid()) return;
      lan = { host, port, pin: cert.pin, fingerprint: cert.fingerprint };
      unpublish = advertise(lan);
      broadcast();
    } catch { send(ws, { type: "error", reason: "lan" }); }
    finally { opening = false; }
  }
  function connect(ws, local, wifi, forwarded = false) {
    if (group && !forwarded && !group.active()) return group.forward(ws, local, ownerKey);
    if (!available() || clients.size >= 64) return ws.close(1013);
    clients.add(ws);
    const connectedEpoch = epoch;
    ws.alive = true;
    ws.on("pong", () => {
      ws.alive = true;
      const member = members.get(ws.member);
      if (member) member.lastSync = Date.now();
    });
    const timer = setTimeout(() => { if (!ws.member) ws.terminate(); }, 5000);
    ws.on("error", () => ws.terminate());
    ws.on("close", () => {
      clearTimeout(timer);
      clients.delete(ws);
      if (ws.request) waiting.delete(ws.request);
      if ((ws.member || ws.request) && !stopped) broadcast();
    });
    function welcome(key) {
      clearTimeout(timer);
      const device = members.get(ws.member);
      if (device) device.lastSync = Date.now();
      send(ws, { type: "welcome", key, owner: ws.owner, localOnly: !webOrigin, relay: !!config.relay,
        role: ws.owner ? "manager" : device.role, name: device?.name, expires: device?.expires,
        adapters: ws.owner ? adapters().map(({ host, name }) => ({ host, name })) : undefined,
        webOrigin: wifi ? config.origin : undefined, routes: wifi ? config.group?.peers : undefined,
        tabletRoutes: ws.owner ? undefined : tabletRoutes,
        floor: board.floor, tables: board.tables, menu: board.menu });
      broadcast();
    }
    async function admit(details) {
      const key = secret(), hash = digest(key);
      const device = { id: secret().slice(0, 16), role: details.role, name: details.name, lastSync: Date.now(),
        expires: Date.now() + 12 * 3600000 };
      await commit(board.data, new Map(members).set(hash, device));
      members.set(hash, device);
      ws.member = hash;
      ws.request = null;
      welcome(key);
    }
    let inflight = 0;
    ws.on("message", (bytes, binary) => {
      if (++inflight > 8) return ws.close(1008);
      void enqueue(async () => {
        if (!available() || connectedEpoch !== epoch) return ws.close(1013);
        if (stopped || binary || !valid() || ws.readyState !== WebSocket.OPEN) return ws.terminate();
        let cmd;
        try { cmd = JSON.parse(bytes.toString()); } catch { return ws.close(1008); }
        if (!cmd || typeof cmd !== "object") return ws.close(1008);
        if (!ws.member) {
          if (ws.request || typeof cmd.key !== "string") return ws.close(4003);
          ws.owner = local && cmd.key === (forwarded ? "operator" : ownerKey);
          const hash = digest(cmd.key);
          if (ws.owner) {
            ws.member = ownerKey;
            ws.operator ||= (config.group?.index ?? 0) + 1;
          }
          else if (members.get(hash)?.expires > Date.now()) {
            ws.member = hash;
            for (const old of clients) if (old !== ws && old.member === hash) {
              old.member = null;
              old.close(4001);
            }
          } else if (invite && Date.now() < invite.until &&
            (invite.key === cmd.key || (wifi && invite.code && invite.code === cmd.key))) {
            const details = invite;
            invite = null;
            if (!details.approve) return admit(details);
            clearTimeout(timer);
            ws.request = secret().slice(0, 16);
            waiting.set(ws.request, { ...details, ws, id: ws.request, admit });
            send(ws, { type: "waiting", name: details.name });
            return broadcast();
          } else {
            if (wifi && invite?.code && ++invite.attempts >= 8) invite = null;
            return ws.close(4003);
          }
          welcome(cmd.key);
          return;
        }
        if (!ws.owner && !members.has(ws.member)) return ws.close(4003);
        const device = members.get(ws.member);
        if (device) {
          if (device.expires <= Date.now()) return ws.close(4003);
          device.lastSync = Date.now();
        }
        if (cmd.op === "ping") return send(ws, { type: "pong" });
        if (cmd.op === "presence") {
          ws.focus = board.data.tickets.some(t => t.id === cmd.id) ? cmd.id : null;
          if (device && Number.isInteger(cmd.battery) && cmd.battery >= 0 && cmd.battery <= 100) device.battery = cmd.battery;
          return broadcast();
        }
        if (ws.owner && cmd.op === "approve") {
          const pending = waiting.get(cmd.id);
          if (!pending) return;
          waiting.delete(cmd.id);
          if (cmd.allow !== true || pending.until <= Date.now() || pending.ws.readyState !== WebSocket.OPEN)
            return pending.ws.close(4003);
          const role = roles.includes(cmd.role) ? cmd.role : pending.role;
          await pending.admit({ name: pending.name, role });
          return;
        }
        if (ws.owner && cmd.op === "lan") return void enableLan(ws, cmd.host);
        if (ws.owner && cmd.op === "invite") {
          try {
            const native = !!(cmd.wifi && lan && !cmd.tablet);
            let link = inviteCompanion(undefined, cmd.role, cmd.name, native);
            if (cmd.tablet && webOrigin) {
              link = webOrigin + "/join/#" + invite.key;
              invite.approve = true;
            } else if (native) link = "caisse220:" + JSON.stringify({ ...lan, key: invite.key });
            const qr = QRCode(0, "M");
            qr.addData(link);
            qr.make();
            send(ws, { type: "invite", link, image: qr.createDataURL(5, 20), code: invite.code,
              fingerprint: native ? lan.fingerprint : undefined });
          } catch { send(ws, { type: "error", reason: "capacity" }); }
          return;
        }
        if (ws.owner && cmd.op === "revoke") {
          invite = null;
          const remaining = new Map([...members].filter(([, m]) => cmd.id && m.id !== cmd.id));
          await commit(board.data, remaining);
          if (!cmd.id) {
            for (const pending of waiting.values()) pending.ws.close(4003);
            waiting.clear();
          }
          for (const [key, member] of members) {
            if (cmd.id && cmd.id !== member.id) continue;
            members.delete(key);
            for (const peer of clients) if (peer.member === key) peer.close(4003);
          }
          broadcast();
          return;
        }
        try {
          const opened = await apply(cmd, ws.owner || device.role);
          send(ws, { type: "ack", request: cmd.request, opened });
        } catch (e) {
          if (!available()) return ws.close(1013);
          send(ws, { type: "error", reason: e.message, snapshot: board.snapshot() });
        }
      }).catch(() => ws.close(1013)).finally(() => { inflight--; });
    });
  }
  async function listen(bind, port, tls, origin) {
    const server = tls ? https.createServer(tls, serve) : http.createServer(serve);
    servers.push(server);
    server.on("upgrade", (req, stream, head) => {
      const expected = origin === "lan" ? "https://" + bind + ":" + server.address()?.port : origin || localOrigin;
      const tablet = origin && origin !== "lan" && req.headers.origin &&
        (config.relay?.origin === req.headers.origin || tabletRoutes.includes(req.headers.origin));
      if (stopped || !["/events", "/join/events"].includes(req.url) || (req.headers.origin !== expected && !tablet) ||
          req.headers.host !== new URL(expected).host || sockets.clients.size >= 64)
        return stream.destroy();
      sockets.handleUpgrade(req, stream, head, ws => connect(ws, !origin, origin === "lan"));
    });
    server.listen(port, bind);
    await once(server, "listening");
    return server.address().port;
  }
  try {
    localOrigin = "http://127.0.0.1:" + await listen("127.0.0.1", 0);
    if (config.group) {
      if (!replica) throw Error("storage");
      lan = { ...config.group.peers[config.group.index] };
      group = await startGroup({ group: config.group, scope: [board.scope, board.menu, board.tables], store: replica,
        initial: { data: board.data }, valid, install: snapshot => install({ ...snapshot, devices: snapshot.data.devices }),
        demote, attach: connect });
      unpublish = advertise(lan);
    }
    if (config.origin) await listen(config.bind, config.port, config.tls, config.origin);
  } catch (e) {
    stop();
    throw e;
  }
  return { board, localOrigin, inviteCompanion, reconcile, primary: available,
    diagnostics: () => ({ linked: [...clients].filter(s => members.has(s.member)).length, tickets: board.data.tickets.length,
      pending: board.data.tickets.filter(t => ["sending", "queued", "review"].includes(t.transfer)).length,
      wifi: !!lan, online: board.online, host: group ? (group.leader() ?? -1) + 1 : null, relayReady }),
    ownerUrl: localOrigin + "/#" + ownerKey, stop };
}
