// journal.mjs: the desktop app's own copy of the offline journal of each
// register (caisse.bzh offline selling, slice 4).
//
// Why: in a browser, the key that chains the unsent sales is usable by page
// script, so whoever controls the page can rewrite an unsent sale before it is
// sent. This file keeps, outside the web page, an append-only copy of every
// entry the till wrote, and signs the hash of each one with a key that page
// script cannot read or use (an ECDSA P-256 key whose private half is kept
// encrypted by Electron safeStorage, the operating system's key store). The
// signature travels with the entry when it is sent; the server checks it with
// the public key the till sent with its lease and marks the sale "signée par
// l'application". An entry rewritten in the page after it was copied here no
// longer matches its signature: the server says so.
//
// It also gives the entries back: when the browser store of the till comes
// back empty (site data cleared), the till reads them from here and sends them.
//
// Rules:
//   - append only. A number already held is never replaced; another entry under
//     that number is refused ("conflict"). The only rewrite is prune(), which
//     drops entries the server acknowledged more than 7 days ago;
//   - one file per shop, JSON lines, in <userData>/offline-journal;
//   - no sale data leaves this machine from here; the page reads what it wrote.
//
// API (all synchronous here; the main process exposes them to the page through
// ipcMain.handle, see main.mjs, and the page reaches them as window.caisseLedger):
//   append(shopId, entry)                 { ok, sig } | { ok: false, error }
//   sigs(shopId, registerId, from, to)    { "<seq>": sig }
//   pub()                                 SubjectPublicKeyInfo DER, hex ("" without safeStorage)
//   header(shopId) / setHeader(shopId, h) { registerId, code, regSecret }
//   head(shopId, registerId)              { seq, hash, first } | null
//   range(shopId, registerId, from, to)   entries
//   prune(shopId, registerId, upTo, beforeIso)  number dropped

import path from "node:path";
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import { openSync, writeSync, fsyncSync, closeSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";

const KEY_FILE = "ledger-key.bin";
const MAX_ENTRY = 70000;
const MAX_RANGE = 2000;

function fileOf(dir, shopId) {
  return path.join(dir, createHash("sha256").update("shop|" + String(shopId)).digest("hex").slice(0, 32) + ".jsonl");
}

// What a shell signs: the place of the entry and its hash (same text as
// nativeMessage of src/lib/offline-p256.ts on the server).
export function nativeMessage(shopId, registerId, localSeq, hash) {
  return Buffer.from("cbz-native|1|" + shopId + "|" + registerId + "|" + localSeq + "|" + hash, "utf8");
}

function validEntry(e) {
  return !!e && typeof e === "object" && typeof e.registerId === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(e.registerId)
    && Number.isInteger(e.localSeq) && e.localSeq >= 1 && typeof e.hash === "string" && /^[0-9a-f]{64}$/.test(e.hash)
    && typeof e.prevHash === "string" && /^[0-9a-f]{64}$/.test(e.prevHash);
}

// dir: where the files live. safeStorage: Electron's (isEncryptionAvailable,
// encryptString, decryptString); without it entries are still copied, not signed.
export function createJournal({ dir, safeStorage }) {
  mkdirSync(dir, { recursive: true });
  const shops = new Map(); // shopId -> { header, rows: Map<registerId, Map<seq, row>> }
  let key = null; // { priv, pubHex }
  let keyTried = false;

  function signingKey() {
    if (keyTried) return key;
    keyTried = true;
    try {
      if (!safeStorage || !safeStorage.isEncryptionAvailable() || safeStorage.getSelectedStorageBackend?.() === "basic_text") return (key = null);
      const at = path.join(dir, KEY_FILE);
      let pem = "";
      if (existsSync(at)) {
        pem = safeStorage.decryptString(readFileSync(at));
      } else {
        const pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
        pem = pair.privateKey.export({ type: "pkcs8", format: "pem" });
        writeFileSync(at + ".tmp", safeStorage.encryptString(pem), { mode: 0o600, flush: true });
        renameSync(at + ".tmp", at);
      }
      const priv = createPrivateKey(pem);
      const pubHex = createPublicKey(priv).export({ type: "spki", format: "der" }).toString("hex");
      key = { priv, pubHex };
    } catch {
      key = null;
    }
    return key;
  }

  function load(shopId) {
    let s = shops.get(shopId);
    if (s) return s;
    s = { header: null, rows: new Map() };
    const f = fileOf(dir, shopId);
    if (existsSync(f)) {
      for (const line of readFileSync(f, "utf8").split("\n")) {
        if (!line) continue;
        let r;
        try { r = JSON.parse(line); } catch { continue; } // a torn last line is skipped
        if (r.k === "h") s.header = r.h;
        else if (r.k === "e" && validEntry(r.e)) {
          let m = s.rows.get(r.e.registerId);
          if (!m) s.rows.set(r.e.registerId, (m = new Map()));
          if (!m.has(r.e.localSeq)) m.set(r.e.localSeq, r);
        }
      }
    }
    shops.set(shopId, s);
    return s;
  }

  function write(shopId, record) {
    const fd = openSync(fileOf(dir, shopId), "a", 0o600);
    try {
      const bytes = Buffer.from(JSON.stringify(record) + "\n");
      for (let n = 0; n < bytes.length;) {
        const written = writeSync(fd, bytes, n, bytes.length - n);
        if (!written) throw new Error("ledger_write_failed");
        n += written;
      }
      fsyncSync(fd);
    } finally { closeSync(fd); }
  }

  return {
    append(shopId, entry) {
      if (typeof shopId !== "string" || !shopId || !validEntry(entry) || entry.shopId !== shopId) return { ok: false, error: "bad_entry" };
      const text = JSON.stringify(entry);
      if (text.length > MAX_ENTRY) return { ok: false, error: "bad_entry" };
      const s = load(shopId);
      let m = s.rows.get(entry.registerId);
      if (!m) s.rows.set(entry.registerId, (m = new Map()));
      const had = m.get(entry.localSeq);
      if (had) return had.e.hash === entry.hash ? { ok: true, sig: had.sig || "" } : { ok: false, error: "conflict" };
      const k = signingKey();
      const sig = k ? cryptoSign("sha256", nativeMessage(shopId, entry.registerId, entry.localSeq, entry.hash), k.priv).toString("hex") : "";
      const clean = JSON.parse(text);
      delete clean.nsig;
      const row = { k: "e", e: clean, sig, at: new Date().toISOString() };
      write(shopId, row);
      m.set(entry.localSeq, row);
      return { ok: true, sig };
    },
    sigs(shopId, registerId, from, to) {
      const out = {};
      const m = load(String(shopId)).rows.get(String(registerId));
      if (!m) return out;
      const a = Math.max(1, Math.floor(Number(from) || 1));
      const b = Math.min(Math.floor(Number(to) || 0), a + MAX_RANGE);
      for (let s = a; s <= b; s++) {
        const r = m.get(s);
        if (r && r.sig) out[String(s)] = r.sig;
      }
      return out;
    },
    // The main process commits the signature and the entry together in its
    // encrypted transaction. Never expose a signing primitive over IPC.
    sign(entry) {
      const k = signingKey();
      if (!k || !validEntry(entry) || !entry.shopId) return "";
      return cryptoSign("sha256", nativeMessage(entry.shopId, entry.registerId, entry.localSeq, entry.hash), k.priv).toString("hex");
    },
    pub() {
      const k = signingKey();
      return k ? k.pubHex : "";
    },
    header(shopId) {
      return load(String(shopId)).header;
    },
    setHeader(shopId, h) {
      if (!h || typeof h !== "object" || typeof h.registerId !== "string") return false;
      const clean = { registerId: String(h.registerId).slice(0, 40), code: String(h.code || "").slice(0, 8), regSecret: String(h.regSecret || "").slice(0, 64) };
      const s = load(String(shopId));
      if (s.header && s.header.registerId === clean.registerId && s.header.code === clean.code && s.header.regSecret === clean.regSecret) return true;
      write(String(shopId), { k: "h", h: clean });
      s.header = clean;
      return true;
    },
    head(shopId, registerId) {
      const m = load(String(shopId)).rows.get(String(registerId));
      if (!m || !m.size) return null;
      let first = Infinity;
      let last = 0;
      for (const seq of m.keys()) {
        if (seq < first) first = seq;
        if (seq > last) last = seq;
      }
      return { seq: last, hash: m.get(last).e.hash, first };
    },
    range(shopId, registerId, from, to) {
      const out = [];
      const m = load(String(shopId)).rows.get(String(registerId));
      if (!m) return out;
      const a = Math.max(1, Math.floor(Number(from) || 1));
      const b = Math.min(Math.floor(Number(to) || 0), a + MAX_RANGE);
      for (let s = a; s <= b; s++) {
        const r = m.get(s);
        if (!r) break; // never across a hole
        out.push(r.e);
      }
      return out;
    },
    prune(shopId, registerId, upTo, beforeIso) {
      const s = load(String(shopId));
      const m = s.rows.get(String(registerId));
      if (!m) return 0;
      let n = 0;
      for (const [seq, r] of [...m.entries()]) {
        if (seq <= Number(upTo) && String(r.e.at || "") < String(beforeIso || "")) {
          m.delete(seq);
          n++;
        }
      }
      if (!n) return 0;
      // the one rewrite: what the server holds for more than 7 days leaves the file
      const f = fileOf(dir, String(shopId));
      const lines = [];
      if (s.header) lines.push(JSON.stringify({ k: "h", h: s.header }));
      for (const rows of s.rows.values()) for (const r of [...rows.values()].sort((x, y) => x.e.localSeq - y.e.localSeq)) lines.push(JSON.stringify(r));
      writeFileSync(f + ".tmp", lines.join("\n") + (lines.length ? "\n" : ""), { mode: 0o600 });
      renameSync(f + ".tmp", f);
      return n;
    },
  };
}
