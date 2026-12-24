import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import jsQR from "jsqr";
import { MerchantBridge, shopScopeFromLink } from "../electron/merchant-bridge.mjs";
import { BrowserMerchantBridge } from "../web/web-bridge.mjs";

const code = "ABCD-2345";
const start = {
  ok: true, userCode: code, pollSecret: "a".repeat(64), interval: 2, expiresIn: 600,
  verificationUrl: "https://caisse.bzh/auth/acces?code=" + code,
};
const approved = { ok: true, status: "approved" };
const cookie = "inkadmin_session=mock.fixture; Path=/; HttpOnly; Secure";
const shop = { id: "shop_fixture", name: "Essai" };
const boot = { shop, shops: [shop], state: { training: true, sales: [], tickets: {} }, team: [] };

function decode({ size, bits }) {
  const scale = 4;
  const w = (size + 8) * scale;
  const image = new Uint8ClampedArray(w * w * 4).fill(255);
  for (let y = 0; y < size * scale; y++) {
    for (let x = 0; x < size * scale; x++) {
      if (bits[Math.floor(y / scale) * size + Math.floor(x / scale)] !== "1") continue;
      const at = ((y + 4 * scale) * w + x + 4 * scale) * 4;
      image.fill(0, at, at + 3);
    }
  }
  return jsQR(image, w, w)?.data;
}

function fixture(t, web = false) {
  const dir = mkdtempSync(join(tmpdir(), "caisse-phone-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = new Map(), calls = [];
  const f = { db, calls, dir, start, poll: () => [{ ok: true, status: "pending" }], bootstrap: () => boot };
  const request = async (target, init) => {
    if (web) {
      assert.equal(target, "/__caisse/fetch");
      [target, init] = JSON.parse(init.body);
      init.headers = Object.fromEntries(init.headers);
    }
    const url = new URL(target);
    calls.push({ path: url.pathname + url.search, init });
    let data, setCookie = [], status = 200;
    if (f.accept && ["/api/auth/password-login", "/api/auth/otp/verify"].includes(url.pathname)) {
      data = { ok: true }; setCookie = [cookie];
    } else if (url.pathname === "/api/auth/password-login") {
      status = 401;
      data = { ok: false, error: "Email ou mot de passe incorrect." };
    } else if (url.pathname === "/api/auth/device/start") {
      data = await f.start;
      status = f.startStatus || status;
    } else if (url.pathname === "/api/auth/device/poll") {
      [data, setCookie = [], status = 200] = await f.poll();
    } else if (url.pathname === "/app/pos" || url.pathname === "/app/s/fixture/pos") {
      status = f.shopStatus || status;
      data = '<script id="pos-boot">' + JSON.stringify(await f.bootstrap()) + '</script>';
    } else if (url.pathname.startsWith("/api/offline/")) {
      data = { ok: false };
      status = 403;
    } else throw Error("Unexpected request");
    const body = typeof data === "string" ? data : JSON.stringify(data);
    return web ? Response.json({ value: { status, body, setCookie, headers: [] } }) :
      new Response(body, { status, headers: setCookie.map(x => ["Set-Cookie", x]) });
  };
  if (web) {
    for (const [k, value] of Object.entries({
      localStorage: { getItem: k => db.get(k) ?? null, setItem: (k,v) => db.set(k,v), removeItem: k => db.delete(k) },
      document: { querySelector: () => null }, fetch: request,
      navigator: { onLine: true, locks: { request: (_, work) => work() } },
    })) {
      const old = Object.getOwnPropertyDescriptor(globalThis, k);
      Object.defineProperty(globalThis, k, { value, configurable: true });
      t.after(() => old ? Object.defineProperty(globalThis, k, old) : delete globalThis[k]);
    }
  }
  f.bridge = web ? new BrowserMerchantBridge({}) : new MerchantBridge({
    dataDir: dir, fetchImpl: request,
    safeStorage: { isEncryptionAvailable: () => true, encryptString: x => Buffer.from(x), decryptString: x => x.toString() },
  });
  return f;
}

for (const web of [false, true]) {
  const name = web ? "PWA" : "Electron";
  test(name + " scans the official URL, polls by POST and opens the approved shop once", async t => {
    const f = fixture(t, web), b = f.bridge;
    const prompt = await b.deviceStart();
    assert.equal(prompt.ok, true);
    assert.equal(prompt.userCode, code);
    assert.equal(decode(prompt.qr), start.verificationUrl);
    assert.equal(prompt.interval, web ? 8 : 2);
    if (web) assert.ok(1 + Math.floor(60 / prompt.interval) < 10);
    assert.ok(!JSON.stringify(prompt).includes(start.pollSecret));
    assert.match(JSON.parse(f.calls[0].init.body).deviceName, /caisse.bzh/);
    assert.equal((await b.devicePoll(code)).status, "pending");
    assert.equal(b.session, null);
    f.poll = () => [approved, [cookie]];
    const result = await b.devicePoll(code);
    assert.equal(result.ok, true);
    assert.equal(result.boot.shop.id, shop.id);
    assert.ok(!JSON.stringify(result).includes("mock.fixture"));
    assert.deepEqual(f.calls.slice(0, 4).map(x => x.path), [
      "/api/auth/device/start", "/api/auth/device/poll", "/api/auth/device/poll", "/app/pos",
    ]);
    for (const { init } of f.calls.slice(1, 3)) {
      assert.equal(init.method, "POST");
      assert.deepEqual(JSON.parse(init.body), { pollSecret: start.pollSecret });
      assert.equal(init.headers.Cookie, undefined);
    }
    assert.equal(f.calls[3].init.headers.Cookie, "inkadmin_session=mock.fixture");
    assert.equal((await b.devicePoll(code)).status, "expired");
    assert.equal(f.calls.filter(c => c.path.includes("device/poll")).length, 2);
    assert.ok(![...f.db.values()].some(v => v.includes(start.pollSecret)));
  });

  test(name + " never commits a refused, missing or cancelled approval", async t => {
    const f = fixture(t, web), b = f.bridge;
    for (const [value, cookies, expected] of [
      [{ ok: false, status: "denied" }, [], "denied"],
      [{ ok: false, status: "expired" }, [], "expired"],
      [approved, [], "unavailable"],
      [{ ok: false, status: "approved" }, [cookie], "unavailable"],
      [{ ok: true, status: "pending" }, [cookie], "unavailable"],
    ]) {
      await b.deviceStart();
      f.poll = () => [value, cookies];
      assert.equal((await b.devicePoll(code)).status, expected);
      assert.equal(b.session, null);
    }
    const response = Promise.withResolvers();
    f.poll = () => response.promise;
    await b.deviceStart();
    const first = b.devicePoll(code);
    assert.equal((await b.devicePoll(code)).status, "pending");
    b.deviceCancel(code);
    response.resolve([approved, [cookie]]);
    assert.equal((await first).status, "expired");
    assert.equal(b.session, null);
    assert.equal(f.calls.filter(c => c.path === "/app/pos").length, 0);
    assert.equal(f.calls.filter(c => c.path.endsWith("/poll")).length, 6);
    if (!web) assert.equal(existsSync(b.sessionFile), false);
  });
}

test("obsolete or malformed start responses never begin polling", async t => {
  const f = fixture(t), b = f.bridge;
  for (const patch of [{ pollSecret: "" }, { verificationUrl: "https://example.test/" }, { interval: 0 }, { userCode: "" }]) {
    f.start = { ...start, ...patch };
    assert.equal((await b.deviceStart()).ok, false);
    assert.equal((await b.devicePoll(code)).status, "expired");
  }
  f.startStatus = 429;
  assert.equal((await b.deviceStart()).error, "rate_limited");
  assert.ok(f.calls.every(c => c.path.endsWith("/start")));
});

test("replaced starts, late approvals and an expired local clock cannot install a session", async t => {
  const f = fixture(t), b = f.bridge;
  const late = Promise.withResolvers();
  f.start = late.promise;
  const old = b.deviceStart();
  f.start = start;
  await b.deviceStart();
  late.resolve(start);
  assert.equal((await old).error, "cancelled");
  assert.equal((await b.devicePoll("OTHER")).status, "expired");
  const entered = Promise.withResolvers(), delayed = Promise.withResolvers();
  f.bootstrap = () => { entered.resolve(); return delayed.promise; };
  f.poll = () => [approved, [cookie]];
  const pending = b.devicePoll(code);
  await entered.promise;
  b.clearSavedSession();
  delayed.resolve(boot);
  assert.equal((await pending).status, "expired");
  assert.equal(b.session, null);
  const now = Date.now();
  t.mock.method(Date, "now", () => now);
  await b.deviceStart();
  Date.now.mock.mockImplementation(() => now + 601000);
  assert.equal((await b.devicePoll(code)).status, "expired");
  assert.equal(f.calls.filter(c => c.path.endsWith("/poll")).length, 1);
});

test("a failed response cannot be replayed and a new code starts cleanly", async t => {
  const f = fixture(t), b = f.bridge;
  await b.deviceStart();
  f.poll = () => { throw Error("disconnected"); };
  assert.equal((await b.devicePoll(code)).status, "unavailable");
  assert.equal((await b.devicePoll(code)).status, "expired");
  await b.deviceStart();
  f.poll = () => [approved, [cookie], 302];
  assert.equal((await b.devicePoll(code)).status, "unavailable");
  assert.equal(b.session, null);
});

test("switching to password preserves plus addresses and clears the pending phone request", async t => {
  const f = fixture(t), b = f.bridge;
  await b.deviceStart();
  const email = "till+branch@example.test", password = " +é%&= # ";
  const result = await b.signInPassword(" " + email + " ", password);
  assert.equal(result.ok, false);
  assert.equal(result.error, "Email ou mot de passe incorrect.");
  const params = new URLSearchParams(f.calls[1].init.body);
  assert.equal(params.get("email"), email);
  assert.equal(params.get("password"), password);
  assert.equal((await b.devicePoll(code)).status, "expired");
  assert.equal(f.calls.length, 2);
  assert.equal(b.session, null);
});

test("the shop selector accepts only an exact public till URL and rejects invalid IPC scopes before authentication", async t => {
  const valid = "https://caisse.bzh/app/s/one_2/pos";
  assert.equal(shopScopeFromLink("  " + valid + "/ "), "one_2");
  assert.equal(shopScopeFromLink(""), "");
  for (const link of [null, 1, "http://caisse.bzh/app/s/one/pos", "https://other.invalid/app/s/one/pos",
      valid + "?account=one", valid + "#other", valid.replace("one_2", "a".repeat(65)), valid.replace("one_2", "bad/id")]) {
    assert.equal(shopScopeFromLink(link), null);
  }
  const f = fixture(t);
  for (const invalid of ["../wrong", null, 123, "multi\nline", valid]) {
    assert.equal((await f.bridge.signInPassword("me@example.test", "fixture", invalid)).ok, false);
    assert.equal((await f.bridge.otpVerify("id", "000000", invalid)).ok, false);
    assert.equal((await f.bridge.deviceStart(invalid)).ok, false);
  }
  assert.equal(f.calls.length, 0);
});

for (const method of ["password", "sms", "phone"]) {
  test("a personal " + method + " sign-in opens the selected shop with the existing roster role and keeps the address on refresh", async t => {
    const f = fixture(t), b = f.bridge;
    f.accept = true;
    f.bootstrap = () => ({ ...boot, staff: { name: "Essai", role: "Gérant" } });
    let result;
    if (method === "password") result = await b.signInPassword("staff@example.test", "test", "fixture");
    if (method === "sms") result = await b.otpVerify("challenge", "123456", "fixture");
    if (method === "phone") {
      const flow = await b.deviceStart("fixture");
      assert.equal(decode(flow.qr), start.verificationUrl);
      f.poll = () => [approved, [cookie]];
      result = await b.devicePoll(code);
    }
    assert.equal(result.ok, true);
    assert.equal(result.summary.staff.role, "Gérant");
    assert.equal(b.loadSavedSession().posPath, "/app/s/fixture/pos");
    assert.equal((await b.refreshSavedLive()).ok, true);
    const selected = f.calls.filter(c => c.path.startsWith("/app/"));
    assert.deepEqual(selected.map(c => c.path), ["/app/s/fixture/pos", "/app/s/fixture/pos"]);
    for (const c of selected) {
      assert.equal(c.init.headers["X-Pos-Scope"], "fixture");
      assert.equal(c.init.headers["X-Pos-Shop"], "shop_fixture");
    }
    for (const c of f.calls.filter(c => c.path.startsWith("/api/auth/"))) {
      assert.equal(c.init.headers["X-Pos-Scope"], undefined);
      assert.equal(c.init.headers["X-Pos-Shop"], undefined);
      assert.ok(!c.init.body.includes("fixture"));
    }
    assert.ok(!f.calls.some(c => c.path.includes("manage")));
  });
}

test("a denied, mismatched or demo shop cannot silently open the personal home till or save a session", async t => {
  const f = fixture(t), b = f.bridge;
  f.accept = true;
  f.poll = () => [approved, [cookie]];
  for (const [status, response, error] of [
    [403, boot, "forbidden"],
    [200, { ...boot, shop: { id: "shop_other", name: "Unrelated" } }, "shop_mismatch"],
    [200, { ...boot, state: { demo: "shared" } }, "forbidden"],
    [200, { noShop: true }, "no_shop"],
  ]) {
    f.shopStatus = status;
    f.bootstrap = () => response;
    await assert.rejects(b.signInPassword("staff@example.test", "test", "fixture"), new RegExp(error));
    assert.equal((await b.otpVerify("id", "123456", "fixture")).ok, false);
    await b.deviceStart("fixture");
    assert.equal((await b.devicePoll(code)).status, "shop_unavailable");
    assert.equal(b.session, null);
    assert.equal(b.loadSavedSession(), null);
  }
  assert.equal(f.calls.some(c => c.path === "/app/pos"), false);
});

test("clearing an earlier selection restores normal sign-in for the next operator", async t => {
  const f = fixture(t), b = f.bridge;
  await b.deviceStart("fixture");
  b.deviceCancel(code);
  f.accept = true;
  assert.equal((await b.signInPassword("next@example.test", "test")).ok, true);
  assert.deepEqual(f.calls.filter(c => c.path.startsWith("/app/")).map(c => c.path), ["/app/pos"]);
});
