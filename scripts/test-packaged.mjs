// Run the installed app twice with an isolated, network-disabled training
// profile. Inspect only our ephemeral loopback debugging session.
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";

if (!process.argv[2]) throw Error("Pass the installed executable");
const exe = resolve(process.argv[2]);
const profile = mkdtempSync(join(tmpdir(), "caisse-packaged-"));

async function until(read, label, child) {
  for (let i = 0; i < 180; i++) {
    if (child.exitCode !== null || child.signalCode) throw Error("App exited during " + label);
    const value = await read();
    if (value) return value;
    await delay(150);
  }
  throw Error("Timeout during " + label);
}

async function launch(restart) {
  const args = [
    "--user-data-dir=" + profile, "--remote-debugging-address=127.0.0.1",
    "--remote-debugging-port=0", "--host-resolver-rules=MAP * ~NOTFOUND",
  ];
  if (process.env.CI) args.push("--disable-gpu");
  const child = spawn(exe, args, { stdio: ["ignore", "ignore", "pipe"], detached: process.platform !== "win32" });
  let log = "";
  child.stderr.on("data", data => { log = (log + data).slice(-6000); });
  let socket;
  try {
    const port = await until(() => log.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//)?.[1],
      "debugger startup", child);
    const page = await until(async () => {
      const tabs = await (await fetch("http://127.0.0.1:" + port + "/json/list",
        { signal: AbortSignal.timeout(3000) })).json();
      return tabs.find(t => t.type === "page" && t.url.startsWith("file:") && t.url.includes("aot-app.html"));
    }, "local register window", child);
    assert.ok(page.webSocketDebuggerUrl.startsWith("ws://127.0.0.1:" + port + "/"));
    socket = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      socket.onopen = resolve;
      socket.onerror = () => reject(Error("Debugger connection failed"));
    });
    let seq = 0;
    const evalTimeoutMs = process.env.CI ? 20000 : 12000;
    async function evaluate(expression) {
      const id = ++seq;
      return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(Error("Register stopped responding")), evalTimeoutMs);
        socket.onmessage = event => {
          const message = JSON.parse(event.data);
          if (message.id !== id) return;
          clearTimeout(timeout);
          if (message.error || message.result.exceptionDetails) reject(Error("Failed to inspect the register"));
          else resolve(message.result.result.value);
        };
        socket.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { expression, returnByValue: true, awaitPromise: true } }));
      });
    }
    const product = 'document.querySelector(\'[data-act="prod:baguette"]\')';
    await until(() => evaluate("!!" + product), "training catalogue", child);
    assert.equal(await evaluate("typeof window.require"), "undefined");
    const fonts = await evaluate("Promise.all([...document.fonts].map(async face => (await face.load()).family))");
    assert.deepEqual(fonts.sort(), ["Instrument Sans", "JetBrains Mono", "Unbounded"]);
    console.log("Bundled fonts loaded offline", fonts.join(", "));
    if (!restart) await evaluate(product + ".click()");
    await until(() => evaluate('(document.querySelector("#app").innerText.match(/baguette/gi)||[]).length >= 2'),
      "training basket", child);
    await until(() => {
      try { return JSON.parse(readFileSync(join(profile, "training-checkpoint.json"))).draft.lines.length === 1; }
      catch { return false; }
    }, "saved training ticket", child);
    console.log("Packaged offline register OK", restart ? "cold restart" : "first launch");
  } catch (e) {
    console.error(log.slice(-1600));
    throw e;
  } finally {
    socket?.close();
    if (child.exitCode === null && !child.signalCode) {
      if (process.platform === "win32") execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"]);
      else process.kill(-child.pid, "SIGKILL");
    }
    for (let i = 0; i < 100 && child.exitCode === null && !child.signalCode; i++) await delay(100);
    if (child.exitCode === null && !child.signalCode) throw Error("Packaged app did not stop");
  }
}

try {
  await launch(false);
  await launch(true);
} finally {
  rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
}
