import { publicationEnabled, publicationRequest } from "./publication.mjs";
import { OfflineSales } from "./offline-sales.mjs";
import { matchesReceipt } from "./receipt.mjs";
import { RegisterOutbox } from "./register-outbox.mjs";
import { todaySections, readSection } from "./today.mjs";
// merchant-bridge.mjs — Desktop Merchant Session, live caisse.bzh API client,
// encrypted vault (Electron safeStorage), SWR GET cache, offline queue,
// Concert V3 TPE bridge (via hardware.mjs), and ESC/POS receipt printing.
// No credential or raw Set-Cookie header ever crosses into the renderer or AOT guest.

import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";

export const CAISSE_ORIGIN = "https://caisse.bzh";
const LOGIN_PATH = "/api/auth/password-login";
const OTP_REQUEST_PATH = "/api/auth/otp/request";
const OTP_VERIFY_PATH = "/api/auth/otp/verify";
const DEVICE_START_PATH = "/api/auth/device/start";
const DEVICE_POLL_PATH = "/api/auth/device/poll";
const DEVICE_CLAIM_PATH = "/api/auth/device/claim";
const STAFF_PATH = "/api/staff";
const POS_PATH = "/app/pos";
const REGISTER_PATH = "/api/register";

const SHOP_RE = /^shop_[a-z0-9_]{1,75}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]+[.][A-Za-z0-9_-]+$/;
const POS_PATH_RE = /^\/app\/s\/([a-z0-9_]{1,64})\/pos$/;
const META_RE = /<meta\s+name=["']pos-verified-context["']\s+content=["']([A-Za-z0-9_.-]{1,2048})["']\s+data-pos-shop=["'](shop_[a-z0-9_]{1,75})["']\s*\/?>/;
const BOOT_RE = /<script\b[^>]*\sid=["']pos-boot["'][^>]*>([\s\S]*?)<\/script>/;

export const ALLOWED_REGISTER_OPS = new Set([
  "saveTicket", "settle", "voidTicket", "openShift", "closeShift",
  "moveTicket", "reserve", "clearReserve", "reprint", "printEntry",
  "setTraining", "mailReceipt", "receiptClient", "refund", "refundLines",
]);

export const ALLOWED_API_PATHS = new Set([
  "/api/clients", "/api/holds", "/api/staff", "/api/memberships/till",
  "/api/cheques-differes", "/api/flash", "/api/alterations",
  "/api/vouchers", "/api/pass-sale", "/api/stock/till", "/api/stock/supply", "/api/stock/catalogue",
  "/api/stock/count", "/api/stock/zones", "/api/customer-accounts",
  "/api/alma", "/api/digest", "/api/cashdrawer", "/api/history", "/api/stock",
  "/api/pricing", "/api/soldes", "/api/exchange", "/api/sale-invoices",
  "/api/vendeurs", "/api/special-orders", "/api/web-commandes",
  "/api/team", "/api/timeclock", "/api/alerts", "/api/statistiques",
  "/api/performance", "/api/fiscal", "/api/establishment", "/api/catalogue", "/api/hw",
  "/api/offline/rules",
]);

const GET_CACHE_STALE_MS = 25_000;
const GET_CACHE_TTL_MS = 10 * 60_000;

function stripCacheBust(p) {
  let out = String(p || "").replace(/([?&])_r=[^&]*&?/g, "$1");
  if (out.endsWith("?") || out.endsWith("&")) out = out.slice(0, -1);
  return out;
}

function basePathOf(pathAndQuery) {
  const s = String(pathAndQuery || "");
  const q = s.indexOf("?");
  return q >= 0 ? s.slice(0, q) : s;
}

function parseSetCookies(res) {
  if (typeof res.headers.getSetCookie === "function") return res.headers.getSetCookie();
  const raw = res.headers.get("set-cookie");
  return raw ? [raw] : [];
}

function writeAtomic(file, data) {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + ".tmp." + process.pid;
  writeFileSync(tmp, data, { mode: 0o600, flush: true });
  renameSync(tmp, file);
}

// Live frames omit checkpoints. Only a fresh register snapshot can establish
// that both the shift and all saved tickets are closed.
function registerIdle(state) {
  return state?.shift === null && !!state.tickets && typeof state.tickets === "object" &&
    !Array.isArray(state.tickets) && Object.keys(state.tickets).length === 0;
}

export class MerchantBridge {
  constructor({ dataDir, safeStorage, journal, offline = () => false, fetchImpl, onHostAction, onExportFile, onPrintReceipt, onConcertCharge, onStatusChange, onToast, log }) {
    this.dataDir = dataDir;
    this.isOffline = offline;
    this.safeStorage = safeStorage;
    this.fetch = fetchImpl || globalThis.fetch.bind(globalThis);
    this.onHostAction = onHostAction;
    this.onExportFile = onExportFile;
    this.onPrintReceipt = onPrintReceipt;
    this.onConcertCharge = onConcertCharge;
    this.onStatusChange = onStatusChange;
    this.onToast = onToast;
    this.log = log || { info() {}, warn() {}, error() {} };
    this.sessionFile = path.join(dataDir, "merchant-session.bin");
    this.bootFile = path.join(dataDir, "merchant-boot.json");
    this.cacheFile = path.join(dataDir, "merchant-get-cache.json");
    this.checkpointFile = path.join(dataDir, "training-checkpoint.json");
    this.tpeFile = path.join(dataDir, "tpe-config.json");
    this.draftQueueFile = path.join(dataDir, "offline-draft-queue.json");
    this.session = null; // { cookie, grant, staffId, shop, posPath, context, allowed, expiresAtMs, summary, offlineCached }
    this.getCache = new Map();
    const file = name => name === "drafts" ? this.draftQueueFile : path.join(dataDir, "payment-intents.json");
    const salesFile = shop => {
      if (!SHOP_RE.test(shop)) throw Error("invalid_shop");
      return path.join(dataDir, "offline-sales-" + shop + ".bin");
    };
    const sales = new OfflineSales({
      shell: "desktop", journal, persisted: () => true, offline,
      store: {
        available: () => !!safeStorage?.isEncryptionAvailable?.() && safeStorage.getSelectedStorageBackend?.() !== "basic_text",
        read: shop => {
          const f = salesFile(shop);
          if (!existsSync(f)) return null;
          const value = this.#decryptJson(readFileSync(f));
          if (!value) throw Error("Unreadable sales journal");
          return value;
        },
        write: (shop, value) => writeAtomic(salesFile(shop), this.#encryptJson(value)),
      },
      terminal: () => this.terminalId,
      request: async (state, path, init) => {
        const current = this.session;
        const res = await this.#send(state, path, init);
        if (this.session === current && current && res.status === 200) {
          this.networkOffline = false;
          current.offlineCached = false;
        }
        return res;
      },
    });
    this.outbox = new RegisterOutbox({
      sales, disconnected: () => this.networkOffline,
      load: name => existsSync(file(name)) ? readFileSync(file(name), "utf8") : null,
      save: (name, raw) => writeAtomic(file(name), raw),
      session: () => this.session,
      send: (...args) => this.#sendRegister(...args),
      changed: () => this.onStatusChange?.(this.statusSummary()),
      warn: onToast,
    });
    this.lastSealedPrint = null;
    this.networkOffline = false;
    this.terminalId = this.#loadOrCreateTerminalId();
    this.#loadDiskGetCache();
  }

  #loadOrCreateTerminalId() {
    const f = path.join(this.dataDir, "terminal-id.txt");
    try {
      if (existsSync(f)) {
        const v = readFileSync(f, "utf8").trim();
        if (/^desk_[a-f0-9]{16}$/.test(v)) return v;
      }
      const id = "desk_" + randomBytes(8).toString("hex");
      writeAtomic(f, id);
      return id;
    } catch {
      return "desk_" + randomBytes(8).toString("hex");
    }
  }

  #encryptJson(obj) {
    const raw = JSON.stringify(obj);
    if (this.safeStorage?.isEncryptionAvailable?.() && this.safeStorage.getSelectedStorageBackend?.() !== "basic_text") {
      return Buffer.concat([Buffer.from("ENC1"), this.safeStorage.encryptString(raw)]);
    }
    throw new Error("Secure storage unavailable");
  }

  #decryptJson(buf) {
    if (!buf || buf.length < 4) return null;
    const tag = buf.subarray(0, 4).toString("ascii");
    const body = buf.subarray(4);
    if (tag === "ENC1") {
      if (!this.safeStorage?.isEncryptionAvailable?.()) return null;
      return JSON.parse(this.safeStorage.decryptString(body));
    }

    return null;
  }

  loadSavedSession() {
    try {
      if (!existsSync(this.sessionFile)) return null;
      const buf = readFileSync(this.sessionFile);
      if (buf.subarray(0, 4).toString() === "RAW1") {
        // Retire legacy plaintext credentials, even without a keyring.
        try { writeAtomic(this.sessionFile, this.#encryptJson(JSON.parse(buf.subarray(4).toString()))); }
        catch { unlinkSync(this.sessionFile); return null; }
        return this.loadSavedSession();
      }
      const saved = this.#decryptJson(buf);
      if (!saved || !saved.cookie || (saved.expiresAtMs && saved.expiresAtMs <= Date.now() + 10_000)) return null;
      return saved;
    } catch {
      return null;
    }
  }

  saveSession(s) {
    try {
      writeAtomic(this.sessionFile, this.#encryptJson({
        cookie: s.cookie,
        grant: s.grant || "",
        staffId: s.staffId || "",
        shop: s.shop || "",
        posPath: s.posPath || "",
        context: s.context || "",
        expiresAtMs: s.expiresAtMs || Date.now() + 28 * 86400_000,
      }));
    } catch (e) {
      try { unlinkSync(this.sessionFile); } catch {}
      this.onToast?.("Trousseau indisponible. Reconnexion nécessaire après fermeture.");
      this.log.warn("saveSession", e.message);
    }
  }

  clearSavedSession() {
    this.session = null;
    this.getCache.clear();
    this.lastSealedPrint = null;
    for (const f of [this.sessionFile, this.bootFile, this.cacheFile]) {
      try { if (existsSync(f)) unlinkSync(f); } catch {}
    }
  }

  loadCachedBoot() {
    try {
      if (!existsSync(this.bootFile)) return null;
      const env = JSON.parse(readFileSync(this.bootFile, "utf8"));
      return env && env.boot && env.shopId ? env : null;
    } catch {
      return null;
    }
  }

  saveCachedBoot(shopId, summary, boot) {
    try {
      writeAtomic(this.bootFile, JSON.stringify({ shopId, summary, boot, savedAtMs: Date.now() }));
    } catch (e) {
      this.log.warn("saveCachedBoot", e.message);
    }
  }

  loadTrainingCheckpoint() {
    try {
      if (!existsSync(this.checkpointFile)) return null;
      const data = JSON.parse(readFileSync(this.checkpointFile, "utf8"));
      return data && typeof data === "object" ? data : null;
    } catch {
      return null;
    }
  }

  saveTrainingCheckpoint(cp) {
    try {
      if (!cp || typeof cp !== "object") return;
      const encoded = JSON.stringify(cp);
      if (encoded.length <= 262144) writeAtomic(this.checkpointFile, encoded);
    } catch {}
  }

  loadTpeConfig() {
    try {
      if (existsSync(this.tpeFile)) return JSON.parse(readFileSync(this.tpeFile, "utf8"));
    } catch {}
    return { enabled: false, vendor: "ingenico", host: "", port: 8888, till: "01", framing: "raw", timeoutS: 60 };
  }

  saveTpeConfig(cfg) {
    const clean = {
      enabled: !!cfg?.enabled,
      vendor: String(cfg?.vendor || "ingenico").slice(0, 32),
      host: String(cfg?.host || "").trim().slice(0, 15),
      port: Number.isInteger(Number(cfg?.port)) ? Number(cfg.port) : 8888,
      till: String(cfg?.till || "01").slice(0, 4),
      framing: String(cfg?.framing || "raw").slice(0, 16),
      timeoutS: Math.max(10, Math.min(180, Number(cfg?.timeoutS) || 60)),
    };
    writeAtomic(this.tpeFile, JSON.stringify(clean, null, 2));
    return clean;
  }

  #loadDiskGetCache() {
    try {
      if (!existsSync(this.cacheFile)) return;
      const raw = JSON.parse(readFileSync(this.cacheFile, "utf8"));
      if (raw && typeof raw === "object") {
        for (const [k, v] of Object.entries(raw)) {
          if (v && v.reply && Date.now() - (v.at || 0) < 24 * 3600_000) {
            this.getCache.set(k, { reply: v.reply, at: Date.now() - GET_CACHE_STALE_MS - 1000 });
          }
        }
      }
    } catch {}
  }

  #persistDiskGetCache() {
    try {
      const obj = {};
      let n = 0;
      for (const [k, v] of this.getCache.entries()) {
        if (++n > 64) break;
        obj[k] = { reply: v.reply, at: v.at };
      }
      writeAtomic(this.cacheFile, JSON.stringify(obj));
    } catch {}
  }

  active() {
    return !!(this.session && this.session.ready);
  }

  publication(scope, method, op, body) {
    return publicationRequest(this, scope, method, op, body, (state, path, init) => this.#send(state, path, init));
  }

  statusSummary() {
    if (!this.active()) return { active: false, pendingQueue: 0 };
    return {
      active: true,
      shopId: this.session.shop,
      publicationScope: this.session.publicationScope,
      ...this.todayStatus(),
      registerIdle: this.session.registerIdle === true,
      shopName: this.session.summary?.shop?.name || "",
      shops: this.session.summary?.shops || [],
      staffName: this.session.summary?.staff?.name || "",
      offline: this.networkOffline || !!this.session.offlineCached,
      ...this.outbox.status(this.session.shop),
    };
  }

  async restoreCachedForInstantBoot() {
    const saved = this.loadSavedSession();
    const cached = this.loadCachedBoot();
    if (!saved || !cached) return null;
    if (saved.shop && saved.shop !== cached.shopId) return null;
    this.session = {
      cookie: saved.cookie,
      grant: saved.grant || "",
      staffId: saved.staffId || "",
      shop: cached.shopId,
      posPath: saved.posPath || "",
      context: saved.context || "",
      allowed: new Set((cached.boot?.shops || []).map((x) => x.id).filter(Boolean).concat(cached.shopId)),
      expiresAtMs: saved.expiresAtMs || Date.now() + 28 * 86400_000,
      summary: cached.summary,
      webOrders: cached.boot.ext?.tillopt?.web?.href === "/app/web-commandes",
      ready: true,
      offlineCached: true,
    };
    await this.outbox.prepare(cached.boot, false);
    return {
      boot: { ...this.outbox.recover(cached.boot), liveMerchant: true, offlineCached: true, offlineCachedAt: cached.savedAtMs || 0 },
      summary: cached.summary,
    };
  }

  async #send(state, reqPath, { method = "GET", headers = {}, body = null, summaryOnly = false } = {}) {
    const h = {
      "User-Agent": "caisse-bzh-desktop/2.0 (PRISM-AOT)",
      "Origin": CAISSE_ORIGIN,
      "Referer": CAISSE_ORIGIN + (state?.posPath || POS_PATH),
      ...headers,
    };
    const cookies = [];
    if (state?.cookie) cookies.push(state.cookie);
    if (state?.grant) cookies.push(state.grant);
    if (cookies.length) h["Cookie"] = cookies.join("; ");
    if (state?.context) {
      if (state.context.includes(".")) h["X-Pos-Context"] = state.context;
      else h["X-Pos-Scope"] = state.context;
    }
    if (state?.shop) h["X-Pos-Shop"] = state.shop;

    let currentPath = reqPath;
    for (let hops = 0; hops < 6; hops++) {
      const res = await this.fetch(CAISSE_ORIGIN + currentPath, {
        method: hops === 0 ? method : "GET",
        headers: h,
        body: hops === 0 ? body : undefined,
        redirect: "manual",
        signal: AbortSignal.timeout(summaryOnly ? 8_000 : ["/api/offline/lease", "/api/offline/rules"].includes(reqPath) ? 5_000 : 35_000),
      });
      if (summaryOnly && res.status >= 300 && res.status < 400) return { status: 401, text: "" };
      if ((reqPath === REGISTER_PATH || reqPath.startsWith("/api/offline/") || reqPath.startsWith("/api/web-publish?")) && res.status >= 300 && res.status < 400) return { status: 401, text: "" };
      for (const sc of parseSetCookies(res)) {
        const pair = sc.split(";")[0]?.trim() || "";
        if (pair.startsWith("inkadmin_session=") && TOKEN_RE.test(pair.slice("inkadmin_session=".length))) {
          if (state) state.cookie = pair;
        } else if (/^pos_staff_[a-f0-9]{32}=/.test(pair)) {
          const val = pair.slice(pair.indexOf("=") + 1);
          if (TOKEN_RE.test(val) && state) state.grant = pair;
        }
      }
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get("location") || "";
        let nextPath = loc;
        if (loc.startsWith(CAISSE_ORIGIN)) nextPath = loc.slice(CAISSE_ORIGIN.length);
        if (!nextPath.startsWith("/")) throw new Error("redirect_blocked");
        const pm = POS_PATH_RE.exec(nextPath.split("?")[0]);
        if (pm && state) {
          state.posPath = nextPath.split("?")[0];
          state.context = pm[1];
        }
        const mSigned = /\/app\/pos\?(?:shop=(shop_[a-z0-9_]{1,75})&)?posContext=([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)/.exec(nextPath);
        if (mSigned && state) {
          if (mSigned[1]) state.shop = mSigned[1];
          state.context = mSigned[2];
        }
        const refreshedCookies = [];
        if (state?.cookie) refreshedCookies.push(state.cookie);
        if (state?.grant) refreshedCookies.push(state.grant);
        if (refreshedCookies.length) h["Cookie"] = refreshedCookies.join("; ");
        currentPath = nextPath;
        continue;
      }
      const text = await res.text();
      return { status: res.status, headers: res.headers, text };
    }
    throw new Error("too_many_redirects");
  }

  async #hydrate(state) {
    const expectedShop = state.shop;
    const target = state.posPath && POS_PATH_RE.test(state.posPath)
      ? state.posPath
      : state.shop ? `${POS_PATH}?shop=${state.shop}` : POS_PATH;
    const res = await this.#send(state, target, { headers: { Accept: "text/html" } });
    if (res.status === 401 || res.status === 403) throw new Error(res.status === 401 ? "session_expired" : "forbidden");
    if (res.status < 200 || res.status >= 300) throw new Error("invalid_response");

    const bm = BOOT_RE.exec(res.text);
    if (!bm) throw new Error("invalid_response");
    const boot = JSON.parse(bm[1]);
    if (boot.noShop) throw new Error("no_shop");
    const bootState = boot.state;
    if (!bootState || bootState.demo === "shared") throw new Error("forbidden");
    const selected = String(boot.shop?.id || "");
    if (!SHOP_RE.test(selected)) throw new Error("invalid_context");
    const mm = META_RE.exec(res.text);
    if ((expectedShop && selected !== expectedShop) || (mm && mm[2] !== selected)) throw new Error("shop_mismatch");
    if (mm && mm[2] === selected) {
      state.context = mm[1];
    }
    state.shop = selected;
    state.publicationScope = publicationEnabled(boot) ? randomBytes(12).toString("hex") : null;
    state.registerIdle = registerIdle(bootState);
    state.training = !!bootState.training;
    state.today = todaySections(boot);
    state.todayScope = randomBytes(12).toString("hex");
    state.webOrders = boot.ext?.tillopt?.web?.href === "/app/web-commandes";
    state.allowed = new Set((boot.shops || []).map((x) => x.id).filter((id) => SHOP_RE.test(id)));
    state.allowed.add(selected);

    const summary = {
      ok: true,
      shop: boot.shop,
      shops: boot.shops || [],
      staff: boot.staff || null,
      team: boot.team || [],
    };
    const mergedBoot = { ...boot, liveMerchant: true, offlineCached: false };
    return { summary, boot: mergedBoot };
  }

  async signInPassword(email, password) {
    const state = {
      cookie: "",
      grant: "",
      staffId: "",
      shop: "",
      posPath: "",
      context: "",
      allowed: new Set(),
      expiresAtMs: Date.now() + 28 * 86400_000,
      ready: false,
      offlineCached: false,
    };
    const form = new URLSearchParams({ email: String(email || "").trim(), password: String(password || ""), return: "/app/pos" });
    const res = await this.#send(state, LOGIN_PATH, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: form.toString(),
    });
    let j = null;
    try { j = JSON.parse(res.text); } catch {}
    if (!j?.ok || !state.cookie) {
      return { ok: false, error: j?.status || j?.error || "login_refused" };
    }
    const hydrated = await this.#hydrate(state);
    state.ready = true;
    state.summary = hydrated.summary;
    this.session = state;
    this.networkOffline = false;
    this.saveSession(state);
    this.saveCachedBoot(state.shop, hydrated.summary, hydrated.boot);
    await this.outbox.prepare(hydrated.boot, true);
    this.onStatusChange?.(this.statusSummary());
    return { ok: true, ...hydrated, boot: this.outbox.recover(hydrated.boot) };
  }

  async otpRequest(phone) {
    try {
      const res = await this.#send(null, OTP_REQUEST_PATH, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ phone: String(phone || "").trim() }),
      });
      const j = JSON.parse(res.text || "{}");
      if (!j?.ok || !j.challengeId) return { ok: false, error: j?.error || "sms_unavailable" };
      return { ok: true, challengeId: String(j.challengeId) };
    } catch {
      return { ok: false, error: "network" };
    }
  }

  async otpVerify(challengeId, code) {
    const state = {
      cookie: "", grant: "", staffId: "", shop: "", posPath: "", context: "",
      allowed: new Set(), expiresAtMs: Date.now() + 28 * 86400_000, ready: false, offlineCached: false,
    };
    try {
      const res = await this.#send(state, OTP_VERIFY_PATH, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ challengeId: String(challengeId || ""), code: String(code || "").trim() }),
      });
      const j = JSON.parse(res.text || "{}");
      if (!j?.ok || !state.cookie) return { ok: false, error: j?.error || "invalid_code" };
      const hydrated = await this.#hydrate(state);
      state.ready = true;
      state.summary = hydrated.summary;
      this.session = state;
      this.networkOffline = false;
      this.saveSession(state);
      this.saveCachedBoot(state.shop, hydrated.summary, hydrated.boot);
      await this.outbox.prepare(hydrated.boot, true);
      this.onStatusChange?.(this.statusSummary());
      return { ok: true, ...hydrated, boot: this.outbox.recover(hydrated.boot) };
    } catch (err) {
      return { ok: false, error: String(err?.message || "network") };
    }
  }

  async deviceStart() {
    try {
      const res = await this.#send(null, DEVICE_START_PATH, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ platform: "desktop", terminalId: this.terminalId }),
      });
      const j = JSON.parse(res.text || "{}");
      if (!j?.ok) return { ok: false, error: j?.error || "unavailable" };
      return {
        ok: true,
        deviceCode: String(j.deviceCode || j.id || ""),
        userCode: String(j.userCode || j.code || ""),
        verifyUrl: String(j.verifyUrl || j.url || `${CAISSE_ORIGIN}/app/appareil`),
      };
    } catch {
      return { ok: false, error: "network" };
    }
  }

  async devicePoll(deviceCode) {
    try {
      const res = await this.#send(null, `${DEVICE_POLL_PATH}?deviceCode=${encodeURIComponent(String(deviceCode || ""))}`, {
        headers: { Accept: "application/json" },
      });
      const j = JSON.parse(res.text || "{}");
      return {
        status: String(j.status || "pending"),
        claimToken: j.claimToken ? String(j.claimToken) : "",
      };
    } catch {
      return { status: "pending", claimToken: "" };
    }
  }

  async deviceClaim(claimToken) {
    const state = {
      cookie: "", grant: "", staffId: "", shop: "", posPath: "", context: "",
      allowed: new Set(), expiresAtMs: Date.now() + 28 * 86400_000, ready: false, offlineCached: false,
    };
    try {
      const res = await this.#send(state, DEVICE_CLAIM_PATH, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ claimToken: String(claimToken || "") }),
      });
      const j = JSON.parse(res.text || "{}");
      if (!j?.ok || !state.cookie) return { ok: false, error: j?.error || "expired" };
      const hydrated = await this.#hydrate(state);
      state.ready = true;
      state.summary = hydrated.summary;
      this.session = state;
      this.networkOffline = false;
      this.saveSession(state);
      this.saveCachedBoot(state.shop, hydrated.summary, hydrated.boot);
      await this.outbox.prepare(hydrated.boot, true);
      this.onStatusChange?.(this.statusSummary());
      return { ok: true, ...hydrated, boot: this.outbox.recover(hydrated.boot) };
    } catch (err) {
      return { ok: false, error: String(err?.message || "network") };
    }
  }

  async #sendRegister(session, payload, id) {
    try {
      const res = await this.#send(session, REGISTER_PATH, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json", "Idempotency-Key": id },
        body: JSON.stringify(payload),
      });
      if (session === this.session) {
        this.networkOffline = false;
        if (res.status >= 200 && res.status < 300) session.offlineCached = false;
        if (res.status === 401) this.clearSavedSession();
      }
      return res;
    } catch (error) {
      if (session === this.session) this.networkOffline = true;
      throw error;
    }
  }

  async flushOfflineQueue(manual = false) {
    if (!this.active()) return 0;
    const count = await this.outbox.flush(manual);
    if (count) this.onToast?.(count + " opération(s) synchronisée(s)");
    return count;
  }

  async refreshSavedLive() {
    const previous = this.session;
    const saved = previous || this.loadSavedSession();
    if (!saved) return { ok: false, error: "signed_out" };
    const state = {
      cookie: saved.cookie,
      grant: saved.grant || "",
      staffId: saved.staffId || "",
      shop: saved.shop || "",
      posPath: saved.posPath || "",
      context: saved.context || "",
      allowed: new Set(),
      expiresAtMs: saved.expiresAtMs || Date.now() + 28 * 86400_000,
      ready: false,
      offlineCached: false,
    };
    try {
      const hydrated = await this.#hydrate(state);
      if (previous !== this.session) return { ok: false, error: "session_changed" };
      state.ready = true;
      state.summary = hydrated.summary;
      this.session = state;
      this.networkOffline = false;
      this.saveSession(state);
      this.saveCachedBoot(state.shop, hydrated.summary, hydrated.boot);
      await this.outbox.prepare(hydrated.boot, true);
      this.onStatusChange?.(this.statusSummary());
      return { ok: true, ...hydrated, boot: this.outbox.recover(hydrated.boot) };
    } catch (err) {
      if (previous !== this.session) return { ok: false, error: "session_changed" };
      const code = String(err?.message || "network");
      if (code === "session_expired" || code === "forbidden") {
        this.clearSavedSession();
        this.onStatusChange?.(this.statusSummary());
        return { ok: false, error: code };
      }
      this.networkOffline = true;
      this.onStatusChange?.(this.statusSummary());
      return { ok: false, error: "network" };
    }
  }

  async switchShop(shopId) {
    if (!this.active() || !SHOP_RE.test(shopId)) return { ok: false, error: "invalid_context" };
    const next = { ...this.session, shop: shopId, grant: "", staffId: "", context: "", posPath: "", ready: false };
    const hydrated = await this.#hydrate(next);
    next.ready = true;
    next.summary = hydrated.summary;
    this.lastSealedPrint = null;
    this.session = next;
    this.getCache.clear();
    this.saveSession(next);
    this.saveCachedBoot(next.shop, hydrated.summary, hydrated.boot);
    await this.outbox.prepare(hydrated.boot, true);
    this.onStatusChange?.(this.statusSummary());
    return { ok: true, ...hydrated, boot: this.outbox.recover(hydrated.boot) };
  }

  async switchStaffPin(pin) {
    if (!this.active() || !/^\d{4}$/.test(String(pin || ""))) return { ok: false, error: "bad_pin" };
    const next = { ...this.session, grant: "" };
    const res = await this.#send(next, STAFF_PATH, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ op: "signin", pin: String(pin) }),
    });
    let j = null;
    try { j = JSON.parse(res.text); } catch {}
    if (!j?.ok || !next.grant) return { ok: false, error: j?.error || "bad_pin" };
    next.staffId = String(j.staff?.id || "");
    const hydrated = await this.#hydrate(next);
    next.ready = true;
    next.summary = hydrated.summary;
    this.lastSealedPrint = null;
    this.session = next;
    this.saveSession(next);
    this.saveCachedBoot(next.shop, hydrated.summary, hydrated.boot);
    await this.outbox.prepare(hydrated.boot, true);
    this.onStatusChange?.(this.statusSummary());
    return { ok: true, ...hydrated, boot: this.outbox.recover(hydrated.boot) };
  }

  signOut() {
    this.clearSavedSession();
    this.onStatusChange?.(this.statusSummary());
  }

  serviceStore(scope, live, strict = false) {
    const id = createHash("sha256").update(scope).digest("hex");
    const file = path.join(this.dataDir, "service-" + id + ".bin");
    if (live && (!this.safeStorage?.isEncryptionAvailable?.() || this.safeStorage.getSelectedStorageBackend?.() === "basic_text"))
      throw Error("Le coffre du système est requis pour le service partagé.");
    const backup = file + ".backup";
    let generation = 0;
    return {
      load: () => {
        const choices = [file, backup].filter(f => existsSync(f));
        if (!choices.length) return null;
        const copies = [];
        for (const source of choices) {
          try {
            const bytes = readFileSync(source);
            const value = live ? this.#decryptJson(bytes) : JSON.parse(bytes.toString("utf8"));
            if (value?.scope !== scope) continue;
            const data = value.version === 2 ? value.data : value;
            if (data?.scope !== scope) continue;
            copies.push({ source, bytes, data, seq: value.generation || 0 });
          } catch { /* Recover only from a valid copy for this service. */ }
        }
        // A voter must never forget a promise by falling back to an older copy.
        if (strict && !copies.some(c => c.source === file)) throw Error("Réplique à vérifier");
        const best = copies.sort((a, b) => b.seq - a.seq)[0];
        if (!best) throw Error("Service indisponible");
        generation = best.seq;
        if (best.source !== file) {
          writeAtomic(file, best.bytes);
          this.onToast?.("Service restauré depuis la sauvegarde locale.");
        }
        return best.data;
      },
      save: data => {
        if (data.scope !== scope) throw Error("scope");
        const value = { version: 2, scope, data, generation: ++generation };
        const bytes = live ? this.#encryptJson(value) : JSON.stringify(value);
        writeAtomic(file, bytes);
        writeAtomic(backup, bytes);
      },
    };
  }

  async readServiceState() {
    const session = this.session;
    if (!session?.ready) return null;
    const res = await this.#send({ ...session }, REGISTER_PATH, { headers: { Accept: "application/json" } });
    if (session !== this.session || [401, 403].includes(res.status)) return { accessDenied: true };
    if (res.status !== 200) return null;
    const state = JSON.parse(res.text);
    if (state.shop?.id !== session.shop || !state.tickets || !state.tables || typeof state.training !== "boolean")
      return { accessDenied: true };
    return state;
  }

  todayStatus() {
    const s = this.session;
    if (!s?.ready || s.training || !s.today?.length || !s.todayScope) return {};
    return { todayScope: s.todayScope };
  }

  async readToday(scope) {
    const session = this.session;
    if (!scope || scope !== this.todayStatus().todayScope) return { changed: true };
    if (this.isOffline()) return { offline: true };
    // Independent GETs bypass the register's offline queue and disk cache.
    const rows = await Promise.all(session.today.map(section => readSection(section, session.shop,
      path => this.#send({ ...session }, path, {
        summaryOnly: true, headers: { Accept: "application/json", "Cache-Control": "no-store" },
      }))));
    if (session !== this.session || scope !== this.todayStatus().todayScope) return { changed: true };
    return this.isOffline() ? { offline: true } : { rows: rows.filter(Boolean) };
  }

  todayModule(scope, key) {
    if (!scope || scope !== this.todayStatus().todayScope || this.isOffline()) return null;
    return this.session.today.find(([id]) => key === id)?.[2] || null;
  }

  async readWebOrders() {
    const session = this.session;
    if (!session?.ready || !session.shop) return null;
    // Do not feed background errors or cookie changes into payment recovery.
    const res = await this.#send({ ...session }, "/api/web-commandes", { headers: { Accept: "application/json" } });
    if (this.session !== session || res.status !== 200) return null;
    const feed = JSON.parse(res.text);
    if (!feed?.ok || feed.shop?.id !== session.shop) return null;
    // A click on a notification must not hit the old offline GET snapshot.
    const key = JSON.stringify([session.shop, session.staffId || session.summary?.staff?.id || "", "/api/web-commandes"]);
    this.getCache.set(key, { reply: { status: 200, j: feed }, at: Date.now() });
    return feed;
  }

  trySync(req) {
    if (!this.active() || req.op !== "merchant/api") return null;
    const method = String(req.method || "GET").toUpperCase();
    if (method !== "GET") return null;
    const reqPath = String(req.path || "");
    if (!reqPath || reqPath.includes("_r=")) return null;
    if (!ALLOWED_API_PATHS.has(basePathOf(reqPath))) return null;
    const key = JSON.stringify([this.session.shop, this.session.staffId || this.session.summary?.staff?.id || "", stripCacheBust(reqPath)]);
    const hit = this.getCache.get(key);
    if (!hit) return null;
    const age = Date.now() - hit.at;
    if (age > GET_CACHE_TTL_MS) return null;
    if (age > GET_CACHE_STALE_MS && !this.networkOffline) {
      // Background SWR revalidation
      this.#apiFetch(reqPath, "GET", null, null).catch(() => {});
    }
    return { data: hit.reply };
  }

  async #apiFetch(reqPath, method, body, idempotencyKey) {
    const base = basePathOf(reqPath);
    if (!ALLOWED_API_PATHS.has(base)) return { status: 403, j: { ok: false, error: "path_not_allowed" } };
    const headers = { Accept: "application/json, text/csv, text/html, text/plain" };
    let wireBody = null;
    if (body && method !== "GET") {
      headers["Content-Type"] = "application/json";
      wireBody = JSON.stringify(body);
    }
    if (idempotencyKey) headers["Idempotency-Key"] = String(idempotencyKey).slice(0, 128);
    try {
      const current = this.session;
      const res = await this.#send(current, reqPath, { method, headers, body: wireBody });
      if (this.session !== current) return { status: 409, j: { ok: false, error: "session_changed" } };
      this.networkOffline = false;
      const ct = String(res.headers.get("content-type") || "").toLowerCase();
      let j = null;
      if (ct.includes("application/json") || res.text.trim().startsWith("{") || res.text.trim().startsWith("[")) {
        try { j = JSON.parse(res.text); } catch {}
      }
      if (method !== "GET" && res.status >= 200 && res.status < 300 && !j)
        return { status: 502, j: { ok: false, error: "invalid_response" } };
      if (!j && res.status >= 200 && res.status < 300) {
        j = { ok: true, text: res.text, mime: ct.split(";")[0] || "text/plain" };
      }
      const reply = { status: res.status, j: j || { ok: false } };
      if (method === "GET" && res.status >= 200 && res.status < 300 && j && !j.text) {
        const key = JSON.stringify([this.session.shop, this.session.staffId || this.session.summary?.staff?.id || "", stripCacheBust(reqPath)]);
        if (this.getCache.size > 64) this.getCache.clear();
        this.getCache.set(key, { reply, at: Date.now() });
        this.#persistDiskGetCache();
      }
      if (res.status === 401) this.clearSavedSession();
      return reply;
    } catch {
      this.networkOffline = true;
      return { status: 0, j: { ok: false, error: "network" } };
    }
  }

  async handle(req) {
    const op = String(req?.op || "");
    if (op === "merchant/action") {
      await this.onHostAction?.(String(req.name || ""));
      return { data: { ok: true } };
    }
    if (op === "merchant/exportFile") {
      await this.onExportFile?.({
        filename: String(req.filename || "export.csv"),
        mime: String(req.mime || "text/csv"),
        content: String(req.content || ""),
      });
      return { data: { ok: true } };
    }
    if (op === "merchant/printLast") {
      if (!this.active() || this.lastSealedPrint?.shopId !== this.session.shop) return { error: "no_receipt" };
      await this.onPrintReceipt?.(this.lastSealedPrint);
      return { data: { ok: true } };
    }
    if (!this.active()) return { error: "signed_out" };

    if (op === "merchant/concert") {
      if (!this.onConcertCharge) return { error: "unavailable" };
      return { data: await this.outbox.concert(req, this.onConcertCharge) };
    }
    if (op === "merchant/api") {
      const reply = await this.#apiFetch(
        String(req.path || ""),
        String(req.method || "GET").toUpperCase(),
        req.body || null,
        req.idempotencyKey || null
      );
      return { data: reply };
    }
    if (op === "merchant/register") {
      const payload = req.payload && typeof req.payload === "object" ? { ...req.payload } : null;
      if (!payload || !ALLOWED_REGISTER_OPS.has(String(payload.op || ""))) {
        return { error: "invalid" };
      }
      payload.terminal = payload.terminal || this.terminalId;
      const session = this.session;
      session.registerIdle = false;
      const reply = await this.outbox.submit(payload, req.offlineTicket);
      if (reply.j.ok && typeof reply.j.training === "boolean") session.training = reply.j.training;
      session.registerIdle = !!reply.j.ok && !reply.j.offline && !reply.j.offlineQueued && registerIdle(reply.j);
      if (reply.j.offlineReason) this.onToast?.(reply.j.offlineReason);
      if (reply.j.offline) this.onToast?.("Vente enregistrée hors ligne · " + reply.j.sale.provisional.no);
      if (reply.j.error === "sales_pending") this.onToast?.("Synchronisez les ventes avant la clôture.");
      if (reply.j.offlineQueued) this.onToast?.("Ticket enregistré sur cet appareil, en attente d’envoi.");
      if (reply.j.error === "drafts_pending") this.onToast?.("Synchronisez les tickets en attente avant d’encaisser.");
      if (["already_paid", "payment_uncertain"].includes(reply.j.error))
        this.onToast?.("Vérifiez le journal avant de recommencer. Aucun nouveau paiement envoyé.");
      const doc = reply.j.nativePrint;
      if (session === this.session && reply.j.ok && ["settle", "refund", "refundLines", "closeShift"].includes(payload.op))
        this.lastSealedPrint = null;
      if (session === this.session && reply.j.ok && doc && !matchesReceipt(doc, reply.j, payload, session.shop))
        this.onToast?.("Opération validée. Ticket incohérent, demandez un duplicata depuis le journal.");
      if (session === this.session && reply.j.ok && matchesReceipt(doc, reply.j, payload, session.shop)) {
        this.lastSealedPrint = doc;
        try {
          await this.onPrintReceipt?.(doc, { auto: true, payload, sale: reply.j.sale });
        } catch {
          this.onToast?.("Opération validée. Vérifiez l’imprimante avant de demander un duplicata.");
        }
      }
      return { data: reply };
    }
    return { error: "unavailable" };
  }
}
