// Both launches share a new profile, never a cashier's actual session.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import electron from "electron";

const profile = mkdtempSync(join(tmpdir(), "caisse-smoke-"));
try {
  for (const args of [
    ["tests/workstation-smoke.mjs"],
    ["tests/workstation-smoke.mjs", "--restart"],
    ["tests/demo-ticket-smoke.mjs"],
  ]) {
    execFileSync(electron, args, {
      env: { ...process.env, SMOKE_PROFILE: profile },
      stdio: "inherit",
      timeout: 60000,
    });
  }
} finally {
  rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
}
