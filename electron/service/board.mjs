// One register owns the service. Companions send commands, never complete
// tickets, prices, payment instructions, register credentials or device data.
import { randomUUID } from "node:crypto";

const stages = ["open", "preparing", "ready", "served"];
function requireState(ok, reason = "invalid") {
  if (!ok) throw Error(reason);
}

export const sampleService = {
  shop: { id: "demo", name: "Service de démonstration" }, state: { training: true },
  establishment: {
    floor: { tables: Array.from({ length: 8 }, (_, i) => ({ id: "t" + i, label: "Table " + (i + 1) })) },
    menu: [
      { id: "galette", name: "Galette complète", price: 9.5 },
      { id: "crepe", name: "Crêpe au beurre", price: 3.2 },
      { id: "jus", name: "Jus de pomme", price: 3.5 },
      { id: "cafe", name: "Café", price: 1.8 },
    ],
  },
};

export class ServiceBoard {
  constructor({ boot, saved, persist, submit, changed = () => {} }) {
    const { shop, establishment, state } = boot;
    this.scope = [shop.id, !!state.training, state.serviceDate || ""].join("/");
    this.shop = shop.name;
    this.training = !!state.training;
    this.tables = (establishment.floor?.tables || []).map(({ id, label }) => ({ id, label }));
    this.menu = establishment.menu.filter(item => item && !item.variants?.length && !item.mods?.length &&
      !item.disabled && !item.hidden && Number.isFinite(item.price) && item.price >= 0)
      .map(({ id, name, price }) => ({ id, name, cents: Math.round(price * 100) }));
    this.persist = persist;
    this.submit = submit;
    this.changed = changed;
    this.data = saved || { scope: this.scope, number: 0, tickets: [], recent: [] };
    requireState(this.data.scope === this.scope, "scope");
    this.occupied = Object.keys(state.tables || {});
    this.online = false;
  }

  snapshot() {
    return { shop: this.shop, training: this.training, linked: !!this.submit, online: this.online,
      tickets: this.data.tickets, occupied: this.occupied };
  }

  commit(next) {
    this.persist(next); // acknowledge and broadcast only after the durable write
    this.data = next;
    this.changed();
  }

  apply(command, owner = false) {
    const { op, id, revision, request } = command;
    requireState(typeof request === "string" && /^[a-f0-9-]{36}$/.test(request));
    const duplicate = this.data.recent.find(item => item.request === request);
    if (duplicate) return duplicate.opened;
    let opened;
    const next = structuredClone(this.data);
    const table = value => {
      if (value === "") return value;
      requireState(this.tables.some(t => t.id === value));
      requireState(!this.occupied.includes(value) && !next.tickets.some(t => t.table === value && t.id !== id), "occupied");
      return value;
    };
    if (op === "open") {
      requireState(!id && next.tickets.length < 150);
      opened = "tk_" + randomUUID().replaceAll("-", "");
      next.tickets.push({ id: opened, number: ++next.number,
        table: table(command.table), revision: 1, stage: "open", items: [], transfer: null });
    } else {
      const row = next.tickets.find(t => t.id === id);
      requireState(row && row.revision === revision, "stale");
      row.revision++;
      if (op === "item") {
        requireState(!row.transfer && row.stage === "open", "locked");
        const product = this.menu.find(p => p.id === command.product);
        requireState(product && [1, -1].includes(command.delta));
        const line = row.items.find(i => i.id === product.id);
        const qty = (line?.qty || 0) + command.delta;
        requireState(qty >= 0 && qty <= 99);
        if (!qty) row.items = row.items.filter(i => i !== line);
        else if (line) line.qty = qty;
        else {
          requireState(row.items.length < 100);
          row.items.push({ ...product, qty, lineId: "ln_" + randomUUID().replaceAll("-", "") });
        }
      } else if (op === "move") {
        requireState(!row.transfer, "locked");
        row.table = table(command.table);
      } else if (op === "advance") {
        const stage = stages[stages.indexOf(row.stage) + 1];
        requireState(row.items.length && stage);
        row.stage = stage;
      } else if (op === "close") {
        requireState(owner && !["sending", "queued", "review"].includes(row.transfer), "locked");
        next.tickets = next.tickets.filter(t => t !== row);
      } else if (op === "transfer") {
        requireState(owner && this.submit && row.items.length && !row.transfer, "locked");
        requireState(!row.table || !this.occupied.includes(row.table), "occupied");
        requireState(row.items.every(item => this.menu.some(p => p.id === item.id && p.cents === item.cents)), "catalogue");
        row.transfer = "sending";
      } else throw Error("invalid");
    }
    next.recent = [...next.recent.slice(-511), { request, opened }];
    this.commit(next);
    if (op === "transfer") return this.send(id);
    return opened;
  }

  async send(id) {
    const row = this.data.tickets.find(t => t.id === id);
    const label = this.tables.find(t => t.id === row.table)?.label || "Comptoir " + row.number;
    const ticket = { id, label, tableId: row.table || null, type: row.table ? "table" : "counter", covers: 1,
      lines: row.items.map(({ id: itemId, lineId, qty }) => ({ itemId, lineId, qty, mods: [], sent: false })) };
    let transfer = "review";
    try {
      const reply = await this.submit(ticket);
      if (reply?.ok) transfer = reply.offlineQueued ? "queued" : "sent";
    } catch { /* An uncertain outcome must never cause a second handoff. */ }
    const next = structuredClone(this.data);
    const current = next.tickets.find(t => t.id === id);
    if (current?.transfer !== "sending") return;
    current.transfer = transfer;
    current.revision++;
    this.commit(next);
  }

  // A fresh register snapshot confirms queued handoffs after an outage.
  reconcile(state, pending = []) {
    const wasOnline = this.online;
    this.online = !!state;
    if (!state) {
      if (wasOnline) this.changed();
      return;
    }
    const occupied = Object.keys(state.tables || {});
    const changed = !wasOnline || JSON.stringify(this.occupied) !== JSON.stringify(occupied);
    this.occupied = occupied;
    const next = structuredClone(this.data);
    let revised = false;
    for (const t of next.tickets) {
      if (!["queued", "sending", "review"].includes(t.transfer)) continue;
      const waiting = pending.find(p => p.ticket === t.id);
      const status = state.tickets?.[t.id] ? "sent" : waiting?.error ? "review" : waiting ? "queued" : t.transfer;
      if (t.transfer !== status) {
        t.transfer = status;
        t.revision++;
        revised = true;
      }
    }
    if (revised) this.commit(next);
    else if (changed) this.changed();
  }
}
