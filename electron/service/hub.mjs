import http from "node:http";
import https from "node:https";
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { WebSocketServer, WebSocket } from "ws";
import QRCode from "qrcode-generator";
import { isPrivateIPv4 } from "../hardware.mjs";
import { ServiceBoard } from "./board.mjs";

const secret = () => randomBytes(32).toString("base64url");
const files = new Map([
  ["/", ["index.html", "text/html"]], ["/service.js", ["service.js", "text/javascript"]],
  ["/service.css", ["service.css", "text/css"]],
].map(([route, [file, type]]) => [route, { type, body: readFileSync(new URL(file, import.meta.url)) }]));

function serve(req, res) {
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

export async function startService({ config = {}, valid = () => true, ...options }) {
  const ownerKey = secret();
  const members = new Set();
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 4096, perMessageDeflate: false });
  const servers = [];
  let invite, stopped = false;
  const board = new ServiceBoard({ ...options, changed: broadcast });
  function send(ws, data) {
    if (ws.readyState !== WebSocket.OPEN) return;
    if (ws.bufferedAmount > 1024 * 1024) return ws.terminate();
    ws.send(JSON.stringify(data));
  }
  function broadcast() {
    if (!valid()) return stop();
    const count = [...sockets.clients].filter(ws => ws.member && !ws.owner).length;
    const snapshot = board.snapshot();
    for (const ws of sockets.clients) if (ws.member) send(ws, { type: "state", snapshot, count });
  }
  function stop() {
    if (stopped) return;
    stopped = true;
    clearInterval(heartbeat);
    for (const ws of sockets.clients) ws.terminate();
    sockets.close();
    for (const server of servers) { server.close(); server.closeAllConnections(); }
    members.clear();
    invite = null;
  }
  const heartbeat = setInterval(() => {
    if (!valid()) return stop();
    for (const ws of sockets.clients) {
      if (!ws.alive) ws.terminate();
      else { ws.alive = false; ws.ping(); }
    }
  }, 10000);
  heartbeat.unref();

  let localOrigin;
  function inviteCompanion(origin = config.origin || localOrigin) {
    invite = { key: secret(), until: Date.now() + 120000 };
    return origin + "/#" + invite.key;
  }
  function connect(ws, local) {
    ws.alive = true;
    ws.on("pong", () => { ws.alive = true; });
    const timer = setTimeout(() => { if (!ws.member) ws.terminate(); }, 5000);
    ws.on("error", () => ws.terminate());
    ws.on("close", () => { clearTimeout(timer); if (ws.member && !stopped) broadcast(); });
    ws.on("message", (bytes, binary) => {
      if (stopped || binary || !valid()) return ws.terminate();
      let cmd;
      try { cmd = JSON.parse(bytes.toString()); } catch { return ws.close(1008); }
      if (!cmd || typeof cmd !== "object") return ws.close(1008);
      if (!ws.member) {
        ws.owner = local && cmd.key === ownerKey;
        if (ws.owner) ws.member = ownerKey;
        else if (invite && cmd.key === invite.key && Date.now() < invite.until && members.size < 32) {
          invite = null;
          ws.member = secret();
          members.add(ws.member);
        } else if (members.has(cmd.key)) ws.member = cmd.key;
        else return ws.close(4003);
        clearTimeout(timer);
        send(ws, { type: "welcome", key: ws.member, owner: ws.owner, localOnly: !config.origin,
          tables: board.tables, menu: board.menu });
        broadcast();
        return;
      }
      if (!ws.owner && !members.has(ws.member)) return ws.close(4003);
      if (ws.owner && cmd.op === "invite") {
        const link = inviteCompanion();
        const qr = QRCode(0, "M");
        qr.addData(link);
        qr.make();
        send(ws, { type: "invite", link, image: qr.createDataURL(5, 20) });
        return;
      }
      if (ws.owner && cmd.op === "revoke") {
        members.clear();
        invite = null;
        for (const peer of sockets.clients) if (!peer.owner) peer.close(4003);
        return;
      }
      try {
        const done = board.apply(cmd, ws.owner);
        Promise.resolve(done).then(opened => send(ws, { type: "ack", request: cmd.request, opened }),
          () => send(ws, { type: "error", reason: "storage" }));
      } catch (e) {
        send(ws, { type: "error", reason: e.message, snapshot: board.snapshot() });
      }
    });
  }
  async function listen(bind, port, tls, origin) {
    const server = tls ? https.createServer(tls, serve) : http.createServer(serve);
    servers.push(server);
    server.on("upgrade", (req, stream, head) => {
      if (stopped || req.url !== "/events" || req.headers.origin !== (origin || localOrigin) ||
          req.headers.host !== new URL(origin || localOrigin).host || sockets.clients.size >= 64)
        return stream.destroy();
      sockets.handleUpgrade(req, stream, head, ws => connect(ws, !origin));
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
  return { board, localOrigin, inviteCompanion, ownerUrl: localOrigin + "/#" + ownerKey, stop };
}
