import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MerchantBridge } from "../electron/merchant-bridge.mjs";
import { todaySections } from "../electron/today.mjs";
import { AotWorkerHost, resolveAotDir } from "../electron/aot-worker.mjs";

function boot() {
  const shop = { id: "shop_fixture", name: "Essai" };
  return { shop, shops: [shop], staff: { id: "test", name: "Essai", role: "Caissier" },
    ext: { today: true }, liveMerchant: true,
    establishment: { name: shop.name, kind: "boutique", categories: [{ id: "gal", name: "Test", vat: .2 }],
      menu: [{ id: "abc", name: "Article", price: 25, vat: .2, catId: "gal" }],
      floor: { width: 800, height: 500, sections: [], tables: [] }, features: { floor: false, stock: true, variants: true } },
    state: { training: false, shift: { open: true, openedAt: new Date().toISOString(), float: 100 },
      sales: [], tickets: {}, tables: {}, summary: { salesCount: 0 } } };
}

async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "caisse-today-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const f = { boot: boot(), calls: [], offline: false };
  const b = new MerchantBridge({ dataDir: dir, offline: () => f.offline, fetchImpl: async (target, options) => {
    const url = new URL(target);
    if (url.pathname === "/app/pos") return new Response('<script id="pos-boot">' + JSON.stringify(f.boot) + '</script>');
    if (url.pathname.startsWith("/api/offline/")) return Response.json({ ok: false }, { status: 403 });
    f.calls.push({ url, options });
    if (f.serve) return f.serve(url);
    return Response.json({ ok: true, shopId: f.boot.shop.id, summary: { count: 1, refs: ["C-0021", "private@example.test"],
      variant: "Marine / XS", customer: "private@example.test" } });
  } });
  b.session = { ready: true, shop: f.boot.shop.id, cookie: "test", context: "fixture" };
  assert.equal((await b.refreshSavedLive()).ok, true);
  return Object.assign(f, { b, scope: b.statusSummary().todayScope });
}

test("today requests use server opt-in, current shop and staff, never the offline queue or customer records", async t => {
  const { b, scope, calls } = await fixture(t);
  assert.ok(scope);
  assert.equal(calls.length, 0);
  const { rows } = await b.readToday(scope);
  assert.deepEqual(rows.map(r => b.todayModule(scope, r.key)), ["/app/pos/online-orders", "/app/pos/mises-de-cote", "/app/pos/retouches", "/app/pos/commandes"]);
  assert.equal(rows.at(-1).hint, "Commande C-0021");
  assert.doesNotMatch(JSON.stringify(rows), /Marine|XS/);
  assert.doesNotMatch(JSON.stringify(rows), /private|@example|cookie/);
  assert.deepEqual(calls.map(c => c.url.pathname), ["/api/web-commandes", "/api/holds", "/api/alterations", "/api/special-orders"]);
  for (const { url, options } of calls) {
    assert.equal(url.search, "?shop=shop_fixture&view=today");
    assert.equal(options.method, "GET");
    assert.equal(options.headers["X-Pos-Shop"], "shop_fixture");
    assert.equal(options.headers["X-Pos-Scope"], "fixture");
  }
  assert.equal(b.todayModule(scope, "/api/register"), null);
  assert.equal(b.getCache.size, 0);
  assert.equal(existsSync(b.cacheFile), false);
  assert.equal(b.statusSummary().pendingQueue, 0);
});

test("no task data in a different shop, training, a disabled pilot or a stale staff session", async t => {
  const f = await fixture(t);
  f.boot.ext.today = false;
  await f.b.refreshSavedLive();
  assert.equal(f.b.statusSummary().todayScope, undefined);
  assert.equal((await f.b.readToday(f.scope)).changed, true);
  f.boot.ext.today = true;
  f.boot.state.training = true;
  await f.b.refreshSavedLive();
  assert.equal(f.b.statusSummary().todayScope, undefined);
  assert.equal(f.calls.length, 0);
  f.boot.state.training = false;
  await f.b.refreshSavedLive();
  const scope = f.b.statusSummary().todayScope;
  f.serve = () => Response.json({ ok: true, shopId: "shop_other", summary: { count: 99 } });
  assert.ok((await f.b.readToday(scope)).rows.every(r => r.hint === "Indisponible" && r.count === undefined));
  const result = f.b.readToday(scope);
  f.b.signOut();
  assert.deepEqual(await result, { changed: true });
  assert.equal(f.b.todayModule(scope, "holds"), null);
});

test("hidden sections stay unrequested, denied results disappear, missing sources are not reported as zero", async t => {
  const f = await fixture(t);
  f.boot.ext.modules = { roles: { Caissier: { sav: "hidden", web: "read" } },
    hrefs: { "/app/pos/retouches": "sav", "/app/web-commandes": "web" } };
  await f.b.refreshSavedLive();
  const scope = f.b.statusSummary().todayScope;
  assert.equal(f.b.todayModule(scope, "alterations"), null);
  f.offline = true;
  assert.deepEqual(await f.b.readToday(scope), { offline: true });
  assert.equal(f.calls.length, 0);
  f.offline = false;
  f.serve = url => {
    if (url.pathname === "/api/web-commandes") return Response.json({ ok: true, shopId: "shop_fixture", summary: { count: 0 } });
    if (url.pathname === "/api/holds") return Response.json({}, { status: 403 });
    throw new Error("offline");
  };
  const { rows } = await f.b.readToday(scope);
  assert.equal(f.calls.length, 3);
  assert.deepEqual(rows.map(r => r.hint), ["Rien en attente", "Indisponible"]);
});

test("the compiled register opens all four native modules and returns to the till", async t => {
  const aot = resolveAotDir({ appPath: process.cwd(), isPackaged: false });
  if (!aot) return t.skip("Requires the compiled worker");
  const requested = [];
  const host = new AotWorkerHost({ ...aot, onRequest: {
    trySync() { return null; },
    async handle(req) {
      requested.push(req.path);
      return { data: { status: 200, j: { ok: true, rows: [], orders: [] } } };
    },
  } });
  try {
    await host.setViewport(1024, false);
    const start = await host.dispatch({ tab: 0, trainingTools: true, merchantBoot: boot() });
    for (const [id, , path] of todaySections(boot())) {
      const frame = await host.dispatch({ openModule: path });
      assert.notEqual(frame.screen, start.screen, path);
      assert.ok(requested.some(url => url?.split("?")[0] === "/api/" + id), path);
      const back = await host.dispatch({ openModule: "/app/pos" });
      assert.equal(back.screen, start.screen);
    }
  } finally { await host.close(); }
});

test("Publication web binds requests to the current Manage shop and never queues a write", async t => {
  const f = await fixture(t);
  const { b, calls } = f;
  assert.equal(b.statusSummary().publicationScope, null);
  f.boot.catalogueManage = true;
  await b.refreshSavedLive();
  const scope = b.statusSummary().publicationScope;
  assert.ok(scope);
  const id = "77777777-7777-4777-8777-777777777777";
  for (const [method, op, body] of [["GET", "list&shop=other"], ["POST", "", {op:"settings"}],
    ["POST", "", {op:"publish", productId:id}], ["POST", "", {op:"preview", productId:"no"}]]) {
    assert.equal((await b.publication(scope, method, op, body)).ok, false);
  }
  assert.equal(calls.length, 0);
  assert.ok((await b.publication(scope, "GET", "list")).ok);
  assert.equal(calls[0].url.pathname, "/api/web-publish");
  assert.equal(calls[0].url.searchParams.get("shop"), f.boot.shop.id);
  assert.equal(calls[0].options.headers["X-Pos-Scope"], "fixture");
  assert.ok((await b.publication(scope, "POST", "", {op:"preview",productId:id,shop:"other"})).ok);
  assert.deepEqual(JSON.parse(calls[1].options.body),{op:"preview",productId:id});
  f.offline = true;
  const job = {op:"publish",productId:id,jobId:"a".repeat(32)};
  assert.equal((await b.publication(scope, "POST", "", job)).ok, false);
  assert.equal(calls.length, 2);
  f.offline = false;
  f.serve = () => { throw new Error("offline"); };
  assert.match((await b.publication(scope, "POST", "", job)).message, /Résultat inconnu/);
  assert.equal(calls.length, 3);
  assert.equal(b.statusSummary().pendingQueue, 0);
  f.serve = () => Response.json({ok:false},{status:403});
  assert.equal((await b.publication(scope, "GET", "list")).ok, false);
  f.boot.state.training = true;
  await b.refreshSavedLive();
  assert.equal(b.statusSummary().publicationScope, null);
  assert.equal((await b.publication(scope, "GET", "list")).ok, false);
  assert.equal(calls.length, 4);
});

test("received orders show the order number and notification, never a catalogue variant", async t => {
  const f = await fixture(t);
  for (const [withoutNotice, label] of [[0, "Avis envoyé"], [1, "Avis à envoyer"]]) {
    f.serve = () => Response.json({ ok: true, shopId: f.boot.shop.id,
      summary: { count: 1, refs: ["C-0003"], withoutNotice, variant: "Marine / XS" } });
    const row = (await f.b.readToday(f.scope)).rows.at(-1);
    assert.equal(row.hint, "Commande C-0003 · " + label);
    assert.equal(row.urgent, withoutNotice === 1);
  }
});

test("a worker restart in the same process keeps the signed-in shop without disk credentials", async t => {
  const { b, boot: source } = await fixture(t);
  b.loadSavedSession = () => null;
  b.loadCachedBoot = () => null;
  const restored = await b.restoreCachedForInstantBoot();
  assert.equal(restored.boot.shop.id, source.shop.id);
  assert.equal(restored.boot.liveMerchant, true);
  assert.equal(restored.boot.offlineCached, false);
  b.signOut();
  assert.equal(await b.restoreCachedForInstantBoot(), null);
});
