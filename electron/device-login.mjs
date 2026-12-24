import qrcode from "qrcode-generator";

// The short code identifies the request on screen. Only this bridge knows the
// poll secret. The approving phone and the register never exchange passwords.
const USER_CODE = /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/;
const post = (body) => ({
  method: "POST",
  headers: { "Content-Type": "application/json", Accept: "application/json" },
  body: JSON.stringify(body),
});

function qrFor(code) {
  // Only encode our own approval address, never an arbitrary redirect.
  const qr = qrcode(0, "M");
  qr.addData("https://caisse.bzh/auth/acces?code=" + code);
  qr.make();
  const size = qr.getModuleCount();
  let bits = "";
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) bits += qr.isDark(y, x) ? "1" : "0";
  }
  return { size, bits };
}

export class DeviceLogin {
  #current = null;

  constructor(send) {
    this.send = send;
  }

  cancel(code) {
    const current = this.#current;
    if (!current || (code && code !== current.code)) return;
    clearTimeout(current.timer);
    this.#current = null;
  }

  async start(deviceName, terminalId, scope = "") {
    this.cancel();
    // Keep the selected till with this specific approval request. Never put
    // it in the QR, the challenge payload, or a later request.
    const flow = { scope };
    this.#current = flow;
    try {
      const res = await this.send(null, "/api/auth/device/start", post({ deviceName, terminalId }));
      if (this.#current !== flow) return { ok: false, error: "cancelled" };
      if (res.status === 429) return { ok: false, error: "rate_limited" };
      const j = JSON.parse(res.text);
      if (res.status !== 200 || j?.ok !== true ||
          typeof j.userCode !== "string" || !USER_CODE.test(j.userCode) ||
          typeof j.pollSecret !== "string" ||
          !/^[a-f0-9]{64}$/.test(j.pollSecret) ||
          j.verificationUrl !== "https://caisse.bzh/auth/acces?code=" + j.userCode ||
          !Number.isInteger(j.expiresIn) || j.expiresIn <= 0 ||
          !Number.isInteger(j.interval) || j.interval <= 0 || j.interval > 600) {
        return { ok: false, error: "unavailable" };
      }
      const qr = qrFor(j.userCode);
      const ttl = Math.min(600, j.expiresIn) * 1000;
      flow.code = j.userCode;
      flow.secret = j.pollSecret;
      flow.expires = Date.now() + ttl;
      flow.timer = setTimeout(() => {
        if (this.#current === flow) this.cancel();
      }, ttl);
      flow.timer.unref?.();
      return { ok: true, userCode: flow.code, qr, interval: Math.max(2, j.interval), expiresIn: ttl / 1000 };
    } catch {
      return { ok: false, error: "network" };
    } finally {
      if (this.#current === flow && !flow.secret) this.cancel();
    }
  }

  async poll(code, hydrate, commit) {
    const flow = this.#current;
    if (!flow?.secret || code !== flow.code) return { ok: false, status: "expired" };
    if (flow.busy) return { ok: false, status: "pending" };
    const active = () => this.#current === flow && Date.now() < flow.expires;
    if (!active()) {
      this.cancel(code);
      return { ok: false, status: "expired" };
    }
    flow.busy = true;
    const state = {
      cookie: "", grant: "", staffId: "", shop: "", posPath: "", context: "",
      allowed: new Set(), expiresAtMs: Date.now() + 28 * 86400_000, ready: false, offlineCached: false,
    };
    let pending = false;
    try {
      const res = await this.send(state, "/api/auth/device/poll", post({ pollSecret: flow.secret }));
      if (!active()) return { ok: false, status: "expired" };
      if (res.status !== 200) return { ok: false, status: "unavailable" };
      const j = JSON.parse(res.text);
      if (j?.status === "denied" || j?.status === "expired") return { ok: false, status: j.status };
      if (j?.ok === true && j.status === "pending" && !state.cookie) {
        pending = true;
        return { ok: false, status: "pending" };
      }
      // Approval consumes the one-time request and sets the session cookie
      // on this response. The separate QR handoff/claim flow is unrelated.
      if (j?.ok !== true || j.status !== "approved" || !state.cookie) return { ok: false, status: "unavailable" };
      const hydrated = await hydrate(state, flow.scope);
      if (!active()) return { ok: false, status: "expired" };
      return await commit(state, hydrated);
    } catch (error) {
      if (flow.scope && ["forbidden", "shop_mismatch", "no_shop"].includes(error?.message)) {
        return { ok: false, status: "shop_unavailable" };
      }
      // A lost response could already have consumed the code. Require an
      // explicit new request instead of retrying an ambiguous approval.
      return { ok: false, status: "unavailable" };
    } finally {
      flow.busy = false;
      if (!pending && this.#current === flow) this.cancel();
    }
  }
}
