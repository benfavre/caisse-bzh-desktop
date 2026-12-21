import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

// On a new Electron 44 Windows profile, safeStorage can encrypt a record
// before Chromium has persisted its OS-protected key. An immediate process
// loss then makes even a second copy of the record unreadable. Never write
// Local State ourselves or log its contents.
export async function windowsStorageReady(dir, storage, timeoutMs = 12000) {
  if (!storage.isEncryptionAvailable()) return false;
  const file = join(dir, "Local State");
  const until = performance.now() + timeoutMs;
  for (;;) {
    try {
      const state = JSON.parse(await readFile(file, "utf8"));
      const value = state?.os_crypt?.encrypted_key;
      if (typeof value === "string" && value.length > 0) return true;
    } catch { /* First startup races the creation of Local State. */ }
    if (performance.now() >= until) return false;
    await wait(100);
  }
}
