import { catalogue, quotation } from "./catalogue.mjs";
import { sampleService } from "./board.mjs";
import { startService } from "./hub.mjs";

// A companion can only edit a service ticket. The cashier can explicitly hand
// it off once, through the ordinary shop-scoped draft queue. There is no
// payment, refund, print or hardware operation on the companion protocol.
export async function registerService({ merchant, config, online, refresh, ended, printerStatus }) {
  const session = merchant.session;
  const live = merchant.active();
  const cached = live ? merchant.loadCachedBoot() : null;
  if (live && (!cached?.boot || cached.shopId !== session.shop || cached.boot.shop.id !== session.shop))
    throw Error("Actualisez la caisse avant de démarrer le service.");
  const boot = live ? cached.boot : sampleService;
  const training = !!boot.state.training;
  const scope = [boot.shop.id, training, boot.state.serviceDate || ""].join("/");
  const store = merchant.serviceStore(scope, live);
  let stopped = false, reading = false, generation = 0, lastRegister = boot.state;
  const valid = () => !stopped && merchant.session === session && live === merchant.active() &&
    (!live || (!!session.training === training && session.shop === boot.shop.id &&
      (!session.expiresAtMs || session.expiresAtMs > Date.now())));
  if (!valid()) throw Error("Session expirée");
  function close() {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    hub.stop();
    ended();
  }
  async function publish(state) {
    if (!valid()) return;
    const updated = merchant.outbox.recover({ ...boot, state });
    await refresh(updated);
  }
  async function submit(ticket) {
    if (!valid()) throw Error("scope");
    // Give the offline till a complete draft. All price and tax fields come
    // from the till's own catalogue. The register reprices the draft on sync.
    const { menu, categories } = boot.establishment;
    const choices = catalogue(boot.establishment);
    const lines = ticket.lines.map(line => {
      const item = menu.find(p => p.id === line.itemId);
      const category = categories?.find(c => c.id === item.catId);
      const quote = quotation(choices, { ...line, product: item.id });
      return { ...line, name: quote.name, unit: quote.cents / 100, vat: category?.vat ?? 0.1, course: category?.course ?? "main" };
    });
    generation++;
    let reply;
    try {
      reply = await merchant.handle({
        op: "merchant/register", payload: { op: "saveTicket", ticket: { ...ticket, lines } },
      });
    } finally { generation++; }
    if (!valid() || [401, 403].includes(reply.data?.status)) return close();
    const result = reply.data?.j;
    if (result?.ok) {
      if (result.tickets && result.tables) lastRegister = result;
      await publish(lastRegister);
    }
    return result;
  }
  async function sync() {
    if (!valid()) return close();
    if (!live || reading) return;
    reading = true;
    const epoch = generation;
    try {
      const state = online() ? await merchant.readServiceState() : null;
      if (!valid()) return close();
      if (epoch !== generation) return;
      if (state && (state.accessDenied || state.training !== training || state.serviceDate !== boot.state.serviceDate)) return close();
      const before = hub.board.data;
      await hub.reconcile(state, merchant.statusSummary().pending);
      if (state) {
        lastRegister = state;
        if (before !== hub.board.data) await publish(state);
      }
    } catch {
      if (!valid()) return close();
      await hub.reconcile(null).catch(() => {});
    } finally { reading = false; }
  }
  const saved = store.load();
  // A crash between journal persistence and acknowledgement leaves an
  // uncertain handoff. Reconcile by ID and never issue a second save.
  for (const ticket of saved?.tickets || []) {
    if (ticket.transfer === "sending") ticket.transfer = "review";
  }
  function status() {
    if (!live) return {};
    const printer = printerStatus?.();
    const register = merchant.statusSummary();
    return { drafts: register.pendingQueue || 0, sales: register.offlineSales?.pending?.length || 0,
      prints: printer?.queued || 0, checkPrinter: !!printer?.review };
  }
  const voter = config?.group && "replica/" + scope + "/" + config.group.index;
  const replica = voter ? { scope: voter, ...merchant.serviceStore(voter, live, true) } : null;
  const hub = await startService({ boot, config, replica, valid, saved, status, moveWeb: live && !training ? async change => {
      if (!valid() || !online()) throw Error("web");
      const reply = await merchant.handle({ op: "merchant/api", path: "/api/web-commandes", method: "POST", body: change });
      if (!valid() || !reply.data?.j?.ok) throw Error("web");
      const fresh = await merchant.readWebOrders();
      if (!valid()) throw Error("scope");
      return fresh;
    } : undefined, submit: live ? submit : null,
    persist(data) {
      // A late reply from a closed window must not overwrite work in its successor.
      if (!valid()) throw Error("scope");
      store.save(data);
    },
  });
  const timer = setInterval(sync, 15000);
  timer.unref();
  void sync();
  return { ...hub, close, sync, valid, updateWeb(feed) {
    if (live && !training && valid() && feed?.shop?.id === session.shop) hub.board.web.accept(feed);
  } };
}
