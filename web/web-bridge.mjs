import { publicationEnabled, publicationRequest } from "../electron/publication.mjs";
import { OfflineSales } from "../electron/offline-sales.mjs";
import { sealSession, readSession, webSalesStore } from "./session-vault.mjs";
import { receiptHtml, matchesReceipt } from "../electron/receipt.mjs";
import { RegisterOutbox } from "../electron/register-outbox.mjs";
// web-bridge.mjs — Browser implementation of window.prismAot for https://app.caisse.bzh/.
// Runs the PRISM register engine inside a dedicated Web Worker (./prism-web-worker.js),
// decodes incremental PRISM frames via shared electron/aot-frames.mjs, and relays live
// merchant requests through web-serve.ts's stateless /__caisse/fetch proxy while storing
// sessions, SWR cache, and offline draft queues strictly inside the browser (localStorage).

import { FrameDecoder } from "../electron/aot-frames.mjs";

const CAISSE_ORIGIN = "https://caisse.bzh";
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

const ALLOWED_REGISTER_OPS = new Set([
  "saveTicket", "settle", "voidTicket", "openShift", "closeShift",
  "moveTicket", "reserve", "clearReserve", "reprint", "printEntry",
  "setTraining", "mailReceipt", "receiptClient", "refund", "refundLines",
]);

const ALLOWED_API_PATHS = new Set([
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

const STORAGE_KEYS = {
  session: "caisse.prism.session.v1",
  boot: "caisse.prism.boot.v1",
  cache: "caisse.prism.getCache.v1",
  checkpoint: "caisse.prism.trainingCp.v1",
  draftQueue: "caisse.prism.offlineQueue.v1",
  payments: "caisse.prism.paymentIntent.v1",
  terminalId: "caisse.prism.terminalId.v1",
  tpe: "caisse.prism.tpe.v1",
  theme: "caisse.prism.theme.v1",
};

function readJson(key, fallback = null) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key, val) {
  try {
    if (val === null || val === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(val));
  } catch {}
}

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

function bridgeToken() {
  return document.querySelector('meta[name="caisse-token"]')?.getAttribute("content") || "";
}

async function relayFetch(url, { method = "GET", headers = {}, body = null } = {}) {
  const token = bridgeToken();
  const relayHeaders = {
    "content-type": "application/json",
    "x-caisse-bridge": "1",
    ...(token ? { "x-caisse-token": token } : {}),
  };
  const headerEntries = Object.entries(headers).map(([k, v]) => [String(k), String(v)]);
  const res = await fetch("/__caisse/fetch", {
    method: "POST",
    headers: relayHeaders,
    signal: AbortSignal.timeout(["/api/offline/lease", "/api/offline/rules"].includes(new URL(url).pathname) ? 5_000 : 35_000),
    body: JSON.stringify([url, { method, headers: headerEntries, body: body ?? undefined }]),
  });
  // A relay denial is a real HTTP response, never permission to settle offline.
  if (res.status >= 400 && res.status < 500) return { status: res.status, headers: [], body: "" };
  const payload = await res.json().catch(() => null);
  if (!res.ok || !payload || payload.error || !payload.value) {
    throw new Error(payload?.error || `relay_http_${res.status}`);
  }
  return payload.value;
}

function getHeader(entries, name) {
  const target = name.toLowerCase();
  for (const [k, v] of entries || []) {
    if (String(k).toLowerCase() === target) return String(v);
  }
  return "";
}

function printThermalHtml(receipt) {
  const html = receiptHtml(receipt);
  const iframe = document.createElement("iframe");
  iframe.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden";
  iframe.onload = () => {
    try {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
    } catch {}
    setTimeout(() => iframe.remove(), 4000);
  };
  iframe.srcdoc = html;
  document.body.appendChild(iframe);
}

function downloadExportFile({ filename, mime, content }) {
  const blob = new Blob([String(content || "")], { type: String(mime || "text/csv;charset=utf-8") });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = String(filename || "export.csv").replace(/[/\\]/g, "_");
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    a.remove();
    URL.revokeObjectURL(url);
  }, 1000);
}

export class BrowserMerchantBridge {
  constructor({ onHostAction, onToast }) {
    this.onHostAction = onHostAction;
    this.onToast = onToast;
    this.session = null;
    this.getCache = new Map();
    const key = name => name === "drafts" ? STORAGE_KEYS.draftQueue : STORAGE_KEYS.payments;
    const sales = new OfflineSales({
      store: webSalesStore, shell: "web", offline: () => !navigator.onLine,
      persisted: async () => {
        try { return !!(await navigator.storage?.persisted() || await navigator.storage?.persist()); }
        catch { return false; }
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
      load: name => localStorage.getItem(key(name)),
      save: (name, raw) => localStorage.setItem(key(name), raw),
      lock: work => navigator.locks.request("caisse.prism.register", work),
      session: () => this.session,
      send: (...args) => this.#sendRegister(...args),
      warn: onToast,
    });
    this.lastSealedPrint = null;
    this.networkOffline = !navigator.onLine;
    this.terminalId = this.#loadOrCreateTerminalId();
    this.#loadGetCache();
  }

  #loadOrCreateTerminalId() {
    try {
      const existing = localStorage.getItem(STORAGE_KEYS.terminalId);
      if (existing && /^[a-z0-9_-]{8,48}$/i.test(existing)) return existing;
    } catch {}
    const bytes = new Uint8Array(8);
    crypto.getRandomValues(bytes);
    const id = "web_" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    try { localStorage.setItem(STORAGE_KEYS.terminalId, id); } catch {}
    return id;
  }

  #loadGetCache() {
    const saved = readJson(STORAGE_KEYS.cache, null);
    if (!saved || typeof saved !== "object") return;
    const now = Date.now();
    for (const [k, v] of Object.entries(saved)) {
      if (v && typeof v.at === "number" && now - v.at <= GET_CACHE_TTL_MS && v.reply) {
        this.getCache.set(k, v);
      }
    }
  }

  #saveGetCache() {
    const obj = {};
    let n = 0;
    for (const [k, v] of this.getCache.entries()) {
      obj[k] = v;
      if (++n >= 48) break;
    }
    writeJson(STORAGE_KEYS.cache, obj);
  }

  loadTpeConfig() {
    const saved = readJson(STORAGE_KEYS.tpe, null);
    return {
      enabled: !!saved?.enabled,
      host: String(saved?.host || ""),
      port: Number(saved?.port || 8888),
      posNum: String(saved?.posNum || "01"),
    };
  }

  saveTpeConfig(cfg) {
    const clean = {
      enabled: !!cfg?.enabled,
      host: String(cfg?.host || "").trim(),
      port: Math.max(1, Math.min(65535, Number(cfg?.port || 8888))),
      posNum: String(cfg?.posNum || "01").slice(0, 2).padStart(2, "0"),
    };
    writeJson(STORAGE_KEYS.tpe, clean);
    return clean;
  }

  loadTrainingCheckpoint() {
    return readJson(STORAGE_KEYS.checkpoint, null);
  }

  saveTrainingCheckpoint(cp) {
    if (cp && typeof cp === "object") writeJson(STORAGE_KEYS.checkpoint, cp);
  }

  active() {
    return !!(this.session && this.session.cookie && this.session.ready);
  }

  publication(scope, method, op, body) {
    return publicationRequest(this, scope, method, op, body, (state, path, init) => this.#send(state, path, init));
  }

  statusSummary() {
    if (!this.active()) {
      return { active: false, offline: this.networkOffline, pendingQueue: 0 };
    }
    const sum = this.session.summary || {};
    return {
      active: true,
      offline: this.networkOffline || !!this.session.offlineCached,
      ...this.outbox.status(this.session.shop),
      shopId: this.session.shop,
      publicationScope: this.session.publicationScope,
      shopName: sum.shop?.name || "",
      shops: sum.shops || [],
      staffName: sum.staff?.name || "",
      staff: sum.staff || null,
      team: sum.team || [],
    };
  }

  async #saveSession(state) {
    try {
      const envelope = await sealSession({
        cookie: state.cookie,
        grant: state.grant || "",
        staffId: state.staffId || "",
        shop: state.shop || "",
        posPath: state.posPath || "",
        context: state.context || "",
        expiresAtMs: state.expiresAtMs || Date.now() + 28 * 86400_000,
      });
      if (state === this.session) localStorage.setItem(STORAGE_KEYS.session, JSON.stringify(envelope));
    } catch {
      if (state !== this.session) return;
      writeJson(STORAGE_KEYS.session, null);
      this.onToast?.("Stockage sécurisé indisponible. Reconnexion nécessaire après fermeture.");
    }
  }

  clearSavedSession() {
    this.lastSealedPrint = null;
    this.session = null;
    this.getCache.clear();
    writeJson(STORAGE_KEYS.session, null);
    writeJson(STORAGE_KEYS.boot, null);
    writeJson(STORAGE_KEYS.cache, null);
  }

  async restoreCachedForInstantBoot() {
    const record = readJson(STORAGE_KEYS.session, null);
    // Migrate old plaintext credentials once, even if encryption is unavailable.
    if (record?.cookie) writeJson(STORAGE_KEYS.session, null);
    const saved = record?.cookie ? record : await readSession(record);
    const cached = readJson(STORAGE_KEYS.boot, null);
    if (!saved?.cookie || !cached?.boot || cached.shopId !== saved.shop) return null;
    if (saved.expiresAtMs && Date.now() > saved.expiresAtMs) return null;
    const state = {
      cookie: saved.cookie,
      grant: saved.grant || "",
      staffId: saved.staffId || "",
      shop: saved.shop || "",
      posPath: saved.posPath || "",
      context: saved.context || "",
      allowed: new Set((cached.summary?.shops || []).map((x) => x.id).filter((id) => SHOP_RE.test(id))),
      expiresAtMs: saved.expiresAtMs || Date.now() + 28 * 86400_000,
      ready: true,
      offlineCached: true,
      summary: cached.summary || {},
    };
    state.allowed.add(state.shop);
    this.session = state;
    if (record?.cookie) await this.#saveSession(state);
    await this.outbox.prepare(cached.boot, false);
    return { summary: state.summary, boot: { ...this.outbox.recover(cached.boot), liveMerchant: true, offlineCached: true } };
  }

  async #send(state, reqPath, { method = "GET", headers = {}, body = null } = {}) {
    const h = {
      Origin: CAISSE_ORIGIN,
      Referer: CAISSE_ORIGIN + (state?.posPath || POS_PATH),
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
      const res = await relayFetch(CAISSE_ORIGIN + currentPath, {
        method: hops === 0 ? method : "GET",
        headers: h,
        body: hops === 0 ? body : undefined,
      });
      if ((reqPath === REGISTER_PATH || reqPath.startsWith("/api/offline/") || reqPath.startsWith("/api/web-publish?")) && res.status >= 300 && res.status < 400) return { status: 401, text: "" };
      for (const sc of res.setCookie || []) {
        const pair = String(sc).split(";")[0]?.trim() || "";
        if (pair.startsWith("inkadmin_session=") && TOKEN_RE.test(pair.slice("inkadmin_session=".length))) {
          if (state) state.cookie = pair;
        } else if (/^pos_staff_[a-f0-9]{32}=/.test(pair)) {
          const val = pair.slice(pair.indexOf("=") + 1);
          if (TOKEN_RE.test(val) && state) state.grant = pair;
        }
      }
      if (res.status >= 300 && res.status < 400) {
        const loc = getHeader(res.headers, "location");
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
      return { status: res.status, headers: res.headers || [], text: String(res.body || "") };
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
    if (!boot.state || boot.state.demo === "shared") throw new Error("forbidden");
    const selected = String(boot.shop?.id || "");
    if (!SHOP_RE.test(selected)) throw new Error("invalid_context");
    const mm = META_RE.exec(res.text);
    if ((expectedShop && selected !== expectedShop) || (mm && mm[2] !== selected)) throw new Error("shop_mismatch");
    if (mm && mm[2] === selected) state.context = mm[1];
    state.shop = selected;
    state.publicationScope = publicationEnabled(boot) ? crypto.randomUUID() : null;
    state.allowed = new Set((boot.shops || []).map((x) => x.id).filter((id) => SHOP_RE.test(id)));
    state.allowed.add(selected);

    const summary = {
      ok: true,
      shop: boot.shop,
      shops: boot.shops || [],
      staff: boot.staff || null,
      team: boot.team || [],
    };
    return { summary, boot: { ...boot, liveMerchant: true, offlineCached: false } };
  }

  async #commitHydrated(state, hydrated) {
    if (this.session?.shop !== state.shop || this.session?.staffId !== state.staffId) this.lastSealedPrint = null;
    state.ready = true;
    state.offlineCached = false;
    state.summary = hydrated.summary;
    this.session = state;
    this.networkOffline = false;
    await this.#saveSession(state);
    if (this.session !== state) throw new Error("session_changed");
    writeJson(STORAGE_KEYS.boot, { shopId: state.shop, summary: hydrated.summary, boot: hydrated.boot, at: Date.now() });
    await this.outbox.prepare(hydrated.boot, true);
    hydrated.boot = this.outbox.recover(hydrated.boot);
  }

  async signInPassword(email, password) {
    const state = { cookie: "", grant: "", staffId: "", shop: "", posPath: "", context: "", allowed: new Set(), expiresAtMs: Date.now() + 28 * 86400_000, ready: false, offlineCached: false };
    try {
      const form = new URLSearchParams({ email: String(email || "").trim(), password: String(password || ""), return: "/app/pos" });
      const res = await this.#send(state, LOGIN_PATH, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body: form.toString(),
      });
      let j = null;
      try { j = JSON.parse(res.text); } catch {}
      if (!j?.ok || !state.cookie) return { ok: false, error: j?.status || j?.error || "login_refused" };
      const hydrated = await this.#hydrate(state);
      await this.#commitHydrated(state, hydrated);
      return { ok: true, ...hydrated };
    } catch (err) {
      return { ok: false, error: String(err?.message || "network") };
    }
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
    const state = { cookie: "", grant: "", staffId: "", shop: "", posPath: "", context: "", allowed: new Set(), expiresAtMs: Date.now() + 28 * 86400_000, ready: false, offlineCached: false };
    try {
      const res = await this.#send(state, OTP_VERIFY_PATH, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ challengeId: String(challengeId || ""), code: String(code || "").trim() }),
      });
      const j = JSON.parse(res.text || "{}");
      if (!j?.ok || !state.cookie) return { ok: false, error: j?.error || "invalid_code" };
      const hydrated = await this.#hydrate(state);
      await this.#commitHydrated(state, hydrated);
      return { ok: true, ...hydrated };
    } catch (err) {
      return { ok: false, error: String(err?.message || "network") };
    }
  }

  async deviceStart() {
    try {
      const res = await this.#send(null, DEVICE_START_PATH, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ platform: "web", terminalId: this.terminalId }),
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
      return { status: String(j.status || "pending"), claimToken: j.claimToken ? String(j.claimToken) : "" };
    } catch {
      return { status: "pending", claimToken: "" };
    }
  }

  async deviceClaim(claimToken) {
    const state = { cookie: "", grant: "", staffId: "", shop: "", posPath: "", context: "", allowed: new Set(), expiresAtMs: Date.now() + 28 * 86400_000, ready: false, offlineCached: false };
    try {
      const res = await this.#send(state, DEVICE_CLAIM_PATH, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ claimToken: String(claimToken || "") }),
      });
      const j = JSON.parse(res.text || "{}");
      if (!j?.ok || !state.cookie) return { ok: false, error: j?.error || "expired" };
      const hydrated = await this.#hydrate(state);
      await this.#commitHydrated(state, hydrated);
      return { ok: true, ...hydrated };
    } catch (err) {
      return { ok: false, error: String(err?.message || "network") };
    }
  }

  async refreshSavedLive() {
    const previous = this.session;
    const saved = previous || await readSession(readJson(STORAGE_KEYS.session, null));
    if (!saved?.cookie) return { ok: false, error: "signed_out" };
    const state = {
      cookie: saved.cookie, grant: saved.grant || "", staffId: saved.staffId || "",
      shop: saved.shop || "", posPath: saved.posPath || "", context: saved.context || "",
      allowed: new Set(), expiresAtMs: saved.expiresAtMs || Date.now() + 28 * 86400_000,
      ready: false, offlineCached: false,
    };
    try {
      const hydrated = await this.#hydrate(state);
      if (previous !== this.session) return { ok: false, error: "session_changed" };
      await this.#commitHydrated(state, hydrated);
      return { ok: true, ...hydrated };
    } catch (err) {
      if (previous !== this.session) return { ok: false, error: "session_changed" };
      const code = String(err?.message || "network");
      if (code === "session_expired" || code === "forbidden") {
        this.clearSavedSession();
        return { ok: false, error: code };
      }
      this.networkOffline = true;
      return { ok: false, error: "network" };
    }
  }

  async switchShop(shopId) {
    if (!this.active() || !SHOP_RE.test(shopId)) return { ok: false, error: "invalid_context" };
    const next = { ...this.session, shop: shopId, grant: "", staffId: "", context: "", posPath: "", ready: false };
    const hydrated = await this.#hydrate(next);
    this.getCache.clear();
    await this.#commitHydrated(next, hydrated);
    return { ok: true, ...hydrated };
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
    await this.#commitHydrated(next, hydrated);
    return { ok: true, ...hydrated };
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

  trySync(req) {
    if (!this.active() || req.op !== "merchant/api") return null;
    if (String(req.method || "GET").toUpperCase() !== "GET") return null;
    const reqPath = String(req.path || "");
    if (!reqPath || reqPath.includes("_r=")) return null;
    if (!ALLOWED_API_PATHS.has(basePathOf(reqPath))) return null;
    const key = JSON.stringify([this.session.shop, this.session.staffId || this.session.summary?.staff?.id || "", stripCacheBust(reqPath)]);
    const hit = this.getCache.get(key);
    if (!hit) return null;
    const age = Date.now() - hit.at;
    if (age > GET_CACHE_TTL_MS) return null;
    if (age > GET_CACHE_STALE_MS && !this.networkOffline) {
      this.#apiFetch(reqPath, "GET", null, null).catch(() => {});
    }
    return { data: hit.reply };
  }

  async #apiFetch(reqPath, method, body, idempotencyKey) {
    if (!ALLOWED_API_PATHS.has(basePathOf(reqPath))) return { status: 403, j: { ok: false, error: "path_not_allowed" } };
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
      const ct = getHeader(res.headers, "content-type").toLowerCase();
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
        if (this.getCache.size > 48) this.getCache.clear();
        this.getCache.set(key, { reply, at: Date.now() });
        this.#saveGetCache();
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
      downloadExportFile({ filename: req.filename, mime: req.mime, content: req.content });
      this.onToast?.(`Export téléchargé : ${req.filename || "export.csv"}`);
      return { data: { ok: true } };
    }
    if (op === "merchant/printLast") {
      if (!this.active() || this.lastSealedPrint?.shopId !== this.session.shop) return { error: "no_receipt" };
      printThermalHtml(this.lastSealedPrint);
      return { data: { ok: true } };
    }
    if (!this.active()) return { error: "signed_out" };
    if (op === "merchant/concert") {
      this.onToast?.("TPE réseau direct disponible sur l’application de bureau ou Android");
      return { error: "unavailable" };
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
      if (!payload || !ALLOWED_REGISTER_OPS.has(String(payload.op || ""))) return { error: "invalid" };
      payload.terminal = payload.terminal || this.terminalId;
      const session = this.session;
      const reply = await this.outbox.submit(payload, req.offlineTicket);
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
          printThermalHtml(doc);
        } catch {
          this.onToast?.("Opération validée. Vérifiez l’imprimante avant de demander un duplicata.");
        }
      }
      return { data: reply };
    }
    return { error: "unavailable" };
  }
}

if (typeof window !== "undefined") {
  const listeners = {
    frame: new Set(),
    toast: new Set(),
    theme: new Set(),
    modal: new Set(),
    rsState: new Set(),
    rsOverlay: new Set(),
  };
  const emit = (bucket, val) => {
    for (const fn of listeners[bucket]) {
      try { fn(val); } catch {}
    }
  };
  const subscribe = (bucket, fn) => {
    listeners[bucket].add(fn);
    return () => listeners[bucket].delete(fn);
  };

  let currentTheme = readJson(STORAGE_KEYS.theme, "light") === "dark" ? "dark" : "light";
  let currentFrame = null;
  let assetMetaPromise = null;
  const decoder = new FrameDecoder();
  let worker = null;
  let nextId = 1;
  const pendingRpc = new Map();
  let queue = Promise.resolve();
  const asyncIds = new Set();
  let epoch = 0;

  const merchant = new BrowserMerchantBridge({
    onToast: (msg) => emit("toast", msg),
    onHostAction: (name) => {
      if (name === "sync" || name === "merchant" || name === "signIn" || name === "signOut") emit("modal", "merchant");
      else if (name === "shops" || name === "switchShop") emit("modal", "shops");
      else if (name === "staff" || name === "switchStaff") emit("modal", "pin");
      else if (name === "tpe") emit("modal", "tpe");
      else if (name === "remoteSupport") emit("toast", "Téléassistance avec contrôle d’écran disponible sur l’application de bureau ou Android");
      else if (name === "scan") emit("toast", "Branchez un lecteur code-barres USB ou saisissez le code dans Recherche");
      else if (name === "printer" || name === "settings") emit("toast", "Impression thermique via le dialogue d’impression du navigateur");
      else emit("modal", "merchant");
    },
  });

  function ensureWorker() {
    if (worker) return worker;
    epoch++;
    decoder.reset();
    asyncIds.clear();
    worker = new Worker("./prism-web-worker.js");
    worker.onmessage = (ev) => {
      const msg = ev.data || {};
      if (msg.booted) return;
      const waiter = pendingRpc.get(msg.id);
      if (waiter) {
        pendingRpc.delete(msg.id);
        try {
          waiter.resolve(JSON.parse(msg.out));
        } catch (err) {
          waiter.reject(new Error("Invalid worker JSON: " + err.message));
        }
      }
    };
    worker.onerror = (err) => {
      for (const w of pendingRpc.values()) w.reject(new Error(err?.message || "Web Worker error"));
      pendingRpc.clear();
      worker = null;
      emit("toast", "Redémarrage du moteur caisse…");
    };
    return worker;
  }

  function rpc(msg) {
    return new Promise((resolve, reject) => {
      const w = ensureWorker();
      const id = nextId++;
      pendingRpc.set(id, { resolve, reject });
      w.postMessage({ id, msg: JSON.stringify(msg) });
    });
  }

  function enqueue(fn) {
    const run = queue.then(fn, fn);
    queue = run.catch(() => {});
    return run;
  }

  async function drainPending(res, myEpoch) {
    let guard = 0;
    while (res && res.pending === true && ++guard <= 24) {
      const req = res.request;
      if (!req) {
        res = await rpc({ op: "finish" });
        continue;
      }
      const op = String(req.op || "");
      const id = Number(req.id);
      if (op === "merchant/api" && String(req.method || "GET").toUpperCase() === "GET") {
        const syncHit = merchant.trySync(req);
        if (syncHit) {
          await rpc(syncHit.error !== undefined ? { op: "settle", id, error: syncHit.error } : { op: "settle", id, data: syncHit.data });
          res = await rpc({ op: "finish" });
          continue;
        }
        asyncIds.add(id);
        await rpc({ op: "detachRead", id });
        merchant.handle(req)
          .then((reply) => settleAsync(id, reply || { error: "unavailable" }, myEpoch))
          .catch(() => settleAsync(id, { error: "unavailable" }, myEpoch));
        res = await rpc({ op: "finish" });
        continue;
      }
      let reply;
      try { reply = await merchant.handle(req); } catch { reply = { error: "unavailable" }; }
      await rpc(reply && reply.error !== undefined ? { op: "settle", id, error: reply.error } : { op: "settle", id, data: reply?.data ?? { ok: true } });
      res = await rpc({ op: "finish" });
    }
    return res;
  }

  function settleAsync(id, reply, myEpoch) {
    return enqueue(async () => {
      if (myEpoch !== epoch || !asyncIds.has(id)) return null;
      asyncIds.delete(id);
      await rpc(reply.error !== undefined ? { op: "settle", id, error: reply.error } : { op: "settle", id, data: reply.data });
      let res = await rpc({ op: "event", event: {} });
      res = await drainPending(res, myEpoch);
      if (res && Array.isArray(res.tree)) {
        const decoded = decoder.decode(res);
        currentFrame = decoded;
        emit("frame", decoded);
        return decoded;
      }
      return null;
    });
  }

  function dispatch(event, { silent = false } = {}) {
    return enqueue(async () => {
      const myEpoch = epoch || (ensureWorker(), epoch);
      let res = await rpc({ op: "event", event });
      res = await drainPending(res, myEpoch);
      if (!res || !Array.isArray(res.tree)) {
        if (res?.error) throw new Error("PRISM error: " + res.error);
        return null;
      }
      const decoded = decoder.decode(res);
      currentFrame = decoded;
      if (!merchant.active() && decoded.checkpoint) {
        merchant.saveTrainingCheckpoint(decoded.checkpoint);
      }
      if (!silent) emit("frame", decoded);
      return decoded;
    });
  }

  function setViewport(width, dark) {
    return enqueue(async () => {
      ensureWorker();
      decoder.reset();
      const w = Math.max(320, Math.min(16384, Math.round(Number(width) || 1280)));
      const res = await rpc({ op: "viewport", width: w, dark: !!dark });
      if (!res?.ready) throw new Error(res?.error || "Viewport setup failed");
      return res;
    });
  }

  function loadAssetMeta() {
    if (!assetMetaPromise) {
      assetMetaPromise = fetch("./caisse.json").then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
    }
    return assetMetaPromise;
  }

  function printerSnapshot() {
    return { mode: "browser", label: "Impression navigateur (80mm / A4)" };
  }

  // Alt+T toggles light/dark theme in the web app
  window.addEventListener("keydown", (ev) => {
    if (ev.altKey && !ev.ctrlKey && !ev.metaKey && ev.key.toLowerCase() === "t") {
      ev.preventDefault();
      currentTheme = currentTheme === "dark" ? "light" : "dark";
      writeJson(STORAGE_KEYS.theme, currentTheme);
      emit("theme", currentTheme);
    }
  });

  window.addEventListener("offline", () => { merchant.networkOffline = true; });
  // Reconcile offline sales, then send outstanding drafts when browser reconnects
  window.addEventListener("online", () => {
    merchant.networkOffline = false;
    merchant.flushOfflineQueue().catch(() => {});
  });
  setInterval(() => {
    if (navigator.onLine) merchant.flushOfflineQueue().catch(() => {});
  }, 30_000);

  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    });
  }

  window.prismAot = Object.freeze({
    async boot(vp) {
      const [meta] = await Promise.all([loadAssetMeta(), setViewport(vp?.width || window.innerWidth, currentTheme === "dark")]);
      const tpeConfig = merchant.loadTpeConfig();
      const initEvent = {
        tab: 0,
        trainingTools: true,
        tpeEnabled: false,
        tpeConfig,
        printerConfig: printerSnapshot(),
      };
      const cached = await merchant.restoreCachedForInstantBoot();
      if (cached) initEvent.merchantBoot = cached.boot;
      else {
        const savedCp = merchant.loadTrainingCheckpoint();
        if (savedCp) initEvent.restore = savedCp;
      }
      const frame = await dispatch(initEvent, { silent: true });
      if (cached) {
        merchant.refreshSavedLive().then((fresh) => {
          if (fresh?.ok) {
            dispatch({ merchantRefresh: fresh.boot, tpeEnabled: false, tpeConfig, printerConfig: printerSnapshot() }).catch(() => {});
          }
        }).catch(() => {});
      }
      return { frame, images: meta.images || {}, theme: currentTheme };
    },
    async resize(vp) {
      await setViewport(vp?.width || window.innerWidth, !!vp?.dark);
      return await dispatch({});
    },
    event: (ev) => dispatch(ev && typeof ev === "object" ? ev : {}),
    action: (index, value) => {
      const page = Number.isInteger(currentFrame?.active) ? currentFrame.active : 0;
      const payload = { index: Number(index), page };
      if (value !== null && value !== undefined) payload.value = String(value);
      return dispatch(payload);
    },
    barcode: (code) => dispatch({ barcode: String(code || "") }),
    back: () => dispatch({ back: true }),
    merchantStatus: async () => merchant.statusSummary(),
    webPublication: (scope, method, op, body) => merchant.publication(scope, method, op, body),
    async merchantLogin(email, password) {
      const res = await merchant.signInPassword(email, password);
      if (res.ok) await dispatch({ merchantBoot: res.boot, tpeEnabled: false, tpeConfig: merchant.loadTpeConfig(), printerConfig: printerSnapshot() });
      return res.ok ? { ok: true, shopName: res.summary?.shop?.name || "" } : res;
    },
    merchantOtpRequest: (phone) => merchant.otpRequest(phone),
    async merchantOtpVerify(challengeId, code) {
      const res = await merchant.otpVerify(challengeId, code);
      if (res.ok) await dispatch({ merchantBoot: res.boot, tpeEnabled: false, tpeConfig: merchant.loadTpeConfig(), printerConfig: printerSnapshot() });
      return res.ok ? { ok: true, shopName: res.summary?.shop?.name || "" } : res;
    },
    merchantDeviceStart: () => merchant.deviceStart(),
    merchantDevicePoll: (code) => merchant.devicePoll(code),
    async merchantDeviceClaim(claimToken) {
      const res = await merchant.deviceClaim(claimToken);
      if (res.ok) await dispatch({ merchantBoot: res.boot, tpeEnabled: false, tpeConfig: merchant.loadTpeConfig(), printerConfig: printerSnapshot() });
      return res.ok ? { ok: true, shopName: res.summary?.shop?.name || "" } : res;
    },
    async merchantSwitchShop(shopId) {
      const res = await merchant.switchShop(shopId);
      if (res.ok) await dispatch({ merchantBoot: res.boot, tpeEnabled: false, tpeConfig: merchant.loadTpeConfig(), printerConfig: printerSnapshot() });
      return { ok: !!res.ok };
    },
    async merchantSwitchPin(pin) {
      const res = await merchant.switchStaffPin(pin);
      if (res.ok) await dispatch({ merchantRefresh: res.boot });
      return { ok: !!res.ok };
    },
    async merchantSignOut() {
      merchant.clearSavedSession();
      await dispatch({ merchantSignOut: true });
      emit("toast", "Déconnecté · mode formation actif");
      return { ok: true };
    },
    merchantReviewed: id => merchant.outbox.reviewed(id),
    async merchantRefresh() {
      await merchant.flushOfflineQueue(true);
      const res = await merchant.refreshSavedLive();
      if (res.ok) await dispatch({ merchantRefresh: res.boot });
      return { ok: !!res.ok };
    },
    tpeGet: async () => merchant.loadTpeConfig(),
    tpeSave: async (cfg) => ({ ok: true, config: merchant.saveTpeConfig(cfg) }),
    tpeSimulate: (cents, outcome) => enqueue(() => rpc({ op: "simulate", cents: Number(cents || 0), outcome: Number(outcome || 0) })),
    openPreferences: async () => { emit("modal", "tpe"); return { ok: true }; },
    remoteSupportStart: async () => ({ ok: false, error: "desktop_required" }),
    remoteSupportStop: async () => ({ ok: true }),
    remoteSupportToggleControl: async () => ({ ok: false }),
    remoteSupportSetMasked: () => {},
    remoteSupportSignal: () => {},
    remoteSupportMediaSource: async () => null,
    onFrame: (cb) => subscribe("frame", cb),
    onToast: (cb) => subscribe("toast", cb),
    onTheme: (cb) => subscribe("theme", cb),
    onModal: (cb) => subscribe("modal", cb),
    onRemoteState: (cb) => subscribe("rsState", cb),
    onRemoteOverlay: (cb) => subscribe("rsOverlay", cb),
  });
}
