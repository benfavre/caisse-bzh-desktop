// The same published pricing, VAT and journal kernel used by caisse.bzh.
// All mutations run inside RegisterOutbox's register lock, including web tabs.
import "./vendor/offline-kernel.js";
const K = globalThis.CaisseKernel;
const hex = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), n => n.toString(16).padStart(2, "0")).join("");
const hash = h => typeof h === "string" && /^[0-9a-f]{64}$/.test(h);
const same = (a,b) => a?.seq === b?.seq && a?.hash === b?.hash;
const staff = s => String(s.staffId || s.summary?.staff?.id || "");
const money = v => Number.isFinite(v) && v >= 0 && Number.isSafeInteger(K.toCents(v)) && K.fromCents(K.toCents(v)) === v;
const euro = n => n.toFixed(2).replace(".", ",") + " €";
const methods = { cash: "Espèces", card: "Carte", cheque: "Chèque", mobile: "Mobile" };
const messages = {
  unprepared: "Connectez cette caisse pour activer les ventes hors ligne.",
  offline_disabled: "Les ventes hors ligne sont désactivées pour cette boutique.",
  real_scope_closed: "La vente réelle hors ligne nécessite l’attestation de cet établissement.",
  storage: "Stockage sécurisé indisponible. Vérifiez le journal avant de continuer.",
  expired: "Autorisation hors ligne expirée. Reconnectez la caisse.",
  clock: "Vérifiez la date et l’heure de la caisse.",
  operator: "Reconnectez l’opérateur de cette caisse.",
  limit: "Plafond hors ligne atteint. Synchronisez la caisse.",
  method: "Ce règlement nécessite une connexion.",
  stock: "Cet article nécessite une connexion.",
  amount: "Prix ou montant incohérent. Vérifiez le ticket avant d’encaisser.",
  rules: "Règles de vente hors ligne indisponibles.",
  chain_fork: "Journaux différents. Conservez les données et contactez le support.",
  register_suspended: "Caisse suspendue. Contactez le responsable.",
  register_revoked: "Autorisation de cette caisse révoquée.",
  network: "Vérifiez la connexion puis synchronisez cette caisse.",
};
const explain = code => messages[code] || "Vente hors ligne indisponible (" + code + ").";
const refuse = code => ({ status: 409, j: { ok: false, error: code, offlineReason: explain(code) } });

function receipt(e) {
  const { sale, receiptIdentity: shop, provNo } = e.payload;
  const blocks = [];
  const center = text => blocks.push({ text, align: "center" });
  if (e.training) center("FORMATION · SANS VALEUR FISCALE");
  for (const text of [shop.name, shop.address, shop.siret && "SIRET " + shop.siret, shop.vatNumber])
    if (text) center(text);
  blocks.push({ text: "TICKET PROVISOIRE " + provNo, style: "title", align: "center" });
  center(new Date(e.at).toLocaleString("fr-FR") + " · " + e.by);
  blocks.push({ style: "rule" });
  for (const i of sale.items) blocks.push({ text: i.qty + " × " + i.name, right: euro(i.ttc) });
  if (sale.discount) blocks.push({ text: "Remise", right: "−" + euro(sale.discount) });
  blocks.push({ text: "TOTAL TTC", style: "title", right: euro(sale.total) });
  for (const v of sale.vat) blocks.push({ text: "TVA " + K.r2(v.rate * 100) + " % · HT " + euro(v.ht), right: euro(v.tva) });
  if (sale.tip) blocks.push({ text: "Pourboire", right: euro(sale.tip) });
  for (const p of sale.payments) {
    blocks.push({ text: methods[p.method] || p.method, right: euro(p.amount) });
    if (p.change) blocks.push({ text: "Monnaie rendue", right: euro(p.change) });
  }
  center("Vente enregistrée hors ligne");
  center("Numéro définitif attribué à l’envoi au journal");
  center("Empreinte locale " + e.hash.slice(0, 16));
  return { version: 1, kind: "sale", provisional: true, id: e.shopId + ":" + e.hash,
    shopId: e.shopId, training: e.training, source: { seq: e.localSeq, hash: e.hash }, blocks };
}

function totals(rows) {
  let cash = 0, total = 0;
  for (const e of rows) {
    const m = K.saleMoney(e.payload.sale);
    cash += m.cashCents;
    total += m.totalCents;
  }
  return { cash, total };
}

function validate(m, shop) {
  if (m.v !== 1 || m.shopId !== shop || !hash(m.regSecret) ||
      !Array.isArray(m.entries) || !Array.isArray(m.recent)) throw Error("offline_store");
  if (!m.lease && !m.entries.length) return;
  if (m.lease?.shopId !== shop || !hash(m.chainKey) || !hash(m.ack?.hash) ||
      !Number.isSafeInteger(m.provNext) || m.provNext < 1 ||
      m.entries.some(e => e.shopId !== shop || e.registerId !== m.lease.registerId || e.type !== "SALE"))
    throw Error("offline_identity");
  const check = K.verifyLocalChain(m.entries, m.ack, m.chainKey);
  if (!check.ok || !same(check.head, m.head)) throw Error("offline_chain");
}

function reason(m, s) {
  if (m?.blocked) return m.blocked;
  const l = m?.lease;
  if (!l || !m.establishment || !m.rules) return "unprepared";
  if (l.shopId !== s.shop || (l.staff?.id || "") !== staff(s) || l.training !== s.training ||
      (s.summary?.staff?.id && s.summary.staff.id !== staff(s))) return "operator";
  const now = Date.now() + m.skewMs;
  if (now < m.floor - 120000) return "clock";
  if (!(Math.max(now, m.floor) < Date.parse(l.validUntil)) || s.expiresAtMs <= Date.now()) return "expired";
  const { maxSales, maxCashCents } = l.limits;
  if (m.entries.length >= maxSales || (maxCashCents != null && totals(m.entries).cash >= maxCashCents)) return "limit";
  return "";
}

function price(m, ticket, pay, at) {
  const { lease, establishment: est, rules } = m;
  const lim = lease.limits, payments = pay.payments;
  if (!ticket?.id || ticket.id !== pay.ticketId || !ticket.lines?.length || !money(ticket.total) ||
      !money(pay.tip ?? 0) || !Array.isArray(payments) || !payments.length) return { error: "amount" };
  if (pay.redeem || pay.redemptionEur || pay.nativeQuote || pay.checkoutId ||
      payments.some(p => !p || !lim.methods.includes(p.method) ||
        ["gift", "deferred", "alma", "local_currency"].includes(p.method))) return { error: "method" };
  if (K.sumCents(payments.map(p => p.amount)) !== K.toCents(ticket.total) + K.toCents(pay.tip || 0))
    return { error: "amount" };
  if (payments.some(p => !money(p.amount) || p.amount <= 0 ||
      (p.tendered != null && (!money(p.tendered) || p.tendered < p.amount)))) return { error: "amount" };
  if (ticket.lines.some(l => {
    const item = est.menu?.find(i => i.id === l.itemId);
    return m.tk?.items?.[l.itemId] || (rules.stock !== "allow" &&
      (item ? item.nativeStockTracked === true : String(l.itemId).startsWith("cm_")));
  })) return { error: "stock" };
  const by = lease.staff?.name || "Caisse";
  const local = K.prepareRegister(null, K.shopDay(new Date(at)));
  const saved = K.applyOp(local, { op: "saveTicket", by, ticket: structuredClone(ticket) }, est);
  if (!saved.ok) return saved;
  const done = K.applyOp(saved.state, { op: "settle", by, ticketId: ticket.id, payments,
    tip: pay.tip || 0, survey: pay.survey, seller: pay.seller }, est);
  if (!done.ok) return done;
  const sale = done.sale, amount = K.saleMoney(sale);
  if (sale.ticketId !== ticket.id || amount.totalCents !== K.toCents(ticket.total) ||
      sale.items.length !== ticket.lines.length || sale.payments.some((p,i) => p.method !== payments[i].method) ||
      (ticket.discountAmount != null && K.toCents(ticket.discountAmount) !== K.toCents(sale.discount)) ||
      (ticket.vat && K.canon(ticket.vat) !== K.canon(sale.vat)) ||
      K.sumCents(payments.map(p => p.amount)) !== amount.totalCents + amount.tipCents ||
      !K.checkSale(K.cleanSale(sale)).ok) return { error: "amount" };
  const sum = totals(m.entries);
  if ((lim.cashUnitMaxCents != null && amount.cashCents >= lim.cashUnitMaxCents) ||
      (lim.maxCashCents != null && sum.cash + amount.cashCents > lim.maxCashCents) ||
      (rules.saleMaxEur != null && amount.totalCents > K.toCents(rules.saleMaxEur)) ||
      (rules.tillMaxEur != null && sum.total + amount.totalCents > K.toCents(rules.tillMaxEur)))
    return { error: "limit" };
  sale.settledAt = new Date(at).toISOString();
  return { sale, by };
}

export class OfflineSales {
  constructor({ store, terminal, shell, request, journal, persisted, offline }) {
    Object.assign(this, { store, terminal, shell, request, journal, persisted, offline });
    this.record = null;
  }

  async open(s) {
    if (!s?.offlineScope) return;
    if (this.record?.shopId !== s.shop) {
      this.error = "";
      this.retryAt = 0;
      this.record = null;
    }
    const m = await this.store.read(s.shop);
    if (!m && this.record) throw Error("offline_journal_missing");
    if (!m) return;
    validate(m, s.shop);
    this.record = m;
  }

  async save(next) {
    validate(next, next.shopId);
    await this.store.write(next.shopId, next);
    this.record = next;
  }

  paid(shop, id) {
    const m = this.record;
    return m?.shopId === shop && (m.entries.some(e => e.payload.sale.ticketId === id) ||
      m.recent.some(r => r.ticket === id));
  }

  status(s) {
    const m = this.record?.shopId === s?.shop ? this.record : null;
    const code = !this.store.available() ? "storage" : reason(m, s);
    const pending = (m?.entries || []).map(e => ({ no: e.payload.provNo, at: e.at,
      cents: K.sumCents([e.payload.sale.total, e.payload.sale.tip]), status: "pending" }));
    const held = (m?.recent || []).filter(r => r.status === "held")
      .map(({ no, at, cents, status, reason }) => ({ no, at, cents, status, reason }));
    return { ready: !code, reason: code ? explain(code) : "", until: m?.lease?.validUntil,
      methods: m?.lease?.limits.methods || [], pending, held, error: this.error || "",
      recent: (m?.recent || []).filter(r => r.status !== "held").slice(-5).reverse() };
  }

  async api(s, endpoint, data) {
    try {
      const res = await this.request(s, "/api/offline/" + endpoint, data ? {
        method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(data),
      } : {});
      let j;
      try { j = JSON.parse(res.text); } catch {}
      if (res.status === 200 && j?.ok === true) return j;
      return { error: typeof j?.error === "string" ? j.error : "http_" + res.status };
    } catch { return { error: "network" }; }
  }

  async renew(s, force) {
    if (!s.offlineScope || !this.store.available() || this.offline()) return;
    const now = Date.now();
    let m = this.record;
    if (m?.entries.length || (!force && m?.last > now - 300000 && !reason(m,s))) return;
    if (!force && this.retryAt > now) return;
    this.retryAt = now + 60000;
    if (!m) {
      m = { v: 1, shopId: s.shop, regSecret: hex(), entries: [], recent: [] };
      await this.save(m); // persist identity before requesting the first lease
    }
    const rules = await this.api(s, "rules");
    if (rules.error === "network") return;
    if (rules.shopId !== s.shop || rules.rules?.v !== 1 ||
        [rules.rules.saleMaxEur, rules.rules.tillMaxEur].some(v => v != null && !money(v))) {
      await this.save({ ...m, blocked: "rules" });
      return;
    }
    const body = { terminal: this.terminal(), shell: this.shell, name: s.summary?.shop?.name || "",
      kernelRev: K.rev, persisted: await this.persisted(), rev: m.rev || "", regSecret: m.regSecret };
    if (m.lease) Object.assign(body, { registerId: m.lease.registerId, head: m.head });
    if (this.journal?.pub()) body.nativePub = this.journal.pub();
    const j = await this.api(s, "lease", body);
    if (j.error === "network") {
      await this.save({ ...m, rules: rules.rules });
      return;
    }
    const l = j.lease, server = Date.parse(j.serverTime);
    let blocked = j.error;
    if (!blocked && (!l?.id || l.shopId !== s.shop || !/^off_[a-z0-9]{10}$/.test(l.registerId) || !/^[A-Z0-9]{1,6}$/.test(l.code) ||
        !hash(l.mac) || !hash(j.chainKey) || !Number.isFinite(server) || !(Date.parse(l.validUntil) > server) ||
        !Number.isSafeInteger(l.limits?.maxSales) || !Array.isArray(l.limits.methods) ||
        [l.limits.cashUnitMaxCents, l.limits.maxCashCents].some(n => n != null && (!Number.isSafeInteger(n) || n < 0)) ||
        !Array.isArray((j.establishment || m.establishment)?.menu) || j.enabled === false ||
        !Number.isSafeInteger(j.provNext) || j.provNext < 1 || !j.rev ||
        (!j.establishment && !(m.establishment && j.rev === m.rev)))) blocked = "unprepared";
    if (!blocked && ((l.staff?.id || "") !== staff(s) || l.training !== s.training)) blocked = "operator";
    const sameRegister = l && l.registerId === m.lease?.registerId;
    if (!blocked && !same(j.ack, sameRegister ? m.head : K.chainStart(s.shop, l.registerId).head)) blocked = "chain_fork";
    if (blocked) {
      await this.save({ ...m, blocked });
      return;
    }
    await this.save({ ...m, lease: l, chainKey: j.chainKey, rev: j.rev, establishment: j.establishment || m.establishment,
      tk: j.tk || null, rules: rules.rules, ack: j.ack, head: j.ack, blocked: "",
      provNext: Math.max(sameRegister ? m.provNext : 1, j.provNext), last: now,
      floor: server, skewMs: server - Date.now(), native: !!j.native?.on });
    this.error = "";
  }

  async sell(s, draft, display, pay) {
    // A second tab may have edited the ticket between saveTicket and settle.
    // Compare the register fields, excluding receipt-only annotations.
    const normalized = v => ({ ...v, no: undefined, total: undefined, discountAmount: undefined,
      vat: undefined, lines: v.lines?.map(l => ({ ...l, name: undefined, sku: undefined, catId: undefined })) });
    if (K.canon(normalized(draft)) !== K.canon(normalized(display))) return refuse("amount");
    const ticket = { ...draft, total: display.total, discountAmount: display.discountAmount, vat: display.vat };
    if (!this.store.available()) return refuse("storage");
    const m = this.record, code = reason(m, s);
    if (code) return refuse(code);
    const l = m.lease, at = Math.max(Date.now() + m.skewMs, m.floor);
    const { error, sale, by } = price(m, ticket, pay, at);
    if (error || !sale) return refuse(error || "amount");
    const payload = { sale, receiptIdentity: K.receiptIdentity(m.establishment) };
    if (pay.clientId && m.rules.loyalty !== "none") payload.clientId = String(pay.clientId);
    const { state, entry } = K.appendLocal(m, {
      v: 1, shopId: s.shop, registerId: l.registerId, code: l.code, type: "SALE",
      at: sale.settledAt, skewMs: m.skewMs, by, staffId: staff(s), role: l.staff?.role || "",
      staffProof: "lease", training: l.training, lease: { id: l.id, validUntil: l.validUntil, mac: l.mac },
      catalogueRev: m.rev, kernelRev: K.rev, payload,
    }, m.chainKey);
    if (m.native) {
      entry.nsig = this.journal?.sign(entry);
      if (!entry.nsig) return refuse("storage");
    }
    const provNo = entry.payload.provNo;
    const reply = { status: 200, j: { ok: true, offline: true, nativePrint: receipt(entry),
      sale: { ...sale, provisional: { no: provNo }, offline: {
        provNo, localSeq: entry.localSeq, localHash: entry.hash, soldAt: entry.at,
      } } } };
    // This is the commit point. A crash before draft cleanup leaves a paid
    // ticket in the encrypted journal, which wins on recovery and replay.
    await this.save({ ...m, ...state, entries: [...m.entries, entry], floor: at,
      syncId: m.syncId || crypto.randomUUID() });
    return reply;
  }

  async drain(s) {
    let count = 0;
    while (this.record?.entries.length) {
      const m = this.record, entries = m.entries.slice(0, 20);
      const body = { shopId: s.shop, registerId: m.lease.registerId,
        regSecret: m.regSecret, head: m.head.seq, syncId: m.syncId, entries };
      let j = await this.api(s, "sync", body);
      // The sync endpoint also authenticates the original register without
      // a user cookie when the cashier session has expired or changed.
      if (["wrong_shop", "forbidden", "no_shop", "pos_context_required", "session_expired"].includes(j.error))
        j = await this.api(null, "sync", body);
      const n = j.ack?.seq - m.ack.seq;
      if (!Number.isSafeInteger(j.ack?.seq) || (j.shopId && j.shopId !== m.shopId) ||
          (j.registerId && j.registerId !== m.lease.registerId) || n < 1 || n > entries.length || entries[n-1].hash !== j.ack.hash ||
          !Array.isArray(j.results) || j.results.length !== n || j.results.some((r,i) =>
            r?.localSeq !== entries[i].localSeq || !["sealed","already","duplicate","held"].includes(r.status))) {
        this.error = j.error || "chain_fork";
        if (["chain_fork","register_suspended","register_revoked","unauthorized"].includes(this.error))
          await this.save({ ...m, blocked: this.error });
        break;
      }
      const recent = m.recent.filter(r => r.status === "held" || r.syncedAt > Date.now() - 7 * 86400000);
      for (let i=0; i<n; i++) {
        const e = entries[i], r = j.results[i];
        recent.push({ ticket: e.payload.sale.ticketId, no: e.payload.provNo, at: e.at,
          cents: K.sumCents([e.payload.sale.total, e.payload.sale.tip]), status: r.status, fiscalNo: r.fiscalNo, reason: r.reason,
          syncedAt: Date.now(), ...(r.status === "held" ? { entry: e } : {}) });
      }
      const left = m.entries.slice(n);
      await this.save({ ...m, entries: left, recent, ack: j.ack, syncId: left.length ? m.syncId : null,
        provNext: Math.max(m.provNext, Number.isSafeInteger(j.provNext) ? j.provNext : 1) });
      count += n;
      this.error = "";
      if (n < entries.length) break;
    }
    return count;
  }
}
