// The durable queue contains only receipt bytes from the sealed print path.
// Never put payment commands or drawer pulses here. A missing acknowledgement
// after dispatch is a manual review, even on restart.
export class PrintQueue {
  constructor({ store, scope, send, changed = () => {} }) {
    this.store = store;
    this.send = send;
    this.changed = changed;
    this.data = store.load() || { scope, jobs: [], done: [] };
    for (const job of this.data.jobs) if (job.state === "sending") job.state = "review";
  }
  status() {
    const { jobs } = this.data;
    return { queued: jobs.length, review: jobs.filter(j => j.state === "review").length,
      first: jobs[0]?.id, state: jobs[0]?.state };
  }
  save(next) {
    this.store.save(next);
    this.data = next;
    this.changed(this.status());
  }
  enqueue({ id, target, bytes }) {
    if (!id || !target || !bytes) throw Error("invalid receipt");
    if (this.data.jobs.some(j => j.id === id) || this.data.done.includes(id)) return false;
    if (this.data.jobs.length >= 100) throw Error("queue full");
    this.save({ ...this.data, jobs: [...this.data.jobs, { id, target, bytes, state: "waiting" }] });
    return true;
  }
  finish(id) {
    if (this.data.jobs[0]?.id !== id) return false;
    this.save({ ...this.data, jobs: this.data.jobs.slice(1), done: [...this.data.done.slice(-255), id] });
    return true;
  }
  reviewed(id) {
    if (this.running || this.data.jobs[0]?.state !== "review") return false;
    return this.finish(id);
  }
  async drain() {
    if (this.running) return;
    this.running = true;
    try {
      while (this.data.jobs.length) {
        const next = structuredClone(this.data);
        const job = next.jobs[0];
        if (job.state !== "waiting") return;
        job.state = "sending";
        this.save(next);
        let result;
        try { result = await this.send(job); } catch { /* ambiguous */ }
        if (result?.ok) { this.finish(job.id); continue; }
        const state = result?.sent === false &&
          ["connect", "busy", "unknown_printer", "no_printers", "offline"].includes(result.error) ? "waiting" : "review";
        const update = structuredClone(this.data);
        update.jobs[0].state = state;
        this.save(update);
        return;
      }
    } catch (error) {
      // A failure saving the result after dispatch is also ambiguous. The
      // previous durable "sending" record gets the same treatment on restart.
      if (this.data.jobs[0]?.state === "sending") this.data.jobs[0].state = "review";
      throw error;
    } finally { this.running = false; }
  }
}
