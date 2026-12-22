// Run the real Electron panel and the server-rendered island using a synthetic catalogue.
import { app, BrowserWindow, ipcMain, session } from "electron";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
app.setPath("userData", process.env.SMOKE_PROFILE);
const ids = i => "44444444-4444-4444-8444-" + String(i).padStart(12, "0");
const products = Array.from({length: 506}, (_, i) => ({
  id: ids(i), name: "Écharpe " + i, active: i !== 504,
  supplier: i < 500 ? "Armoric" : i === 505 ? "" : "Îles & Côte <Nord>",
  brand: i === 503 ? "Malo" : "Glaz", season: i === 502 ? "Hiver" : "Été",
  year: i === 501 ? 2025 : 2026, state: i === 504 ? "inactive" : i === 505 ? "published" : "new",
}));
const actions = [];
function reply(method, op, body) {
  if (method === "GET" && op === "status") return {ok:true,connected:true,settings:{data:{on:true}}};
  if (method === "GET" && op === "list") return {ok:true,products};
  actions.push(body);
  if (body.op === "preview") return {ok:true,preview:{jobId:"a".repeat(32),productId:body.productId,
    name:"Écharpe",mode:"create",changes:[],warnings:[]}};
  throw Error("Unexpected action");
}
async function run() {
  await app.whenReady();
  session.defaultSession.protocol.handle("https", req => {
    const url = new URL(req.url);
    if (url.hostname !== "fixture.invalid" || url.pathname !== "/api/web-publish") return Response.error();
    return req.method === "GET" ? Response.json(reply("GET", url.searchParams.get("op"))) :
      req.json().then(data => Response.json(reply("POST", "", data)));
  });
  ipcMain.handle("aot:boot", () => ({ frame:{tree:["main",{},[],-1,{}]} }));
  ipcMain.handle("aot:resize", () => null);
  ipcMain.handle("merchant:status", () => ({active:true,publicationScope:"fixture",todayScope:"today"}));
  ipcMain.handle("merchant:publication", (_, scope, ...args) => {assert.equal(scope, "fixture");return reply(...args);});
  for (const desktop of [true,false]) {
    const win = new BrowserWindow({show:true,frame:false,width:1024,height:600,useContentSize:true,
      webPreferences:{sandbox:true,contextIsolation:true,...(desktop?{preload:resolve("electron/aot-preload.cjs")}:{})}});
    const js = code => win.webContents.executeJavaScript(code);
    const until = async code => {
      for(let i=0;i<100;i++){ if(await js(code))return; await delay(50); }
      throw Error("Timed out " + code + " " + await js("document.body.innerText.slice(0,200)"));
    };
    if (desktop) {
      await win.loadFile(resolve("electron/aot-app.html"));
      await until('!!document.querySelector("#publication-open:not(.hidden)")');
      await js('document.querySelector("#publication-open").click()');
    } else {
      const file = join(process.env.SMOKE_PROFILE,"publication.html");
      const code = readFileSync("electron/vendor/publication.js","utf8");
      writeFileSync(file, `<!DOCTYPE html><html lang="fr"><head><base href="https://fixture.invalid/"><style>body{font:15px sans-serif;--line:#ccc;--bg:white;--card:white;--ink:#132f28;--brand:green;--mut:#555;--on-brand:white}</style></head>
        <body><div id="wp-app" class="wp"></div><script type="application/json" id="wp-boot">{"shop":{"id":"fixture"}}</script>
        <script>${code}</script><style id="theme"></style><script>document.getElementById("theme").textContent=window.publicationStyles</script></body></html>`);
      await win.loadFile(file);
    }
    await js(`window.root203 = ${desktop?'document.querySelector(".publication-body").shadowRoot':'document'};window.q203 = s=>root203.querySelector(s);true`);
    await until("!!q203('#wp-f-supplier')");
    const select = (field,text) => js(`(()=>{const e=q203('#wp-f-'+${JSON.stringify(field)});e.value=Array.from(e.options).find(o=>o.textContent===${JSON.stringify(text)}).value;e.dispatchEvent(new Event('change',{bubbles:true}));return q203('.wp-summary span').textContent})()`);
    const click = s => js(`q203(${JSON.stringify(s)}).click()`);
    const count = () => js("q203('.wp-summary span').textContent");
    assert.equal(await count(), "504 articles sur 506");
    for(const [w,h] of [[1366,768],[1024,600],[768,540],[390,690]]) {
      win.setContentSize(w,h);
      await until(`innerWidth === ${w}`);
      const overflow = await js(`[...root203.querySelectorAll('.wp-facets,.wp-summary,.wp-item,.wp-acts,.wp-card')].some(e=>e.scrollWidth > e.clientWidth+1) || document.documentElement.scrollWidth>innerWidth+1`);
      if(overflow) console.log(await js(`JSON.stringify([...root203.querySelectorAll("*")].filter(e=>e.scrollWidth>e.clientWidth+1&&e.clientWidth||e.getBoundingClientRect().right>innerWidth+1).slice(0,12).map(e=>[e.tagName,e.className,e.id,e.clientWidth,e.scrollWidth,e.getBoundingClientRect().right]))`));
      assert.equal(overflow,false,"overflow at "+w);
      console.log("checked",desktop,w); if (process.env.QA) writeFileSync(join(process.env.QA,(desktop?"desktop":"web")+"-"+w+".png"),(await win.webContents.capturePage()).toPNG());
    }
    await click('[data-filter="all"]');
    await click('[data-act="select-visible"]');
    assert.equal(await select("supplier","Îles & Côte <Nord>"),"5 articles sur 506");
    assert.equal(await select("brand","Glaz"),"4 articles sur 506");
    assert.equal(await select("season","Été"),"3 articles sur 506");
    assert.equal(await select("year","2026"),"2 articles sur 506");
    assert.equal(await js("root203.querySelectorAll('[data-sel]:checked').length"),1);
    await js("q203('#wp-q').value='echarpe 50';q203('#wp-q').dispatchEvent(new Event('input',{bubbles:true}))");
    assert.equal(await count(),"2 articles sur 506");
    actions.length=0;
    await click('[data-act="bulk-preview"]');
    await until("!!q203('#wp-bgo')");
    assert.deepEqual(actions,[{op:"preview",productId:ids(500)}]);
    await click('[data-act="close"]');
    await click('[data-filter="published"]');
    assert.equal(await count(),"0 articles sur 506");
    assert.equal(await js("!!q203('[data-act=bulk-preview]')"),false);
    await click('[data-act="reset-filters"]');
    assert.equal(await count(),"504 articles sur 506");
    await click('[data-filter="all"]');
    assert.equal(await select("supplier","Sans fournisseur"),"1 article sur 506");
    if (desktop) {
      await js('document.querySelector(".publication-head button").click()');
      assert.equal(await js('!!document.querySelector(".publication-card")'),false);
    }
    win.hide();
    console.log((desktop?"Desktop":"Web")+" OK — 506 products, four combined filters, accented name, reset, no hidden selection or publish");
  }
}
run().then(()=>app.exit(0),err=>{console.error(err);app.exit(1)});
