// One register owns the service. Companions send commands, never complete
// tickets, prices, payment instructions, register credentials or device data.
import { randomUUID } from "node:crypto";

import { catalogue, quotation } from "./catalogue.mjs";
import { WebDesk } from "./web-desk.mjs";

const stages = ["open", "preparing", "ready", "served"];
function requireState(ok, reason = "invalid") {
  if (!ok) throw Error(reason);
}

export const sampleService = {
  shop: { id: "demo", name: "Service de démonstration" }, state: { training: true },
  establishment: {
    floor: { width: 660, height: 360, tables: Array.from({ length: 8 }, (_, i) => ({
      id: "t" + i, label: "Table " + (i + 1), seats: i % 2 ? 4 : 2,
      x: 25 + i % 4 * 160, y: 30 + Math.floor(i / 4) * 170, w: 128, h: 116,
    })) },
    menu: [
      { id: "galette", name: "Galette complète", price: 9.5 },
      { id: "crepe", name: "Crêpe au beurre", price: 3.2 },
      { id: "jus", name: "Jus de pomme", price: 3.5 },
      { id: "tartine", name: "Tartine", price: 5, variants: [
        { id: "petite", name: "Petite" }, { id: "grande", name: "Grande", price: 7 }],
        mods: [{ name: "Supplément", multi: true, options: [
          { id: "salade", name: "Salade", price: 1.5 }, { id: "oeuf", name: "Œuf", price: 1 }] }] },
      { id: "cafe", name: "Café", price: 1.8 },
    ],
  },
};

export class ServiceBoard {
  constructor({ boot, saved, persist, submit, moveWeb, changed = () => {} }) {
    const { shop, establishment, state } = boot;
    this.scope = [shop.id, !!state.training, state.serviceDate || ""].join("/");
    this.shop = shop.name;
    this.training = !!state.training;
    const floor = establishment.floor;
    this.tables = (floor?.tables || []).map(({ id, label, seats, x, y, w, h, sectionId }) =>
      ({ id, label, seats, x, y, w, h, sectionId })).sort((a, b) => a.y - b.y || a.x - b.x);
    this.floor = floor?.width > 0 && floor?.height > 0 && this.tables.length && this.tables.every(t =>
      [t.x, t.y, t.w, t.h].every(Number.isFinite) && t.w > 0 && t.h > 0)
      ? { width: floor.width, height: floor.height, sections: (floor.sections || []).map(({ id, name }) => ({ id, name })) }
      : null;
    this.menu = catalogue(establishment);
    this.web = new WebDesk(moveWeb, changed);
    this.persist = persist;
    this.submit = submit;
    this.changed = changed;
    this.data = saved || { scope: this.scope, number: 0, tickets: [], recent: [] };
    requireState(this.data.scope === this.scope, "scope");
    this.occupied = Object.keys(state.tables || {});
    this.online = false;
  }

  snapshot() {
    return { shop: this.shop, number: this.data.number, training: this.training, linked: !!this.submit, online: this.online,
      tickets: this.data.tickets.map(({ openedBy, ...row }) => row), occupied: this.occupied, web: this.web.orders, webWaiting: this.web.waiting };
  }

  commit(next) {
    next.updatedAt = Date.now();
    this.persist(next); // acknowledge and broadcast only after the durable write
    this.data = next;
    this.changed();
  }

  apply(command, actor = false) {
    const { op, id, revision, request } = command;
    requireState(typeof request === "string" && /^[a-f0-9-]{36}$/.test(request));
    const role = actor === true ? "manager" : actor || "waiter";
    const manager = role === "manager";
    const cashier = manager || role === "cashier";
    requireState(["manager", "cashier", "kitchen", "waiter"].includes(role), "locked");
    if (role === "kitchen") requireState(op === "advance", "locked");
    if (op === "web") {
      requireState(cashier, "locked");
      return this.web.advance(command);
    }
    if (op === "open") {
      const existing = this.data.tickets.find(t => t.openedBy === request);
      if (existing) return existing.id;
    }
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
      requireState(command.baseNumber === undefined || command.baseNumber === next.number, "stale");
      requireState(!id && next.tickets.length < 150);
      opened = "tk_" + randomUUID().replaceAll("-", "");
      next.tickets.push({ id: opened, openedBy: request, number: ++next.number,
        openedAt: Date.now(), table: table(command.table), takeaway: !command.table && command.takeaway === true, revision: 1, stage: "open", items: [], transfer: null });
    } else {
      const row = next.tickets.find(t => t.id === id);
      requireState(row && row.revision === revision, "stale");
      row.revision++;
      if (op === "item") {
        requireState(!row.transfer && row.stage === "open", "locked");
        requireState([1, -1].includes(command.delta));
        const chosen = command.lineId && row.items.find(i => i.lineId === command.lineId);
        requireState(!command.lineId || chosen, "stale");
        const product = chosen || quotation(this.menu, command);
        const line = chosen || row.items.find(i => i.id === product.id && i.variantId === product.variantId &&
          JSON.stringify(i.mods || []) === JSON.stringify(product.mods) && (i.note || "") === product.note &&
          i.cents === product.cents);
        const qty = (line?.qty || 0) + command.delta;
        requireState(qty >= 0 && qty <= 99);
        if (!qty) row.items = row.items.filter(i => i !== line);
        else if (line) line.qty = qty;
        else {
          requireState(row.items.length < 100);
          row.items.push({ ...product, qty, lineId: "ln_" + randomUUID().replaceAll("-", "") });
        }
      } else if (op === "note") {
        requireState(!row.transfer && row.stage === "open", "locked");
        const line = row.items.find(i => i.lineId === command.lineId);
        requireState(line, "stale");
        line.note = String(command.note || "").replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, 140);
      } else if (op === "split") {
        requireState(cashier && !row.transfer && next.tickets.length < 150, "locked");
        const line = row.items.find(i => i.lineId === command.lineId);
        const qty = command.qty;
        requireState(line && Number.isInteger(qty) && qty > 0 && qty <= line.qty);
        requireState(qty < line.qty || row.items.length > 1, "empty");
        opened = "tk_" + randomUUID().replaceAll("-", "");
        const part = { ...line, qty, lineId: "ln_" + randomUUID().replaceAll("-", "") };
        line.qty -= qty;
        if (!line.qty) row.items = row.items.filter(i => i !== line);
        next.tickets.push({ id: opened, number: ++next.number, table: "", revision: 1, takeaway: row.takeaway,
          openedAt: row.openedAt, preparingAt: row.preparingAt, stage: row.stage, items: [part], transfer: null, splitFrom: row.number });
      } else if (op === "merge") {
        const other = next.tickets.find(t => t.id === command.other);
        requireState(other && other !== row && other.revision === command.otherRevision, "stale");
        requireState(cashier && !row.transfer && !other.transfer && row.stage === other.stage &&
          row.items.length + other.items.length <= 100, "locked");
        row.items.push(...other.items);
        next.tickets = next.tickets.filter(t => t !== other);
      } else if (op === "move") {
        requireState(!row.transfer, "locked");
        row.table = table(command.table);
        if (row.table) row.takeaway = false;
      } else if (op === "advance") {
        const stage = stages[stages.indexOf(row.stage) + 1];
        requireState(row.items.length && stage);
        row.stage = stage;
        if (stage === "preparing") row.preparingAt = Date.now();
      } else if (op === "close") {
        requireState(manager && !["sending", "queued", "review"].includes(row.transfer), "locked");
        next.tickets = next.tickets.filter(t => t !== row);
      } else if (op === "transfer") {
        requireState(cashier && this.submit && row.items.length && !row.transfer, "locked");
        requireState(!row.table || !this.occupied.includes(row.table), "occupied");
        requireState(row.items.every(item => quotation(this.menu, { ...item, product: item.id }).cents === item.cents), "catalogue");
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
    const label = this.tables.find(t => t.id === row.table)?.label || (row.takeaway ? "À emporter " : "Comptoir ") + row.number;
    const ticket = { id, label, tableId: row.table || null, type: row.table ? "table" : "counter", covers: 1,
      lines: row.items.map(({ id: itemId, lineId, qty, variantId, mods, note }) => ({ itemId, lineId, qty, variantId, mods: mods || [], note: note || "", sent: false })) };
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
