// Two independent compiled register processes and one isolated service. No
// hardware, merchant account, external network or real tender is required.
import assert from "node:assert/strict";
import { fork, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const root = fileURLToPath(new URL("../", import.meta.url));
const resources = resolve(process.argv[2] || ".");
const count = Number(process.argv[3] || 1000);
function till(number) {
  return new Promise((ok, fail) => {
    const proc = fork(new URL("test-register-soak.mjs", import.meta.url), [resources, String(count)], {
      cwd: root, timeout: 900000,
    });
    let report;
    proc.on("message", data => { report = data; });
    proc.on("error", fail);
    proc.on("exit", code => {
      if (code !== 0 || !report) return fail(Error("Till " + number + " exited " + code));
      console.log("PASS till", number, report.ids.length, "sales,", report.cents, "cents,", report.restarts, "basket restarts");
      ok(report);
    });
  });
}
console.log("Starting two independent training registers");
const sales = Promise.all([till(1), till(2)]);
if (!process.argv.includes("--tills-only")) {
  execFileSync(process.execPath, ["--test", "--test-reporter=spec", "tests/virtual-shop.test.mjs"], {
    cwd: root, stdio: "inherit", timeout: 240000, env: { ...process.env, SHOP_STRESS: "1" },
  });
}
const both = await sales;
assert.equal(new Set(both.flatMap(r => r.ids)).size, count * 2);
assert.equal(both[0].cents + both[1].cents, count * 260);
console.log("PASS", count * 2, "distinct sales across both tills,", count * 260, "cents reconciled");
