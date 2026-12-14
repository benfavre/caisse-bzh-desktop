import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { spoolRaw, cleanSpoolRequest, WINDOWS_SCRIPT, MAX_BYTES } from "../electron/spooler.mjs";

const b64 = (s) => Buffer.from(s, "binary").toString("base64");
const printers = async () => [{ name: "Zebra ZD421" }, { name: "TSC TE200" }];

function recorder(code = 0, killed = false, delayMs = 0) {
  const calls = [];
  const run = async (file, args, timeoutMs) => {
    const pathArg = file === "lp" ? args[args.length - 1] : args[args.indexOf("-Path") + 1];
    const script = file === "lp" ? "" : args[args.indexOf("-File") + 1];
    calls.push({ file, args, timeoutMs, bytes: readFileSync(pathArg, "latin1"), script: script ? readFileSync(script, "utf8") : "", path: pathArg });
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    return { code, killed, stderr: "" };
  };
  return { calls, run };
}

test("Linux and macOS: lp with an argument array, raw mode, the bytes in a temporary file removed after", async () => {
  const rec = recorder();
  const r = await spoolRaw({ printer: "Zebra ZD421", data: b64("^XA^FDtest^FS^XZ") }, { listPrinters: printers, run: rec.run, platform: "linux" });
  assert.deepEqual(r, { ok: true, sent: true, error: "" });
  assert.equal(rec.calls.length, 1);
  assert.equal(rec.calls[0].file, "lp");
  assert.deepEqual(rec.calls[0].args.slice(0, 4), ["-d", "Zebra ZD421", "-o", "raw"]);
  assert.equal(rec.calls[0].bytes, "^XA^FDtest^FS^XZ");
  assert.equal(existsSync(rec.calls[0].path), false);
});

test("Windows: powershell runs the fixed script, the printer name is a parameter, never in the script", async () => {
  const rec = recorder();
  const name = "TSC TE200";
  const r = await spoolRaw({ printer: name, data: b64("SIZE 50 mm,30 mm\r\nPRINT 1,1\r\n") }, { listPrinters: printers, run: rec.run, platform: "win32" });
  assert.equal(r.ok, true);
  const c = rec.calls[0];
  assert.equal(c.file, "powershell.exe");
  assert.deepEqual(c.args.slice(0, 5), ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"]);
  assert.equal(c.args[c.args.indexOf("-Printer") + 1], name);
  assert.equal(c.script, WINDOWS_SCRIPT);
  assert.equal(c.script.indexOf(name), -1);
  assert.ok(c.script.includes("pDataType = \\\"RAW\\\"") || c.script.includes('di.pDataType = "RAW"'));
});

test("refusals send nothing: a printer the OS does not list, a name with control characters, bad or empty data, too large", async () => {
  const rec = recorder();
  const cases = [
    [{ printer: "Imprimante inconnue", data: b64("x") }, "unknown_printer"],
    [{ printer: "Zebra ZD421\n", data: b64("x") }, "bad_printer"],
    [{ printer: "", data: b64("x") }, "bad_printer"],
    [{ printer: "Zebra ZD421", data: "!!!" }, "too_large"],
    [{ printer: "Zebra ZD421", data: "" }, "empty"],
    [{ printer: "Zebra ZD421", data: Buffer.alloc(MAX_BYTES + 1).toString("base64") }, "too_large"],
    [{ printer: "x".repeat(250), data: b64("x") }, "bad_printer"],
  ];
  for (const [req, code] of cases) {
    const r = await spoolRaw(req, { listPrinters: printers, run: rec.run, platform: "linux" });
    assert.deepEqual(r, { ok: false, sent: false, error: code }, JSON.stringify(req).slice(0, 60));
  }
  assert.equal(rec.calls.length, 0);
  const noList = await spoolRaw({ printer: "Zebra ZD421", data: b64("x") }, { listPrinters: async () => { throw new Error("x"); }, run: rec.run });
  assert.equal(noList.error, "no_printers");
  assert.equal(cleanSpoolRequest(null).printer, "");
});

test("the spooler refuses: not sent; a timeout: sent (the job may be queued); one job at a time per printer", async () => {
  const bad = await spoolRaw({ printer: "Zebra ZD421", data: b64("x") }, { listPrinters: printers, run: recorder(1).run, platform: "linux" });
  assert.deepEqual(bad, { ok: false, sent: false, error: "spool_refused" });
  const slow = await spoolRaw({ printer: "Zebra ZD421", data: b64("x") }, { listPrinters: printers, run: recorder(-1, true).run, platform: "linux" });
  assert.deepEqual(slow, { ok: false, sent: true, error: "timeout" });
  const rec = recorder(0, false, 50);
  const a = spoolRaw({ printer: "Zebra ZD421", data: b64("a") }, { listPrinters: printers, run: rec.run, platform: "linux" });
  await new Promise((r) => setTimeout(r, 10));
  const b = await spoolRaw({ printer: "Zebra ZD421", data: b64("b") }, { listPrinters: printers, run: rec.run, platform: "linux" });
  assert.equal(b.error, "busy");
  const other = await spoolRaw({ printer: "TSC TE200", data: b64("c") }, { listPrinters: printers, run: rec.run, platform: "linux" });
  assert.equal(other.ok, true);
  assert.equal((await a).ok, true);
});
