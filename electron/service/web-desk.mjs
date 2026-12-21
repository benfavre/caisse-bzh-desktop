import { randomUUID } from "node:crypto";

// Map shop-only keys to opaque, session-local identifiers. No addresses,
// phone numbers, billing details or credentials belong on a kitchen screen.
export class WebDesk {
  constructor(move, changed) {
    this.move = move;
    this.changed = changed;
    this.orders = [];
    this.keys = new Map();
    this.pending = new Set();
    this.waiting = 0;
  }
  accept(feed) {
    if (!feed?.ok) return;
    const keys = new Map();
    const orders = [];
    for (const row of feed.paired ? (feed.orders || []).slice(0, 100) : []) {
      const o = row.order;
      if (!o?.key || !["received", "preparing", "ready"].includes(row.state) ||
        ["cancelled", "refunded", "failed", "completed"].includes(o.status)) continue;
      const id = this.keys.get(o.key) || randomUUID();
      keys.set(o.key, id);
      const next = { received: "preparing", preparing: "ready", ready: "collected" }[row.state];
      orders.push({ id, number: String(o.number || "").slice(0, 30), pickup: !!row.pickup,
        revision: row.rev, stage: row.state, next: feed.canMove && row.next?.includes(next) ? next : null,
        items: (o.items || []).slice(0, 100).map(i => ({ name: String(i.name).slice(0, 100), qty: Number(i.quantity) })) });
    }
    const waiting = Number(feed.waiting || 0);
    this.keys = keys;
    if (JSON.stringify(this.orders) === JSON.stringify(orders) && this.waiting === waiting) return;
    this.orders = orders;
    this.waiting = waiting;
    this.changed();
  }
  async advance({ id, revision }) {
    const row = this.orders.find(o => o.id === id);
    if (!row?.next || revision !== row.revision || this.pending.has(id)) throw Error("stale");
    const key = [...this.keys].find(([, v]) => v === id)?.[0];
    if (!key || !this.move) throw Error("locked");
    this.pending.add(id);
    try {
      const feed = await this.move({ key, to: row.next, rev: row.revision });
      if (!feed?.ok) throw Error("web");
      this.accept(feed);
    } finally { this.pending.delete(id); }
  }
}
