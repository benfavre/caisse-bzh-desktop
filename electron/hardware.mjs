// hardware.mjs — raw TCP to the devices of the till's local network (receipt
// printers on 9100, Caisse-AP card terminals on 8888), for release 1.4.0.
//
// The page (https://caisse.bzh) builds every byte and reads every answer; this
// module is a pipe. It carries bytes to a target the LOCAL operator approved
// once in a native dialog, and returns what came back. It never interprets
// money, never retries, never listens. Contract: staging-I1/hardware-shell-R1.md
// of the museum plan, revision 2 (readIdleMs, probe, peer close).
//
//   exchange({ host, port, data, read, timeoutMs, readTimeoutMs, readIdleMs })
//     -> { ok, sent, reply, error }      (the promise never rejects)
//
// Rules: private IPv4 only (10/8, 172.16/12, 192.168/16, last byte not 0 or
// 255), no name, no loopback; port 9100, 8888, 6001, 4000-4010, or 1024-65535;
// target approved once; at most 512 kB out, 64 kB back; one exchange at a time
// per target; 190 s at most. "sent" false ONLY when no byte left.
import net from "node:net";
import { readFile, writeFile, rename } from "node:fs/promises";

export const MAX_BYTES = 512 * 1024;
export const MAX_REPLY = 64 * 1024;
export const MAX_MS = 190000;
export const MAX_IDLE_MS = 10000;
export const MAX_DATA_CHARS = 700000;
const OPEN_PORTS = [9100, 8888, 6001, 4000, 4001, 4002, 4003, 4004, 4005, 4006, 4007, 4008, 4009, 4010];

export function isPrivateIPv4(value) {
  if (typeof value !== "string" || !/^[0-9]{1,3}(\.[0-9]{1,3}){3}$/.test(value)) return false;
  const parts = value.split(".");
  const n = parts.map((p) => Number(p));
  for (let i = 0; i < 4; i++) if (n[i] > 255 || String(n[i]) !== parts[i]) return false;
  if (n[3] === 0 || n[3] === 255) return false;
  return n[0] === 10 || (n[0] === 172 && n[1] >= 16 && n[1] <= 31) || (n[0] === 192 && n[1] === 168);
}

export function allowedPort(port) {
  if (typeof port !== "number" || !Number.isInteger(port)) return false;
  return OPEN_PORTS.includes(port) || (port >= 1024 && port <= 65535);
}

// What a port is usually for, in the approval dialog.
export function portUse(port) {
  if (port === 9100) return "imprimante";
  if (port === 8888) return "terminal de paiement";
  return "appareil";
}

export function targetId(host, port) {
  return host + ":" + port;
}

// The six primitives of a request, coerced; anything else is dropped.
export function cleanRequest(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const int = (v, min, max, d) => (typeof v === "number" && Number.isFinite(v) ? Math.max(min, Math.min(max, Math.floor(v))) : d);
  return {
    host: typeof r.host === "string" ? r.host.slice(0, 15) : "",
    port: typeof r.port === "number" ? r.port : NaN,
    data: typeof r.data === "string" ? r.data : "",
    read: int(r.read, 0, MAX_REPLY, 0),
    timeoutMs: int(r.timeoutMs, 100, MAX_MS, 8000),
    readTimeoutMs: int(r.readTimeoutMs, 0, MAX_MS, 0),
    readIdleMs: int(r.readIdleMs, 0, MAX_IDLE_MS, 0),
  };
}

// The target part of a request: "" when acceptable, else the refusal code.
export function checkTarget(req) {
  if (!isPrivateIPv4(req.host)) return "not_private";
  if (!allowedPort(req.port)) return "bad_port";
  return "";
}

// Approved targets, kept in their own file next to the settings (the settings
// file is a whitelist of the till's options and is not touched).
export class TargetStore {
  constructor(file) {
    this.file = file;
    this.list = [];
    this.loaded = false;
  }
  async load() {
    if (this.loaded) return this.list;
    try {
      const raw = JSON.parse(await readFile(this.file, "utf8"));
      this.list = (Array.isArray(raw) ? raw : []).filter((t) => t && isPrivateIPv4(t.host) && allowedPort(t.port)).slice(0, 64)
        .map((t) => ({ host: t.host, port: t.port, at: typeof t.at === "string" ? t.at.slice(0, 40) : "" }));
    } catch {
      this.list = [];
    }
    this.loaded = true;
    return this.list;
  }
  async has(host, port) {
    await this.load();
    return this.list.some((t) => t.host === host && t.port === port);
  }
  async add(host, port) {
    await this.load();
    if (!this.list.some((t) => t.host === host && t.port === port)) this.list.push({ host, port, at: new Date().toISOString() });
    await this.save();
  }
  async forget(id) {
    await this.load();
    const before = this.list.length;
    this.list = this.list.filter((t) => targetId(t.host, t.port) !== id);
    if (this.list.length !== before) await this.save();
    return before !== this.list.length;
  }
  async save() {
    await writeFile(this.file + ".tmp", JSON.stringify(this.list, null, 2));
    await rename(this.file + ".tmp", this.file);
  }
}

const busy = new Set();

// Upper bound of one exchange, in ms (also what the page waits for at most).
export function hardLimitMs(req) {
  return Math.min(MAX_MS + 5000, (req.timeoutMs || 0) + (req.readTimeoutMs || 0) + 5000);
}

// One exchange. opts.approve(host, port) -> Promise<boolean> is the native
// dialog (asked only for a target not yet approved); opts.store the approvals;
// opts.connect(host, port) -> net.Socket for tests (defaults to net.connect).
export async function exchange(raw, opts = {}) {
  const refuse = (error) => ({ ok: false, sent: false, reply: "", error });
  const req = cleanRequest(raw);
  const bad = checkTarget(req);
  if (bad) return refuse(bad);
  if (req.data.length > MAX_DATA_CHARS || !/^[A-Za-z0-9+/]*={0,2}$/.test(req.data)) return refuse("too_large");
  const bytes = Buffer.from(req.data, "base64");
  if (bytes.length > MAX_BYTES) return refuse("too_large");
  const id = targetId(req.host, req.port);
  if (busy.has(id)) return refuse("busy");
  busy.add(id);
  try {
    const store = opts.store || null;
    let approved = store ? await store.has(req.host, req.port) : false;
    if (!approved) {
      approved = opts.approve ? await opts.approve(req.host, req.port).catch(() => false) : false;
      if (!approved) return refuse("not_approved");
      if (store) await store.add(req.host, req.port).catch(() => undefined);
    }
    return await new Promise((resolve) => {
      const got = [];
      let gotLen = 0, sent = false, done = false, readTimer = null, idleTimer = null;
      const want = req.read;
      const sock = opts.connect ? opts.connect(req.host, req.port) : net.connect({ host: req.host, port: req.port });
      const finish = (ok, error) => {
        if (done) return;
        done = true;
        clearTimeout(guard);
        clearTimeout(hard);
        if (readTimer) clearTimeout(readTimer);
        if (idleTimer) clearTimeout(idleTimer);
        try { sock.destroy(); } catch { /* closed */ }
        const reply = Buffer.concat(got).subarray(0, want);
        resolve({ ok, sent, reply: reply.toString("base64"), error });
      };
      const guard = setTimeout(() => finish(false, sent ? "timeout" : "connect"), req.timeoutMs);
      // The whole exchange, whatever happens (a device that stops reading
      // mid-write never calls back): connect + read time + 5 s, 195 s at most.
      const hard = setTimeout(() => finish(gotLen > 0, gotLen > 0 ? "" : sent ? "timeout" : "connect"), hardLimitMs(req));
      sock.on("connect", () => {
        clearTimeout(guard);
        if (!bytes.length) { finish(true, ""); return; } // a probe: nothing is written
        sent = true;
        sock.write(bytes, (err) => {
          if (err) { finish(false, "write"); return; }
          if (!want || !req.readTimeoutMs) { finish(true, ""); return; }
          readTimer = setTimeout(() => finish(true, ""), req.readTimeoutMs);
        });
      });
      sock.on("data", (chunk) => {
        if (gotLen < MAX_REPLY) { got.push(chunk.subarray(0, MAX_REPLY - gotLen)); gotLen += Math.min(chunk.length, MAX_REPLY - gotLen); }
        if (want && gotLen >= want) { finish(true, ""); return; }
        if (req.readIdleMs) {
          if (idleTimer) clearTimeout(idleTimer);
          idleTimer = setTimeout(() => finish(true, ""), req.readIdleMs);
        }
      });
      sock.on("end", () => { if (gotLen) finish(true, ""); });
      sock.on("close", () => { if (gotLen) finish(true, ""); else finish(sent && !want, sent ? "write" : "connect"); });
      sock.on("error", () => finish(false, sent ? "write" : "connect"));
    });
  } finally {
    busy.delete(id);
  }
}

// spool: raw bytes to a printer of this computer (spooler.mjs, 1.5.0)
export function caps(version) {
  return { tcp: true, readIdle: true, probe: true, spool: true, version: String(version || "") };
}
