import http from "node:http";
import { once } from "node:events";
import { randomBytes, X509Certificate } from "node:crypto";
import { WebSocket, WebSocketServer } from "ws";
import { serve } from "./hub.mjs";
import { endpoint } from "./network.mjs";

export function readInvitation(input) {
  const data = typeof input === "string" && input.startsWith("caisse220:") && input.length < 2400
    ? JSON.parse(input.slice(10)) : input;
  const station = endpoint(data);
  if (!/^(?:[A-F0-9]{12}|[A-Za-z0-9_-]{43})$/.test(data.key)) throw Error("code");
  return { ...station, key: data.key };
}

// Only ship the installed UI. The remote connection never supplies scripts or
// navigation, and the certificate is scoped to this single outgoing request.
export async function connectStation(input, { timeout = 4000, remembered, remember = () => {} } = {}) {
  const station = readInvitation(input);
  const address = p => "https://" + p.host + ":" + p.port;
  let routes = remembered?.routes?.map(endpoint) || [station];
  const token = randomBytes(32).toString("base64url");

  let credential = station.key, web = remembered?.web, stopped = false;
  const httpd = http.createServer(serve);
  const peers = new WebSocketServer({ noServer: true, maxPayload: 4096, perMessageDeflate: false });
  httpd.listen(0, "127.0.0.1");
  await once(httpd, "listening");
  const origin = "http://127.0.0.1:" + httpd.address().port;
  httpd.on("upgrade", (req, stream, head) => {
    if (stopped || req.headers.host !== new URL(origin).host || req.headers.origin !== origin || req.url !== "/events")
      return stream.destroy();
    peers.handleUpgrade(req, stream, head, client => {
      let link, ready = false;
      const timer = setTimeout(() => client.terminate(), 20000);
      const attempts = [...routes];
      if (web) attempts.push(web);
      client.on("error", () => client.terminate());
      client.on("close", () => { clearTimeout(timer); link?.terminate(); });
      function dial(peer) {
        if (stopped || client.readyState !== WebSocket.OPEN) return;
        const wifi = typeof peer !== "string";
        const target = wifi ? address(peer) : peer;
        const ws = link = new WebSocket(target.replace(/^https:/, "wss:") + "/events", {
          origin: target, handshakeTimeout: timeout, perMessageDeflate: false, maxPayload: 8 * 1024 * 1024,
          ...(wifi ? { ca: new X509Certificate(Buffer.from(peer.pin, "base64url")).toString() } : {}),
        });
        ws.on("error", () => ws.terminate());
        let alive = true;
        const pulse = setInterval(() => {
          if (!alive) return ws.terminate();
          if (ws.readyState === WebSocket.OPEN) { alive = false; ws.ping(); }
        }, 4000);
        ws.on("pong", () => { alive = true; });
        ws.on("open", () => ws.send(JSON.stringify({ key: credential })));
        ws.on("message", bytes => {
          if (client.readyState !== WebSocket.OPEN) return;
          let m;
          try { m = JSON.parse(bytes.toString()); } catch { return ws.terminate(); }
          if (m?.type === "welcome") {
            if (m.owner || typeof m.key !== "string") return ws.terminate();
            if (wifi && m.webOrigin) {
              try {
                const url = new URL(m.webOrigin);
                if (url.protocol === "https:" && url.origin === m.webOrigin && url.origin !== target) web = url.origin;
              } catch { /* Continue on the LAN. */ }
            }
            if (wifi && Array.isArray(m.routes) && m.routes.length === 3) {
              try { routes = m.routes.map(endpoint); } catch { return ws.terminate(); }
            }
            if (wifi) routes.sort((a, b) => Number(address(b) === target) - Number(address(a) === target));
            credential = m.key;
            try { remember({ routes, web, key: credential, expires: m.expires }); } catch { /* Memory only. */ }
            delete m.routes;
            m.key = token;
            m.route = wifi ? "Wi-Fi" : "Web";
            ready = true;
            clearTimeout(timer);
          }
          if (ready) client.send(JSON.stringify(m));
        });
        ws.on("close", code => {
          clearInterval(pulse);
          if (stopped || client.readyState !== WebSocket.OPEN) return;
          if (code === 4001) return client.close(4001);
          if (code === 4003) {
            try { remember(null); } catch {}
            return client.close(4003);
          }
          // A disconnect after the handshake triggers a fresh browser session
          // so an unacknowledged mutation keeps its original request id.
          if (!ready && attempts.length) return dial(attempts.shift());
          client.close(1011);
        });
      }
      client.on("message", bytes => {
        if (!link) {
          let request;
          try { request = JSON.parse(bytes.toString()); } catch { return client.terminate(); }
          if (request?.key !== token) return client.close(4003);
          dial(attempts.shift());
        } else if (ready && link.readyState === WebSocket.OPEN) link.send(bytes.toString());
      });
    });
  });
  return { url: origin + "/#" + token, close() {
    stopped = true;
    for (const ws of peers.clients) ws.terminate();
    peers.close();
    httpd.close();
    httpd.closeAllConnections();
  } };
}
