// caisse.bzh PRISM Web Worker app server for https://app.caisse.bzh/
// Serves the zero-server-state PRISM Web Worker bundle (web-dist, built by
// `node scripts/build-web.mjs --relay-injects-bridge` in benfavre/caisse-bzh-desktop)
// with a lightweight Bun HTTP relay standing in for the Electron main process.
// web-bridge.js exposes the `window.caisse` bridge (mirroring electron/aot-preload.cjs);
// the encrypted session vault and P-256 signed offline journal stay in the browser
// (IndexedDB), so this server keeps no user state. It only relays requests to
// https://caisse.bzh (the app sets Cookie and Origin itself and reads Set-Cookie,
// which browser pages cannot do directly) and, in local mode, raw bytes to a
// private-IPv4 network printer.
//
// Usage:
//   bun web/web-serve.ts --dist ./web-dist --bridge ./web-dist/web-bridge.js
//                                            http://127.0.0.1:8790/, this computer
//   bun web/web-serve.ts --public --port 4395 --host app.caisse.bzh \
//     --dist /home/infra-sj278/caisse-app/dist \
//     --bridge /home/infra-sj278/caisse-app/web-bridge.js
//                                            behind the reverse proxy of https://app.caisse.bzh
//
// Local: bridge calls require the token injected into the page (other sites on this
// computer cannot reach the printer relay) and a local Host (no DNS rebinding).
// Public: no printer relay (it would reach private addresses from the server); only
// the public Host; the caller address is forwarded as X-Forwarded-For and rate-limited.
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";

const arg = (name: string, fallback: string) => {
  const i = process.argv.indexOf(name);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
};
const PUBLIC = process.argv.includes("--public");
const PORT = Number(arg("--port", "8790"));
const DIST = path.resolve(arg("--dist", path.join(import.meta.dir, "..", "web-dist")));
const BRIDGE = path.resolve(arg("--bridge", path.join(DIST, "web-bridge.js")));
const ORIGIN = "https://caisse.bzh";
const TOKEN = PUBLIC ? "" : crypto.randomBytes(24).toString("hex");
const HOSTS = new Set(PUBLIC ? [arg("--host", "app.caisse.bzh")] : [`127.0.0.1:${PORT}`, `localhost:${PORT}`]);
const MAX_BODY = 2 * 1024 * 1024;

// ---- Network: only the caisse.bzh service, redirects returned to the app ----
async function caisseFetch(url: string, init: { method: string; headers: [string, string][]; body?: string }, client: string) {
  const target = new URL(url);
  if (target.origin !== ORIGIN || target.username || target.password) throw new Error("untrusted_origin");
  if (!["GET", "POST"].includes(init?.method)) throw new Error("method");
  const headers = new Headers(Array.isArray(init.headers) ? init.headers : []);
  // The caller, not this relay, is who caisse.bzh sees (logs, rate limits).
  if (PUBLIC) headers.set("x-forwarded-for", client);
  const response = await fetch(target, {
    method: init.method,
    headers,
    body: init.method === "POST" ? init.body : undefined,
    redirect: "manual",
    signal: AbortSignal.timeout(30_000),
  });
  const out: [string, string][] = [];
  response.headers.forEach((value, key) => {
    if (key !== "set-cookie") out.push([key, value]);
  });
  return {
    status: response.status,
    url: response.url || target.href,
    headers: out,
    setCookie: response.headers.getSetCookie(),
    ...(/^(text\/|application\/(json|javascript|xml|x-www-form-urlencoded))/i.test(response.headers.get("content-type") || "text/")
      ? { body: await response.text() }
      : { body: "", b64: Buffer.from(await response.arrayBuffer()).toString("base64") }),
  };
}

// ---- Network devices: raw bytes to a private-IPv4 printer, this computer only ----
const PRIVATE_V4 = /^(10\.\d{1,3}|172\.(1[6-9]|2\d|3[01])|192\.168)\.\d{1,3}\.\d{1,3}$/;
function tcp(host: string, port: number, data: string, read: number, timeoutMs: number, readTimeoutMs: number): Promise<string> {
  const answer = (ok: boolean, sent: boolean, reply: Buffer | null, error?: string) =>
    JSON.stringify({ ok, sent, reply: reply ? reply.toString("base64") : "", error: error || "" });
  host = String(host);
  port = Number(port);
  if (!PRIVATE_V4.test(host) || !Number.isInteger(port) || port < 1 || port > 65535) {
    return Promise.resolve(answer(false, false, null, "address"));
  }
  const bytes = Buffer.from(String(data), "base64");
  if (bytes.length > 512 * 1024) return Promise.resolve(answer(false, false, null, "too_large"));
  const want = Math.max(0, Math.min(64, Number(read) || 0));
  const limit = Math.max(500, Math.min(20000, Number(timeoutMs) || 8000));
  const readLimit = Math.max(100, Math.min(10000, Number(readTimeoutMs) || 800));
  return new Promise((resolve) => {
    let sent = false;
    let done = false;
    let got = Buffer.alloc(0);
    const socket = net.createConnection({ host, port, noDelay: true });
    const finish = (s: string) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(s);
    };
    let timer = setTimeout(() => finish(answer(false, sent, null, "timeout")), limit);
    socket.on("error", (e: any) => finish(answer(false, sent, null, String(e.code || e.message).slice(0, 40))));
    socket.on("connect", () => {
      sent = bytes.length > 0;
      socket.write(bytes, (err) => {
        if (err) return finish(answer(false, sent, null, String((err as any).code || err.message).slice(0, 40)));
        if (!want) return socket.end(() => finish(answer(true, true, null)));
        clearTimeout(timer);
        timer = setTimeout(() => finish(answer(true, true, got)), readLimit);
      });
    });
    socket.on("data", (chunk) => {
      got = Buffer.concat([got, chunk]).subarray(0, want);
      if (want && got.length >= want) finish(answer(true, true, got));
    });
  });
}

// ---- Rate limit per caller (public): a minute window, sign-in posts counted apart ----
const hits = new Map<string, { at: number; n: number; auth: number }>();
function allowed(client: string, auth: boolean) {
  const now = Date.now();
  let h = hits.get(client);
  if (!h || now - h.at > 60_000) hits.set(client, (h = { at: now, n: 0, auth: 0 }));
  h.n++;
  if (auth) h.auth++;
  if (hits.size > 50_000) hits.clear();
  return h.n <= 300 && h.auth <= 10;
}

const page = () =>
  fs
    .readFileSync(path.join(DIST, "index.html"), "utf8")
    // The bridge talks to this server; nothing else is opened up.
    .replace("default-src 'none';", "default-src 'none'; connect-src 'self';")
    .replace(
      '<script type="module" src="./app.js"></script>',
      `${TOKEN ? `<meta name="caisse-token" content="${TOKEN}" />\n    ` : ""}<script src="./web-bridge.js"></script>\n    <script type="module" src="./app.js"></script>`,
    );
const security = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  ...(PUBLIC ? { "strict-transport-security": "max-age=31536000" } : {}),
};

Bun.serve({
  hostname: "127.0.0.1",
  port: PORT,
  maxRequestBodySize: MAX_BODY,
  async fetch(req, server) {
    if (!HOSTS.has(req.headers.get("host") ?? "")) return new Response("Hôte refusé", { status: 421 });
    const url = new URL(req.url);
    if (url.pathname.startsWith("/__caisse/")) {
      // A custom header: another site's page cannot send it without a preflight, which fails here.
      if (req.method !== "POST" || req.headers.get("x-caisse-bridge") !== "1" || (TOKEN && req.headers.get("x-caisse-token") !== TOKEN)) {
        return new Response("Refusé", { status: 403 });
      }
      const name = url.pathname.slice("/__caisse/".length);
      const client = PUBLIC ? (req.headers.get("x-real-ip") ?? "unknown") : (server.requestIP(req)?.address ?? "local");
      try {
        const args = (await req.json()) as any[];
        if (name === "fetch") {
          const auth = args?.[1]?.method === "POST" && /\/(auth|login|connexion)/.test(new URL(String(args[0])).pathname);
          if (PUBLIC && !allowed(client, auth)) {
            return Response.json({ error: "Trop de requêtes, réessayez dans une minute." }, { status: 429 });
          }
          return Response.json({ value: await caisseFetch(String(args[0]), args[1], client) });
        }
        if (name === "tcp" && !PUBLIC) {
          return Response.json({ value: await tcp(...(args as [string, number, string, number, number, number])) });
        }
        if (name === "tcp") {
          return Response.json({
            value: JSON.stringify({
              ok: false,
              sent: false,
              reply: "",
              error: "Imprimante réseau : utilisez l’application de bureau ou le téléphone.",
            }),
          });
        }
        return new Response("Inconnu", { status: 404 });
      } catch (err) {
        return Response.json({ error: String((err as Error)?.message ?? err).slice(0, 200) }, { status: 502 });
      }
    }
    if (url.pathname === "/" || url.pathname === "/index.html") {
      return new Response(page(), {
        headers: { ...security, "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
      });
    }
    if (url.pathname === "/web-bridge.js") {
      return new Response(Bun.file(BRIDGE), {
        headers: { ...security, "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache" },
      });
    }
    const file = path.normalize(path.join(DIST, decodeURIComponent(url.pathname)));
    if (!file.startsWith(DIST + path.sep) || file.endsWith(".map") || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      return new Response("Introuvable", { status: 404 });
    }
    return new Response(Bun.file(file), { headers: { ...security, "cache-control": "no-cache" } });
  },
});
console.log(`caisse.bzh PRISM web: ${PUBLIC ? `https://${[...HOSTS][0]}/ via 127.0.0.1:${PORT}` : `http://127.0.0.1:${PORT}/`}`);
