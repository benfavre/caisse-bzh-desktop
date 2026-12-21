// Retain only order keys in memory. An initial load, reconnect to the same
// queue or change of operator must never announce an entire order history.
export class WebOrderWatcher {
  constructor({ merchant, online, enabled, alert, update }) {
    this.merchant = merchant;
    this.online = online;
    this.enabled = enabled;
    this.alert = alert;
    this.update = update;
    this.reset();
  }

  reset() {
    this.session = null;
    this.seen = null;
    this.nextPoll = 0;
  }

  async poll(now = Date.now()) {
    const session = this.merchant.session;
    if (!session?.ready || !session.shop || (!session.webOrders && !this.enabled())) {
      this.reset();
      return;
    }
    if (this.session !== session) {
      this.reset();
      this.session = session;
    }
    if (this.pending || now < this.nextPoll || !this.online()) return;
    this.pending = true;
    this.nextPoll = now + 30_000;
    try {
      const feed = await this.merchant.readWebOrders();
      if (this.session !== session || this.merchant.session !== session ||
          (!session.webOrders && !this.enabled()) || !feed?.ok || feed.shop?.id !== session.shop) return;
      this.update?.(feed, session);
      if (feed.paired === false) {
        this.seen = null;
        this.nextPoll = now + 5 * 60_000;
        return;
      }
      if (!feed.paired || !Array.isArray(feed.orders)) return;
      const keys = new Map();
      for (const row of feed.orders) {
        const key = row?.order?.key;
        if (typeof key === "string" && key) keys.set(key, row);
      }
      const previous = this.seen;
      this.seen = new Set([...keys.keys(), ...(previous || [])].slice(0, 250));
      if (!previous) return;
      let count = 0;
      for (const [key, row] of keys) {
        if (previous.has(key) || !["received", "preparing"].includes(row.state)) continue;
        if (!["failed", "cancelled", "refunded", "completed"].includes(row.order.status)) count++;
      }
      if (count) this.alert(count, session);
    } catch {
      // A missed poll is not a payment outage. Keep the last good baseline.
    } finally {
      this.pending = false;
    }
  }
}
