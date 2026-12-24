// All launches share a new profile, never a cashier's actual session.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import electron from "electron";

const profile = mkdtempSync(join(tmpdir(), "caisse-smoke-"));
try {
  for (const args of [
    ["tests/aot-workstation-smoke.mjs"],
    ["tests/aot-workstation-smoke.mjs", "--restart"],
    ["tests/service-smoke.mjs"],
    ["tests/tablet-smoke.mjs"],
    ["tests/today-smoke.mjs"],
    ["tests/merchant-opening-smoke.mjs"],
    ["tests/merchant-opening-smoke.mjs", "--team-shop"],
    ["tests/publication-smoke.mjs"],
  ]) {
    execFileSync(electron, args, {
      env: { ...process.env, CAISSE_TILL_GROUP: "", CAISSE_JOIN_ORIGIN: "", CAISSE_TABLET_ROUTES: "", CAISSE_SERVICE_ORIGIN: "", SMOKE_PROFILE: profile },
      stdio: "inherit",
      timeout: 60000,
    });
  }
} finally {
  rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
}
