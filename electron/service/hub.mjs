import http from "node:http";
import https from "node:https";
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { WebSocketServer, WebSocket } from "ws";
import QRCode from "qrcode-generator";
import { isPrivateIPv4 } from "../hardware.mjs";
import { adapters, advertise, identity } from "./network.mjs";
import { ServiceBoard } from "./board.mjs";

const secret = () => randomBytes(32).toString("base64url");
const files = new Map([
  ["/", ["index.html", "text/html"]], ["/service.js", ["service.js", "text/javascript"]],
  ["/service.css", ["service.css", "text/css"]],
].map(([route, [file, type]]) => [route, { type, body: readFileSync(new URL(file, import.meta.url)) }]));

export function serve(req, res) {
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
  if (!env.CAISSE_SERVICE_ORIGIN) return {};
  const url = new URL(env.CAISSE_SERVICE_ORIGIN);
  const bind = env.CAISSE_SERVICE_BIND || "127.0.0.1";
  const port = Number(env.CAISSE_SERVICE_PORT || 9443);
  if (url.protocol !== "https:" || url.href !== url.origin + "/" ||
      (bind !== "127.0.0.1" && !isPrivateIPv4(bind)) || !Number.isInteger(port) || port < 1024 || port > 65535)
    throw Error("Configuration HTTPS du service invalide");
  const tls = env.CAISSE_SERVICE_CERT && env.CAISSE_SERVICE_KEY
    ? { cert: readFileSync(env.CAISSE_SERVICE_CERT), key: readFileSync(env.CAISSE_SERVICE_KEY) } : null;
  if (!tls && bind !== "127.0.0.1") throw Error("Certificat HTTPS requis pour le réseau local");
  return { origin: url.origin, bind, port, tls };
}

export async function startService({ config = {}, valid = () => true, status = () => ({}), ...options }) {
  const ownerKey = secret();
  const members = new Map();
  let lan, opening = false, unpublish;
  const roles = ["waiter", "cashier", "manager", "kitchen"];
  const publicDevice = (key, device) => ({ ...device, connected: [...sockets.clients].some(s =>
    s.member === key && s.readyState === WebSocket.OPEN) });
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 4096, perMessageDeflate: false });
  const servers = [];
  let invite, stopped = false, previousStatus;
  const board = new ServiceBoard({ ...options, changed: broadcast });
  function send(ws, data) {
    if (ws.readyState !== WebSocket.OPEN) return;
    if (ws.bufferedAmount > 1024 * 1024) return ws.terminate();
    ws.send(JSON.stringify(data));
  }
  function broadcast() {
    if (!valid()) return stop();
    const count = [...sockets.clients].filter(ws => ws.member && !ws.owner).length;
    const health = status();
    previousStatus = JSON.stringify(health);
    const snapshot = { ...board.snapshot(), ...health };
    const devices = [...members].map(([key, member]) => publicDevice(key, member));
    for (const ws of sockets.clients) if (ws.owner || members.has(ws.member))
      send(ws, { type: "state", snapshot, count, devices: ws.owner ? devices : undefined,
        lan: ws.owner && lan ? { host: lan.host, fingerprint: lan.fingerprint } : undefined });
  }
  function stop() {
    if (stopped) return;
    stopped = true;
    clearInterval(heartbeat);
    for (const ws of sockets.clients) ws.terminate();
    sockets.close();
    for (const server of servers) { server.close(); server.closeAllConnections(); }
    unpublish?.();
    members.clear();
    invite = null;
  }
  const heartbeat = setInterval(() => {
    if (!valid()) return stop();
    if (JSON.stringify(status()) !== previousStatus) broadcast();
    for (const ws of sockets.clients) {
      if (!ws.alive) ws.terminate();
      else { ws.alive = false; ws.ping(); }
    }
  }, 10000);
  heartbeat.unref();

  let localOrigin;
  function inviteCompanion(origin = config.origin || localOrigin, role = "waiter", name = "", wifi = false) {
    if (members.size >= 32) throw Error("capacity");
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
  function connect(ws, local, wifi) {
    ws.alive = true;
    ws.on("pong", () => {
      ws.alive = true;
      const member = members.get(ws.member);
      if (member) member.lastSync = Date.now();
    });
    const timer = setTimeout(() => { if (!ws.member) ws.terminate(); }, 5000);
    ws.on("error", () => ws.terminate());
    ws.on("close", () => { clearTimeout(timer); if (ws.member && !stopped) broadcast(); });
    ws.on("message", (bytes, binary) => {
      if (stopped || binary || !valid() || ws.readyState !== WebSocket.OPEN) return ws.terminate();
      let cmd;
      try { cmd = JSON.parse(bytes.toString()); } catch { return ws.close(1008); }
      if (!cmd || typeof cmd !== "object") return ws.close(1008);
      if (!ws.member) {
        ws.owner = local && cmd.key === ownerKey;
        if (ws.owner) ws.member = ownerKey;
        else if (members.has(cmd.key)) {
          ws.member = cmd.key;
          for (const old of sockets.clients) if (old !== ws && old.member === ws.member) {
            old.member = null;
            old.close(4003);
          }
        } else if (invite && Date.now() < invite.until &&
          (invite.key === cmd.key || (wifi && invite.code && invite.code === cmd.key))) {
          ws.member = secret();
          members.set(ws.member, { id: secret().slice(0, 16), role: invite.role, name: invite.name, lastSync: Date.now() });
          invite = null;
        } else {
          if (wifi && invite?.code && ++invite.attempts >= 8) invite = null;
          return ws.close(4003);
        }
        clearTimeout(timer);
        const device = members.get(ws.member);
        if (device) device.lastSync = Date.now();
        send(ws, { type: "welcome", key: ws.member, owner: ws.owner, localOnly: !config.origin,
          role: ws.owner ? "manager" : device.role, name: device?.name,
          adapters: ws.owner ? adapters().map(({ host, name }) => ({ host, name })) : undefined,
          webOrigin: wifi ? config.origin : undefined, floor: board.floor, tables: board.tables, menu: board.menu });
        broadcast();
        return;
      }
      if (!ws.owner && !members.has(ws.member)) return ws.close(4003);
      const device = members.get(ws.member);
      if (device) device.lastSync = Date.now();
      if (ws.owner && cmd.op === "lan") return void enableLan(ws, cmd.host);
      if (ws.owner && cmd.op === "invite") {
        try {
          const native = !!(cmd.wifi && lan);
          let link = inviteCompanion(undefined, cmd.role, cmd.name, native);
          if (native) link = "caisse220:" + JSON.stringify({ ...lan, key: invite.key });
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
        for (const [key, member] of members) {
          if (cmd.id && cmd.id !== member.id) continue;
          members.delete(key);
          for (const peer of sockets.clients) if (peer.member === key) peer.close(4003);
        }
        broadcast();
        return;
      }
      try {
        const done = board.apply(cmd, ws.owner || device.role);
        Promise.resolve(done).then(opened => send(ws, { type: "ack", request: cmd.request, opened }),
          e => send(ws, { type: "error", reason: e.message, snapshot: board.snapshot() }));
      } catch (e) {
        send(ws, { type: "error", reason: e.message, snapshot: board.snapshot() });
      }
    });
  }
  async function listen(bind, port, tls, origin) {
    const server = tls ? https.createServer(tls, serve) : http.createServer(serve);
    servers.push(server);
    server.on("upgrade", (req, stream, head) => {
      const expected = origin === "lan" ? "https://" + bind + ":" + server.address()?.port : origin || localOrigin;
      if (stopped || req.url !== "/events" || req.headers.origin !== expected ||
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
    if (config.origin) await listen(config.bind, config.port, config.tls, config.origin);
  } catch (e) {
    stop();
    throw e;
  }
  return { board, localOrigin, inviteCompanion,
    diagnostics: () => ({ linked: [...sockets.clients].filter(s => members.has(s.member)).length, tickets: board.data.tickets.length,
      pending: board.data.tickets.filter(t => ["sending", "queued", "review"].includes(t.transfer)).length,
      wifi: !!lan, online: board.online }),
    ownerUrl: localOrigin + "/#" + ownerKey, stop };
}
