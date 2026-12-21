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
export async function connectStation(input, { timeout = 4000 } = {}) {
  const station = readInvitation(input);
  const local = "https://" + station.host + ":" + station.port;
  const token = randomBytes(32).toString("base64url");
  const cert = new X509Certificate(Buffer.from(station.pin, "base64url"));
  let credential = station.key, web, stopped = false;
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
      const timer = setTimeout(() => client.terminate(), 12000);
      client.on("error", () => client.terminate());
      client.on("close", () => { clearTimeout(timer); link?.terminate(); });
      function dial(target) {
        if (stopped || client.readyState !== WebSocket.OPEN) return;
        const wifi = target === local;
        const ws = link = new WebSocket(target.replace(/^https:/, "wss:") + "/events", {
          origin: target, handshakeTimeout: timeout, perMessageDeflate: false, maxPayload: 8 * 1024 * 1024,
          ...(wifi ? { ca: cert.toString() } : {}),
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
                if (url.protocol === "https:" && url.origin === m.webOrigin && url.origin !== local) web = url.origin;
              } catch { /* Continue on the LAN. */ }
            }
            credential = m.key;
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
          if (code === 4003) return client.close(4003);
          // A disconnect after the handshake triggers a fresh browser session
          // so an unacknowledged mutation keeps its original request id.
          if (!ready && wifi && web) return dial(web);
          client.close(1011);
        });
      }
      client.on("message", bytes => {
        if (!link) {
          let request;
          try { request = JSON.parse(bytes.toString()); } catch { return client.terminate(); }
          if (request?.key !== token) return client.close(4003);
          dial(local);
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
