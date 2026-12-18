// Keep the non-exportable key in IndexedDB. A copied localStorage snapshot
// must not contain a usable server cookie. This does not protect against XSS.
function keyForOrigin() {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("caisse.prism.keys", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("keys");
    open.onerror = open.onblocked = () => reject(new Error("Vault unavailable"));
    open.onsuccess = async () => {
      const db = open.result;
      try {
        const candidate = await crypto.subtle.generateKey(
          { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
        // A readwrite transaction serializes key creation across tabs.
        const tx = db.transaction("keys", "readwrite");
        const keys = tx.objectStore("keys");
        const read = keys.get("session");
        read.onsuccess = () => { if (!read.result) keys.add(candidate, "session"); };
        tx.oncomplete = () => resolve(read.result || candidate);
        tx.onabort = () => reject(tx.error);
      } catch (e) { reject(e); }
      finally { db.close(); }
    };
  });
}

export async function sealSession(session, binary = false) {
  const key = await keyForOrigin();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const bytes = new TextEncoder().encode(JSON.stringify(session));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, bytes);
  return { version: 2, iv: [...iv], data: binary ? data : [...new Uint8Array(data)] };
}

export async function readSession(record) {
  if (record?.version !== 2) return null;
  try {
    const key = await keyForOrigin();
    const data = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: new Uint8Array(record.iv) }, key, new Uint8Array(record.data));
    return JSON.parse(new TextDecoder().decode(data));
  } catch { return null; }
}

// A single authenticated record advances the journal, receipt number and
// replay cursor together. Resolve on transaction completion, never on put().
function journalTransaction(shop, value) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("caisse.prism.sales", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("registers");
    open.onerror = open.onblocked = () => reject(new Error("Journal unavailable"));
    open.onsuccess = () => {
      const db = open.result;
      try {
        const tx = value ? db.transaction("registers", "readwrite", { durability: "strict" })
          : db.transaction("registers", "readonly");
        const store = tx.objectStore("registers");
        const req = value ? store.put(value, shop) : store.get(shop);
        tx.oncomplete = () => resolve(req.result);
        tx.onabort = () => reject(tx.error);
      } catch (e) { reject(e); }
      finally { db.close(); }
    };
  });
}

export const webSalesStore = {
  available: () => !!(globalThis.indexedDB && crypto.subtle && navigator.locks),
  async read(shop) {
    const encrypted = await journalTransaction(shop);
    if (encrypted === undefined) return null;
    const value = await readSession(encrypted);
    if (!value) throw Error("Unreadable journal");
    return value;
  },
  async write(shop, value) {
    const record = await sealSession(value, true);
    await journalTransaction(shop, record);
  },
};
