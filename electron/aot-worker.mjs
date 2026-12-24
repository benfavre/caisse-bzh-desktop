// aot-worker.mjs - Owns the compiled PRISM AOT worker (Perry prism-worker /
// prism-worker.exe or Bun 1.5+ AOT prism-worker / prism-worker.aot) in a
// dedicated OS child process off Electron's UI & main event loops. Serializes
// every JSON-line request in strict FIFO order and bridges async merchant/*
// host requests seamlessly.

import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { FrameDecoder } from "./aot-frames.mjs";

function readManifestFile(manifestFile) {
  if (!manifestFile || !existsSync(manifestFile)) return null;
  try {
    const parsed = JSON.parse(readFileSync(manifestFile, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

export function resolveWorkerCommand(manifest, workerBin, env = process.env) {
  if (manifest?.compiler === "bun-aot" && manifest?.runtimeMode === "shared") {
    const bunBin = String(env?.PRISM_BUN_BIN || env?.BUN_BIN || "bun").trim() || "bun";
    return { command: bunBin, args: ["--aot-program-file", workerBin] };
  }
  return { command: workerBin, args: [] };
}

export function resolveAotDir({ appPath, resourcesPath, isPackaged, platform = process.platform }) {
  const candidates = isPackaged
    ? [path.join(resourcesPath, "aot"), path.join(appPath, "aot")]
    : [path.join(appPath, "aot"), path.join(resourcesPath || appPath, "aot")];
  const defaultWorkerName = platform === "win32" ? "prism-worker.exe" : "prism-worker";
  for (const dir of candidates) {
    const assetFile = path.join(dir, "caisse.json");
    if (!existsSync(assetFile)) continue;
    const manifestFile = path.join(dir, "manifest.json");
    const manifest = readManifestFile(manifestFile);
    const workerName =
      manifest?.worker === "prism-worker.aot" ? "prism-worker.aot" : defaultWorkerName;
    const workerBin = path.join(dir, workerName);
    if (existsSync(workerBin)) {
      return { dir, workerBin, assetFile, manifestFile };
    }
  }
  return null;
}

export function isMerchantFrame(frame, shop) {
  return !!shop?.id && Array.isArray(frame?.tree) && frame.checkpoint === null &&
    frame.identity?.name === (shop.name || "caisse.bzh");
}

export class AotWorkerHost {
  constructor({ workerBin, assetFile, manifestFile, manifest, env, onRequest, onFrame, onError, log }) {
    this.workerBin = workerBin;
    this.assetFile = assetFile;
    this.manifestFile = manifestFile || (workerBin ? path.join(path.dirname(workerBin), "manifest.json") : null);
    this.manifest = manifest || null;
    this.env = env || process.env;
    this.onRequest = onRequest; // async (request) => { data } | { error }
    this.onFrame = onFrame;     // (decodedFrame, meta) => void
    this.onError = onError;     // (err) => void
    this.log = log || { info() {}, warn() {}, error() {} };
    this.decoder = new FrameDecoder();
    this.child = null;
    this.stdoutBuf = "";
    this.waiters = [];
    this.queue = Promise.resolve();
    this.pendingCommands = 0;
    this.asyncIds = new Set();
    this.viewportState = { width: 1366, dark: false };
    this.closed = false;
    this.started = false;
    this.lastFrame = null;
    this.assetMeta = null;
    this.epoch = 0;
  }

  loadManifest() {
    if (!this.manifest) {
      this.manifest = readManifestFile(this.manifestFile);
    }
    return this.manifest;
  }

  loadAssetMetadata() {
    if (!this.assetMeta) {
      this.assetMeta = JSON.parse(readFileSync(this.assetFile, "utf8"));
    }
    return this.assetMeta;
  }

  startProcess() {
    if (this.child && !this.child.killed && this.child.exitCode === null) return;
    this.closed = false;
    this.stdoutBuf = "";
    this.waiters = [];
    this.asyncIds.clear();
    this.decoder.reset();
    this.epoch++;

    const manifest = this.loadManifest();
    const { command, args } = resolveWorkerCommand(manifest, this.workerBin, this.env);
    const child = spawn(command, args, {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this.child = child;
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      if (child !== this.child) return;
      this.stdoutBuf += chunk;
      let idx;
      while ((idx = this.stdoutBuf.indexOf("\n")) !== -1) {
        let line = this.stdoutBuf.slice(0, idx);
        this.stdoutBuf = this.stdoutBuf.slice(idx + 1);
        if (line.endsWith("\r")) line = line.slice(0, -1);
        if (!line) continue;
        const next = this.waiters.shift();
        if (next) {
          try {
            next.resolve(JSON.parse(line));
          } catch (err) {
            next.reject(new Error("Invalid worker JSON: " + err.message));
          }
        }
      }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (d) => {
      const msg = String(d).trim();
      if (msg) this.log.warn("aot-worker stderr", msg.slice(0, 400));
    });
    const fail = err => {
      // A late exit or final reply from a retired worker must never complete
      // or reject an RPC that belongs to its replacement.
      if (child !== this.child) return;
      while (this.waiters.length) this.waiters.shift().reject(err);
      this.child = null;
      this.started = false;
      if (!this.closed) {
        this.log.error("aot-worker unexpected exit", err.message);
        this.onError?.(err);
      }
    };
    child.on("error", fail);
    child.stdin.on("error", fail);
    child.on("exit", (code, signal) => fail(new Error(`AOT worker exited (code=${code}, signal=${signal})`)));
  }

  #rpc(msg) {
    return new Promise((resolve, reject) => {
      if (!this.child || this.child.exitCode !== null) {
        return reject(new Error("AOT worker is not running"));
      }
      this.waiters.push({ resolve, reject });
      try {
        this.child.stdin.write(JSON.stringify(msg) + "\n", "utf8");
      } catch (err) {
        this.waiters.pop();
        reject(err);
      }
    });
  }

  #enqueue(fn) {
    this.pendingCommands++;
    const run = this.queue.then(fn, fn).finally(() => { this.pendingCommands--; });
    this.queue = run.catch(() => {});
    return run;
  }

  async setViewport(width, dark = false) {
    const w = Math.max(320, Math.min(16384, Math.round(Number(width) || 1280)));
    const isDark = !!dark;
    this.viewportState = { width: w, dark: isDark };
    return this.#enqueue(async () => {
      this.startProcess();
      this.decoder.reset();
      const res = await this.#rpc({ op: "viewport", width: w, dark: isDark });
      if (!res?.ready) throw new Error(res?.error || "Viewport setup failed");
      return res;
    });
  }

  async dispatch(event) {
    const startNs = process.hrtime.bigint();
    return this.#enqueue(async () => {
      if (this.closed) return null;
      // A training register owns a demo catalogue, action indexes and frame
      // caches. Start the merchant at a clean viewport, as on a cold launch.
      const leaveDemo = !!(event.merchantBoot && this.lastFrame?.checkpoint);
      if (leaveDemo) await this.close();
      this.startProcess();
      const myEpoch = this.epoch;
      if (leaveDemo) {
        const ready = await this.#rpc({ op: "viewport", ...this.viewportState });
        if (!ready?.ready) throw Error("Register viewport unavailable");
      }
      let res = await this.#rpc({ op: "event", event });
      res = await this.#drainPending(res, myEpoch);
      if (!res || !Array.isArray(res.tree)) {
        if (res?.error) throw new Error("AOT error: " + res.error);
        return null;
      }
      const decoded = this.decoder.decode(res);
      if (event.merchantBoot && !isMerchantFrame(decoded, event.merchantBoot.shop)) {
        throw Error("Unexpected register identity");
      }
      this.started = true;
      this.lastFrame = decoded;
      const ms = Number(process.hrtime.bigint() - startNs) / 1e6;
      this.onFrame?.(decoded, { ms });
      return decoded;
    });
  }

  async settleAsyncReply(id, reply, myEpoch) {
    return this.#enqueue(async () => {
      if (this.closed || !this.child || myEpoch !== this.epoch || !this.asyncIds.has(id)) return null;
      this.asyncIds.delete(id);
      const msg = reply.error !== undefined
        ? { op: "settle", id, error: reply.error }
        : { op: "settle", id, data: reply.data };
      await this.#rpc(msg);
      let res = await this.#rpc({ op: "event", event: {} });
      res = await this.#drainPending(res, myEpoch);
      if (res && Array.isArray(res.tree)) {
        const decoded = this.decoder.decode(res);
        this.lastFrame = decoded;
        this.onFrame?.(decoded, { asyncReply: id });
        return decoded;
      }
      return null;
    });
  }

  async #drainPending(res, myEpoch) {
    let guard = 0;
    while (res && res.pending === true && ++guard <= 24) {
      const req = res.request;
      if (!req) {
        res = await this.#rpc({ op: "finish" });
        continue;
      }
      const op = String(req.op || "");
      const id = Number(req.id);
      if (!this.onRequest) {
        await this.#rpc({ op: "cancel", id });
        res = await this.#rpc({ op: "finish" });
        continue;
      }
      // Match Android's non-blocking GET pattern: try synchronous cache first,
      // otherwise detach GET reads so UI renders Frame 1 immediately and settles on arrival.
      if (op === "merchant/api" && String(req.method || "GET").toUpperCase() === "GET") {
        const syncHit = this.onRequest.trySync?.(req);
        if (syncHit) {
          await this.#rpc(syncHit.error !== undefined ? { op: "settle", id, error: syncHit.error } : { op: "settle", id, data: syncHit.data });
          res = await this.#rpc({ op: "finish" });
          continue;
        }
        this.asyncIds.add(id);
        await this.#rpc({ op: "detachRead", id });
        Promise.resolve(this.onRequest.handle(req))
          .then((reply) => this.settleAsyncReply(id, reply || { error: "unavailable" }, myEpoch))
          .catch(() => this.settleAsyncReply(id, { error: "unavailable" }, myEpoch));
        res = await this.#rpc({ op: "finish" });
        continue;
      }
      // Blocking merchant operation (register/settle/concert/POST/action/exportFile/printLast)
      let reply;
      try {
        reply = await this.onRequest.handle(req);
      } catch {
        reply = { error: "unavailable" };
      }
      const settleMsg = reply && reply.error !== undefined
        ? { op: "settle", id, error: reply.error }
        : { op: "settle", id, data: reply?.data ?? { ok: true } };
      await this.#rpc(settleMsg);
      res = await this.#rpc({ op: "finish" });
    }
    return res;
  }

  async simulateConcert(cents, outcome) {
    return this.#enqueue(async () => {
      this.startProcess();
      return await this.#rpc({ op: "simulate", cents, outcome });
    });
  }

  async trainingCents() {
    return this.#enqueue(async () => {
      if (!this.child) return 0;
      const r = await this.#rpc({ op: "trainingCents" });
      return Number(r?.cents || 0);
    });
  }

  async close() {
    this.closed = true;
    this.started = false;
    this.epoch++;
    this.asyncIds.clear();
    while (this.waiters.length) this.waiters.shift().reject(new Error("AOT worker closed"));
    const child = this.child;
    this.child = null;
    if (!child) return;
    try {
      child.stdin.write('{"op":"close"}\n');
      child.stdin.end();
    } catch {}
    setTimeout(() => {
      try { if (child.exitCode === null) child.kill(); } catch {}
    }, 800).unref?.();
  }
}
