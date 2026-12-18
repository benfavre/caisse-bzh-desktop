// One register protocol for Electron and the PWA. Only draft mutations may be
// replayed. A settlement, refund or terminal exchange is never a draft.
const DRAFT = new Set(["saveTicket", "moveTicket", "voidTicket"]);
const FINANCIAL = new Set(["settle", "refund", "refundLines", "closeShift"]);
const ticket = (p) => String(p.ticket?.id || p.ticketId || p.saleId || p.fiscalNo || p.id || "");
const failed = (error, status = 409) => ({ status, j: { ok: false, error } });
const queued = () => ({ status: 202, j: { ok: true, offlineQueued: true } });
// Retain a short history of confirmed tickets for repeated clicks, stale tabs
// and instant boot. Unconfirmed intents have no expiry.
const recent = r => !r.confirmedAt || Date.now() - r.confirmedAt < 7 * 86400_000;
const staff = (s) => String(s.staffId || s.summary?.staff?.id || "");

function decode(res, shop) {
  let j;
  try { j = JSON.parse(res.text); } catch {}
  if ((j?.shop && j.shop.id !== shop) || (j?.shopId && j.shopId !== shop)) return failed("shop_mismatch");
  if (res.status >= 200 && res.status < 300 && j?.ok === true && !j.offlineQueued && !j.queuedOffline)
    return { status: res.status, j };
  return { status: res.status >= 400 ? res.status : 502,
    j: { ok: false, error: j?.ok === false && typeof j.error === "string" ? j.error : "invalid_response" } };
}

export class RegisterOutbox {
  #tail = Promise.resolve();
  #busy = false;
  #storageError = false;

  constructor({ load, save, session, send, changed, lock, warn, sales, disconnected }) {
    Object.assign(this, { load, save, session, send, changed, lock, warn, sales, disconnected });
  }

  #read(key) {
    const raw = this.load(key);
    const rows = raw == null ? [] : JSON.parse(raw);
    if (!Array.isArray(rows) || rows.some(r => !r || !r.shopId ||
      (key === "drafts" ? !DRAFT.has(r.payload?.op) : !r.key || !r.id))) {
      throw new Error("Unreadable register journal");
    }
    return rows;
  }

  #write(key, rows) {
    this.save(key, JSON.stringify(rows));
    this.#storageError = false;
  }

  // Read under the same lock as write. Browser tabs cannot replace each
  // other's pending work. A corrupt file must never be treated as empty.
  #run(work, fallback) {
    const run = async () => {
      this.#busy = true;
      try {
        const guarded = async () => {
          const s = this.session();
          if (s?.offlineScope) {
            await this.sales.open(s);
            // The encrypted sale is authoritative even when a crash or a
            // quota error interrupted cleanup of the older draft queue.
            const rows = this.#read("drafts");
            const kept = rows.filter(r => r.shopId !== s.shop || r.archivedAt ||
              !this.sales.paid(s.shop, ticket(r.payload)));
            if (rows.length !== kept.length) this.#write("drafts", kept);
          }
          return work();
        };
        return await (this.lock ? this.lock(guarded) : guarded());
      } catch {
        this.#storageError = true;
        this.warn?.("Stockage indisponible. Vérifiez les opérations en attente avant de continuer.");
        return fallback;
      } finally {
        this.#busy = false;
        try { this.changed?.(); } catch { /* Status UI cannot change the payment result. */ }
      }
    };
    const next = this.#tail.then(run, run);
    this.#tail = next;
    return next;
  }

  async prepare(boot, online) {
    const s = this.session();
    if (!this.sales || !s || boot?.shop?.id !== s.shop) return;
    s.training = !!(boot.state?.training ?? boot.training);
    s.offlineScope = true;
    await this.#run(async () => {
      if (!online || this.session() !== s) return;
      await this.sales.drain(s);
      if (this.session() === s) await this.sales.renew(s, !this.sales.status(s).ready);
    });
  }

  status(shop) {
    try {
      const rows = this.#read("drafts").filter(r => r.shopId === shop && !r.archivedAt);
      const payments = this.#read("payments").filter(r => r.shopId === shop && !r.confirmedAt);
      return {
        syncing: this.#busy, storageError: this.#storageError,
        offlineSales: this.sales?.status(this.session()),
        pendingQueue: rows.length,
        pending: rows.map(r => ({ op: r.payload.op, ticket: ticket(r.payload), at: r.at, error: r.error, rejectedId: ["400", "409", "422"].includes(r.error) ? r.id : null })),
        payments: payments.map(({ id, op, at, cents, reference }) => ({ id, op, at, cents, reference })),
      };
    } catch {
      return { storageError: true, pendingQueue: 0, pending: [], payments: [] };
    }
  }

  recover(boot) {
    const s = this.session();
    if (!boot?.state || !s?.shop || boot.shop?.id !== s.shop) return boot;
    const tickets = new Map(Object.entries(boot.state.tickets || {}));
    try {
      for (const payment of this.#read("payments")) {
        if (payment.shopId === s.shop && payment.confirmedAt && payment.op === "settle")
          tickets.delete(payment.reference);
      }
      for (const row of this.#read("drafts")) {
        if (row.archivedAt || row.shopId !== s.shop || (row.staff != null && staff(s) !== row.staff)) continue;
        const p = row.payload;
        if (p.op === "saveTicket" && p.ticket?.id) tickets.set(p.ticket.id, p.ticket);
        if (p.op === "voidTicket") tickets.delete(ticket(p));
      }
      for (const id of tickets.keys()) if (this.sales?.paid(s.shop, id)) tickets.delete(id);
    } catch { this.#storageError = true; }
    const tables = { ...boot.state.tables };
    for (const [id, table] of Object.entries(tables))
      if (table?.ticketId && this.sales?.paid(s.shop, table.ticketId)) delete tables[id];
    return { ...boot, state: { ...boot.state, tables, tickets: Object.fromEntries(tickets) } };
  }

  #current(s, shop) {
    return !!s?.ready && !!shop && this.session() === s && s.shop === shop;
  }

  async #post(s, shop, payload, id) {
    try {
      return decode(await this.send(s, payload, id), shop);
    } catch {
      return failed("network", 0);
    }
  }

  // Persist one acknowledgement at a time. Stop on the first failure so a
  // move/void cannot overtake the save it depends on.
  flush(manual = false) {
    const s = this.session(), shop = s?.shop;
    return this.#run(async () => {
      const rows = this.#read("drafts");
      let sent = 0;
      if (s?.offlineScope && this.#current(s, shop)) {
        sent = await this.sales.drain(s);
        if (this.sales.record?.entries.length) return sent;
        if (this.#current(s, shop)) await this.sales.renew(s, manual);
      }
      while (this.#current(s, shop)) {
        const i = rows.findIndex(r => r.shopId === shop && !r.archivedAt);
        if (i < 0) break;
        const row = rows[i];
        if (row.staff != null && staff(s) !== row.staff) {
          row.error = "operator";
          this.#write("drafts", rows);
          break;
        }
        if (row.error && !manual && row.error !== "operator") break;
        if (!row.id) {
          row.id = crypto.randomUUID(); // migrate legacy records before sending
          this.#write("drafts", rows);
        }
        const res = await this.#post(s, shop, row.payload, row.id);
        if (!res.j.ok) {
          row.error = res.status && res.status < 500 && ![408, 429].includes(res.status)
            ? String(res.status) : null;
          this.#write("drafts", rows);
          break;
        }
        rows.splice(i, 1);
        this.#write("drafts", rows);
        sent++;
      }
      return sent;
    }, 0);
  }

  submit(payload, offlineTicket) {
    const s = this.session(), shop = s?.shop;
    return this.#run(async () => {
      if (!this.#current(s, shop)) return failed("session_changed", 401);
      const id = crypto.randomUUID();
      if (this.sales?.paid(shop, ticket(payload)) && (DRAFT.has(payload.op) || payload.op === "settle"))
        return failed("already_paid");
      if (DRAFT.has(payload.op)) {
        const reference = ticket(payload);
        if (!reference) return failed("invalid_ticket", 400);
        const guard = this.#read("payments").find(r => r.shopId === shop && r.op === "settle" &&
          r.reference === reference && recent(r));
        if (guard) return failed(guard.confirmedAt ? "already_paid" : "payment_uncertain");
        const rows = this.#read("drafts");
        const older = rows.some(r => r.shopId === shop && !r.archivedAt);
        const row = { id, shopId: shop, staff: staff(s), payload, at: Date.now() };
        rows.push(row);
        this.#write("drafts", rows);
        if (older || this.sales?.offline() || this.disconnected?.()) return queued();
        const res = await this.#post(s, shop, payload, id);
        if (!res.status) return queued();
        if (res.j.ok) rows.pop();
        else if (res.status < 500 && ![408, 429].includes(res.status)) row.error = String(res.status);
        this.#write("drafts", rows);
        return res;
      }
      if (this.sales?.record?.entries.length && ["closeShift", "openShift", "setTraining"].includes(payload.op))
        return failed("sales_pending");
      if (!FINANCIAL.has(payload.op)) {
        const res = await this.#post(s, shop, payload, id);
        if (payload.op === "setTraining" && res.j.ok && this.sales?.record?.lease)
          await this.sales.save({ ...this.sales.record, blocked: "unprepared" });
        return res;
      }
      const drafts = this.#read("drafts");
      const active = drafts.filter(r => r.shopId === shop && !r.archivedAt);
      const reference = ticket(payload);
      if (payload.op === "settle" && !reference) return failed("invalid_ticket", 400);
      const key = JSON.stringify([shop, payload.op, reference]);
      const payments = this.#read("payments").filter(recent);
      const previous = payments.find(p => p.key === key);
      if (previous) return failed(previous.confirmedAt ? "already_paid" : "payment_uncertain");
      if (payload.op === "settle" && offlineTicket && this.sales && (this.sales.offline() || this.disconnected?.())) {
        const mine = active.filter(r => ticket(r.payload) === reference);
        const last = mine.at(-1)?.payload;
        if (last?.op !== "saveTicket" || mine.some(r => r.error || r.staff !== staff(s)) ||
            last.ticket?.id !== offlineTicket.id || reference !== offlineTicket.id) return failed("drafts_pending");
        if (payments.some(p => p.shopId === shop && p.op === "concert" && p.reference === reference && !p.replied))
          return failed("payment_uncertain");
        const res = await this.sales.sell(s, last.ticket, offlineTicket, payload);
        if (res.j.ok) {
          try {
            this.#write("drafts", drafts.filter(r => !mine.includes(r)));
            this.#write("payments", payments.filter(p =>
              p.shopId !== shop || p.op !== "concert" || p.reference !== reference));
          } catch { this.#storageError = true; }
        }
        return res;
      }
      if (active.length) return failed("drafts_pending");
      if (this.sales?.offline() || this.disconnected?.()) return failed("network", 0);
      payments.push({ id, key, shopId: shop, op: payload.op, reference, at: Date.now() });
      this.#write("payments", payments);
      const res = await this.#post(s, shop, payload, id);
      const refused = res.status >= 400 && res.status < 500 && [
        "forbidden", "bad_origin", "underpaid", "device_required", "subscription_required",
        "mfa_required", "session_expired",
      ].includes(res.j.error);
      const confirmed = res.j.ok && (payload.op !== "settle" ||
        (reference && res.j.sale?.ticketId === reference && res.j.sale.seq > 0 && res.j.sale.hash));
      if (confirmed || refused) {
        if (confirmed && payload.op === "settle") payments.at(-1).confirmedAt = Date.now();
        else payments.pop();
        if (res.j.ok && payload.op === "settle" && reference) {
          for (let i = payments.length - 1; i >= 0; i--) {
            const intent = payments[i];
            if (intent.shopId === shop && intent.op === "concert" && intent.reference === reference)
              payments.splice(i, 1);
          }
        }
        // A storage fault after server acceptance must not turn a paid ticket into a failure.
        try { this.#write("payments", payments); }
        catch { this.#storageError = true; }
      } else {
        this.warn?.("Résultat incertain. Vérifiez le journal avant de relancer le paiement.");
        return failed("payment_uncertain");
      }
      return res;
    }, failed("storage_unavailable", 507));
  }

  // Journal the intent before touching hardware. An app restart or a timeout
  // after transmission must not cause another card debit.
  concert({ idempotencyKey: key, cents, msg }, charge) {
    const s = this.session(), shop = s?.shop;
    const uncertain = { ok: false, sent: true, reply: "", error: "payment_uncertain" };
    return this.#run(async () => {
      if (!this.#current(s, shop) || !key?.startsWith(shop + ":") || !Number.isSafeInteger(cents) || cents <= 0 || !msg)
        return { ok: false, sent: false, error: "invalid" };
      const payments = this.#read("payments");
      const reference = key.split(":").slice(1, -2).join(":");
      const slot = key.split(":").at(-1);
      if (this.sales?.paid(shop, reference)) return uncertain;
      if (this.sales?.offline() || this.disconnected?.())
        return { ok: false, sent: false, error: "network" };
      if (!reference || !/^\d+$/.test(slot)) return { ok: false, sent: false, error: "invalid" };
      if (payments.some(p => p.shopId === shop && p.reference === reference && recent(p) &&
          (p.op === "settle" || (p.op === "concert" && p.key.split(":").at(-1) === slot)))) return uncertain;
      if (this.#read("drafts").some(r => r.shopId === shop && !r.archivedAt))
        return { ok: false, sent: false, error: "drafts_pending" };
      const intent = { key, shopId: shop, id: crypto.randomUUID(), op: "concert",
        reference, cents, at: Date.now() };
      payments.push(intent);
      this.#write("payments", payments);
      let res;
      try { res = await charge({ msg, cents, idempotencyKey: key }); }
      catch { return uncertain; }
      if (res?.sent === false) payments.pop();
      else if (res?.ok && res.reply) intent.replied = true;
      try { this.#write("payments", payments); } catch { this.#storageError = true; }
      return res || uncertain;
    }, { ok: false, sent: false, error: "storage_unavailable" });
  }

  // Operator reconciliation never sends a charge, a refund, or a sale.
  reviewed(id) {
    const s = this.session(), shop = s?.shop;
    return this.#run(() => {
      if (!this.#current(s, shop)) return false;
      if (id.startsWith("draft:")) {
        const rows = this.#read("drafts");
        const row = rows.find(r => r.shopId === shop && r.id === id.slice(6) && !r.archivedAt);
        if (!row || (row.staff != null && row.staff !== staff(s)) ||
          !["400", "409", "422"].includes(row.error)) return false;
        // Keep the entire rejected payload available on disk for recovery.
        row.archivedAt = Date.now();
        this.#write("drafts", rows);
        return true;
      }
      const rows = this.#read("payments");
      const index = rows.findIndex(p => p.id === id && p.shopId === shop && !p.confirmedAt);
      if (index < 0) return false;
      rows.splice(index, 1);
      this.#write("payments", rows);
      return true;
    }, false);
  }
}
