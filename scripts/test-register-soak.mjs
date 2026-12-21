// Exercise the real compiled worker without connecting a merchant or a device.
// Pass the packaged resources directory to exercise an installed worker.
import { once } from "node:events";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { AotWorkerHost, resolveAotDir } from "../electron/aot-worker.mjs";
import { extractCustomerDisplayState } from "../electron/customer-display.mjs";

const resourcesPath = resolve(process.argv[2] || ".");
const aot = resolveAotDir({ appPath: resourcesPath, resourcesPath, isPackaged: true });
assert.ok(aot, "Compile the register or pass the packaged resources directory");
const host = new AotWorkerHost(aot);
const sales = Number(process.argv[3] || 500);
assert.ok(Number.isInteger(sales) && sales >= 1 && sales <= 10000);
let frame, restarts = 0;
const ids = new Set();

function findAction(node, name) {
  if (!Array.isArray(node)) return -1;
  if (node[1]?.["data-act"] === name && node[3] >= 0) return node[3];
  for (const child of node[2] || []) {
    const index = findAction(child, name);
    if (index >= 0) return index;
  }
  return -1;
}

async function press(name) {
  const index = findAction(frame.tree, name);
  assert.ok(index >= 0, name + " unavailable on " + frame.screen);
  frame = await host.dispatch({ index, page: frame.active || 0 });
}

try {
  await host.setViewport(1280, false);
  frame = await host.dispatch({ tab: 0, trainingTools: true });
  for (let sale = 1; sale <= sales; sale++) {
    await press("prod:baguette");
    const id = frame.checkpoint.draft.id;
    assert.ok(id && !ids.has(id), "Duplicate training ticket");
    ids.add(id);
    if (sale % 100 === 0) {
      const restore = JSON.parse(JSON.stringify(frame.checkpoint));
      restarts++;
      if (process.send && restarts % 2 === 0) {
        const exited = once(host.child, "exit");
        host.child.kill();
        await exited;
      }
      await host.close();
      await host.setViewport(sale % 200 ? 1024 : 1920, sale % 200 !== 0);
      frame = await host.dispatch({ tab: 0, trainingTools: true, restore });
      assert.equal(frame.checkpoint.draft.id, id);
    }
    const cents = await host.trainingCents();
    assert.equal(cents, 130);
    assert.equal(extractCustomerDisplayState(frame).totalCents, cents);
    for (const action of ["topay", "pm:cash", "cash-ok", "settle"]) await press(action);
    assert.equal(frame.screen, "receipt");
    assert.equal(frame.checkpoint.current.count, sale);
    assert.equal(frame.checkpoint.current.cents, sale * cents);
    assert.equal(frame.checkpoint.draft, null);
    await press("receipt-new");
    if (!process.send && !(sale % 50)) console.log(sale, "training sales verified,", frame.checkpoint.current.cents, "cents");
  }
  if (process.send) process.send({ ids: [...ids], restarts, cents: sales * 130 });
  else console.log("PASS", ids.size, "unique tickets,", restarts, "in-basket restarts");
} finally {
  await host.close();
}
