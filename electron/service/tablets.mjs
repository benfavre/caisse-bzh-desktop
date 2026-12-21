import http from "node:http";
import https from "node:https";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { WebSocket, WebSocketServer } from "ws";

const load = name => readFileSync(new URL(name, import.meta.url));
const assets = new Map([
  ["/join/", ["text/html", load("index.html")]],
  ["/join/service.css", ["text/css", load("service.css")]],
  ["/join/service.js", ["text/javascript", load("service.js")]],
  ["/join/sw.js", ["text/javascript", load("tablet-sw.js")]],
  ["/join/manifest.webmanifest", ["application/manifest+json", load("tablet.webmanifest")]],
  ["/join/icon.png", ["image/png", load("../../build/icon.png")]],
]);
export function tabletFiles(req, res) {
  if (req.url === "/join") return res.writeHead(308, { Location: "/join/" }).end();
  const file = assets.get(req.url);
  if (!file || req.method !== "GET") return res.writeHead(404).end();
  res.writeHead(200, {
    "Content-Type": file[0], "Cache-Control": "no-cache", "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff", "Permissions-Policy": "microphone=(), camera=(), geolocation=()",
    "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self' wss:; worker-src 'self'; manifest-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  });
  res.end(file[1]);
}

export function relayConfig(env) {
  const url = new URL(env.CAISSE_JOIN_ORIGIN);
  const token = env.CAISSE_JOIN_TOKEN;
  if (url.protocol !== "https:" || url.href !== url.origin + "/" || !/^[\w-]{43}$/.test(token))
    throw Error("Configuration du relais invalide");
  return { origin: url.origin, token };
}

// One private relay per site behind /join on a trusted HTTPS origin. The
// register opens all upstream connections. No address supplied by a tablet
// is ever dialled, and no credentials or order history are stored here.
export async function tabletRelay({ origin, token, port = 0, tls }) {
  if (!/^[\w-]{43}$/.test(token) || new URL(origin).protocol !== "https:") throw Error("relay");
  const server = tls ? https.createServer(tls, tabletFiles) : http.createServer(tabletFiles);
  const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 8 * 1024 * 1024 });
  const pending = new Map();
  let host;
  server.on("upgrade", (req, stream, head) => {
    const upstream = req.headers.authorization === "Bearer " + token;
    const client = req.url === "/join/events" && req.headers.origin === origin;
    if (req.headers.host !== new URL(origin).host || wss.clients.size >= 100 ||
      (!upstream && !client) || (client && (!host || pending.size >= 24))) return stream.destroy();
    wss.handleUpgrade(req, stream, head, ws => {
      ws.on("error", () => ws.terminate());
      ws.alive = true;
      ws.on("pong", () => { ws.alive = true; });
      if (client) {
        const id = randomBytes(18).toString("base64url");
        const timer = setTimeout(() => { if (pending.has(id)) ws.close(1013); }, 8000);
        const queue = [];
        pending.set(id, { ws, queue });
        ws.on("close", () => { clearTimeout(timer); pending.delete(id); ws.upstream?.terminate(); });
        ws.on("message", (bytes, binary) => {
          if (binary || bytes.length > 4096) return ws.close(1008);
          if (ws.upstream?.readyState === WebSocket.OPEN) ws.upstream.send(bytes.toString());
          else if (!queue.length) queue.push(bytes.toString());
          else ws.close(1008);
        });
        host.send(id);
      } else if (req.url === "/join/host") {
        host?.terminate();
        host = ws;
        ws.on("close", () => { if (host === ws) host = null; });
      } else {
        const id = req.url.split("/").pop();
        const entry = pending.get(id);
        if (!entry || req.url !== "/join/back/" + id) return ws.close(1008);
        pending.delete(id);
        const peer = entry.ws;
        peer.upstream = ws;
        for (const msg of entry.queue) ws.send(msg);
        ws.on("message", bytes => {
          if (peer.readyState !== WebSocket.OPEN || peer.bufferedAmount > 1048576) return peer.terminate();
          peer.send(bytes.toString());
        });
        ws.on("close", code => peer.close([4001, 4003].includes(code) ? code : 1013));
      }
    });
  });
  const pulse = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.alive) ws.terminate();
      else { ws.alive = false; ws.ping(); }
    }
  }, 10000);
  pulse.unref();
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  return { close() {
    clearInterval(pulse);
    for (const ws of wss.clients) ws.terminate();
    wss.close(); server.close(); server.closeAllConnections();
  } };
}

export function linkRelay(config, attach, report) {
  let stopped = false, retry, host, delay = 1000;
  const links = new Set();
  function open(path) {
    const socket = new WebSocket(config.origin.replace(/^https:/, "wss:") + "/join/" + path,
      { headers: { authorization: "Bearer " + config.token }, ca: config.ca, handshakeTimeout: 5000,
        perMessageDeflate: false, maxPayload: 4096 });
    socket.on("error", () => socket.terminate());
    links.add(socket);
    socket.on("close", () => links.delete(socket));
    return socket;
  }
  function dial() {
    if (stopped) return;
    host = open("host");
    let last = Date.now();
    const watchdog = setInterval(() => { if (Date.now() - last > 26000) host.terminate(); }, 6000);
    host.on("ping", () => { last = Date.now(); });
    host.on("open", () => { delay = 1000; report(true); });
    host.on("message", bytes => {
      const id = bytes.toString();
      if (stopped || links.size > 40 || !/^[\w-]{24}$/.test(id)) return;
      const back = open("back/" + id);
      back.on("open", () => { if (!stopped) attach(back); });
    });
    host.on("close", () => {
      clearInterval(watchdog);
      if (stopped) return;
      report(false);
      retry = setTimeout(dial, delay);
      delay = Math.min(delay * 2, 30000);
    });
  }
  dial();
  return () => {
    stopped = true;
    clearTimeout(retry);
    for (const ws of links) ws.terminate();
    report(false);
  };
}
