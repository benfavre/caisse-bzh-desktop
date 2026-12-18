// journal.mjs: the desktop app's own copy of a till's offline journal.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash, createPublicKey, verify } from "node:crypto";
import { createJournal, nativeMessage } from "../electron/journal.mjs";

// safeStorage stand-in: reversible, and says when it was used.
function fakeSafe(available = true) {
  const used = { enc: 0, dec: 0 };
  return {
    used,
    isEncryptionAvailable: () => available,
    encryptString: (s) => { used.enc++; return Buffer.from("ENC:" + Buffer.from(s).toString("base64")); },
    decryptString: (b) => { used.dec++; return Buffer.from(String(b).slice(4), "base64").toString(); },
  };
}

const SHOP = "shop_x";
const REG = "off_ab12cd34ef";
function entries(n) {
  const out = [];
  let prev = "0".repeat(64);
  for (let i = 1; i <= n; i++) {
    const hash = createHash("sha256").update("e" + i).digest("hex");
    out.push({ v: 1, shopId: SHOP, registerId: REG, localSeq: i, type: "SALE", at: "2026-10-0" + (i % 9 + 1) + "T10:00:00.000Z", payload: { n: i }, prevHash: prev, hash, mac: "a".repeat(64) });
    prev = hash;
  }
  return out;
}

test("append signs each hash with a P-256 key whose private half is only stored encrypted", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "ledger-"));
  const safe = fakeSafe();
  const j = createJournal({ dir, safeStorage: safe });
  const pub = j.pub();
  assert.match(pub, /^3059301306072a8648ce3d020106082a8648ce3d030107034200[0-9a-f]{130}$/);
  const key = createPublicKey({ key: Buffer.from(pub, "hex"), format: "der", type: "spki" });
  for (const e of entries(3)) {
    const r = j.append(SHOP, e);
    assert.equal(r.ok, true);
    assert.equal(verify("sha256", nativeMessage(SHOP, REG, e.localSeq, e.hash), key, Buffer.from(r.sig, "hex")), true);
  }
  assert.equal(safe.used.enc, 1);
  const raw = readFileSync(path.join(dir, "ledger-key.bin"), "utf8");
  assert.ok(raw.startsWith("ENC:"));
  assert.ok(!raw.includes("PRIVATE KEY"));
  // a second journal on the same folder reads the same key back
  const again = createJournal({ dir, safeStorage: safe });
  assert.equal(again.pub(), pub);
  assert.equal(safe.used.dec, 1);
});

test("append only: the same entry again is the same answer, another entry under that number is refused", () => {
  const j = createJournal({ dir: mkdtempSync(path.join(tmpdir(), "ledger-")), safeStorage: fakeSafe() });
  const [e1] = entries(1);
  const a = j.append(SHOP, e1);
  assert.deepEqual(j.append(SHOP, e1), a);
  const rewritten = { ...e1, payload: { n: 99 }, hash: "b".repeat(64) };
  assert.deepEqual(j.append(SHOP, rewritten), { ok: false, error: "conflict" });
  assert.deepEqual(j.range(SHOP, REG, 1, 1)[0].payload, { n: 1 });
  assert.deepEqual(j.append("other_shop", e1), { ok: false, error: "bad_entry" });
});

test("survives a restart, gives the entries back in order and never across a hole", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "ledger-"));
  const j = createJournal({ dir, safeStorage: fakeSafe() });
  const list = entries(5);
  for (const e of list) j.append(SHOP, e);
  j.setHeader(SHOP, { registerId: REG, code: "A1", regSecret: "c".repeat(64), extra: "dropped" });
  // a torn last line (power cut while writing) is skipped
  const f = readFileSync;
  const file = path.join(dir, createHash("sha256").update("shop|" + SHOP).digest("hex").slice(0, 32) + ".jsonl");
  writeFileSync(file, f(file, "utf8") + '{"k":"e","e":{"regi');
  const k = createJournal({ dir, safeStorage: fakeSafe() });
  assert.deepEqual(k.header(SHOP), { registerId: REG, code: "A1", regSecret: "c".repeat(64) });
  assert.deepEqual(k.head(SHOP, REG), { seq: 5, hash: list[4].hash, first: 1 });
  assert.deepEqual(k.range(SHOP, REG, 2, 4).map((e) => e.localSeq), [2, 3, 4]);
  assert.deepEqual(Object.keys(k.sigs(SHOP, REG, 1, 5)), ["1", "2", "3", "4", "5"]);
});

test("prune drops only acknowledged entries older than the limit, and only those", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "ledger-"));
  const j = createJournal({ dir, safeStorage: fakeSafe() });
  for (const e of entries(6)) j.append(SHOP, e);
  // acknowledged up to 4, limit date between entry 2 and entry 3
  assert.equal(j.prune(SHOP, REG, 4, "2026-10-03T12:00:00.000Z"), 2);
  const k = createJournal({ dir, safeStorage: fakeSafe() });
  assert.deepEqual(k.head(SHOP, REG), { seq: 6, hash: k.range(SHOP, REG, 6, 6)[0].hash, first: 3 });
  assert.deepEqual(k.range(SHOP, REG, 1, 6), []);
  assert.deepEqual(k.range(SHOP, REG, 3, 6).map((e) => e.localSeq), [3, 4, 5, 6]);
});

test("without the system key store: entries are copied, nothing is signed, no key is written", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "ledger-"));
  const j = createJournal({ dir, safeStorage: fakeSafe(false) });
  assert.equal(j.pub(), "");
  const [e1] = entries(1);
  assert.deepEqual(j.append(SHOP, e1), { ok: true, sig: "" });
  assert.equal(j.range(SHOP, REG, 1, 1).length, 1);
  assert.deepEqual(j.sigs(SHOP, REG, 1, 1), {});
});
