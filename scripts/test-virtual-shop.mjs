// Independent compiled tills and room replicas. All inputs are synthetic.
import assert from "node:assert/strict";
import { fork, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const root = fileURLToPath(new URL("../", import.meta.url));
const resources = resolve(process.argv[2] || ".");
const total = Number(process.argv[3] || 10000);
const orders = Number(process.argv[4] || 5000);
assert.ok(Number.isInteger(total) && total >= 3 && total <= 30000);
const options = { cwd: root, timeout: 2700000 };
function till(number, count) {
  return new Promise((ok, fail) => {
    const proc = fork(new URL("test-register-soak.mjs", import.meta.url), [resources, String(count)], options);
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
function run(args, env = process.env) {
  return new Promise((ok, fail) => {
    const proc = spawn(process.execPath, args, { ...options, env, stdio: "inherit" });
    proc.on("error", fail);
    proc.on("exit", code => code === 0 ? ok() : fail(Error(args.at(-1) + " exited " + code)));
  });
}
console.log("Starting three independent training registers");
const sales = Promise.all([0,1,2].map(n => till(n + 1, Math.floor(total / 3) + Number(n < total % 3))));
const results = await Promise.allSettled([sales,
  run(["scripts/test-takeover.mjs", String(orders)]),
  run(["--test", "--test-reporter=spec", "tests/virtual-shop.test.mjs", "tests/continuity.test.mjs",
    "tests/register-reliability.test.mjs"], { ...process.env, SHOP_STRESS: "1" }),
]);
for (const result of results) if (result.status === "rejected") throw result.reason;
const reports = results[0].value;
assert.equal(new Set(reports.flatMap(r => r.ids)).size, total);
assert.equal(reports.reduce((sum, r) => sum + r.cents, 0), total * 130);
console.log("PASS", total, "distinct sales across three tills,", total * 130, "cents reconciled");
