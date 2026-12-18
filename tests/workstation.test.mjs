import { test } from "node:test";
import assert from "node:assert/strict";
import { allowNotification, isAppPage, isTillPage, shopScope, workstationUrl } from "../electron/security.mjs";
import { cleanSettings } from "../electron/printing.mjs";
import { recoveryReport, needsConfirmation, alertFor, updateSafe } from "../electron/recovery.mjs";

const origin = "https://caisse.bzh";
const till = origin + "/app/s/shop1/pos";
const ready = { pending: 0, openTickets: 0, uncertain: false, storageError: false, busy: false, shiftOpen: false };

test("printer menu and offline startup keep the shop but never store login parameters", () => {
  const scope = shopScope(till + "?posContext=private#secret");
  assert.equal(scope, "shop1");
  assert.equal(workstationUrl("caisse", scope), till);
  assert.equal(workstationUrl("peripheriques", scope), till + "/peripheriques");
  assert.equal(workstationUrl("tpe", scope), till + "/peripheriques/paiements");
  assert.equal(workstationUrl("tpe", ""), origin + "/app/pos/peripheriques/paiements");
  assert.equal(workstationUrl("peripheriques", "../evil"), origin + "/app/pos/peripheriques");
  assert.equal(cleanSettings({ scope: "shop?user" }).scope, "");
  assert.equal(shopScope(till.replace("caisse.bzh", "example.com")), "");
  assert.equal(isTillPage(till), true);
  assert.equal(isTillPage(till + "sible"), false);
  assert.equal(isAppPage(origin + ":8443/app/pos"), false);
});

test("desktop alerts require local opt-in and a trusted work page", () => {
  assert.equal(cleanSettings({ notifications: "true" }).notifications, false);
  assert.equal(allowNotification(false, till, origin, true), false);
  assert.equal(allowNotification(true, till, origin, true), true);
  assert.equal(allowNotification(true, till, origin, false), false);
  assert.equal(allowNotification(true, origin, origin, true), false);
  assert.equal(allowNotification(true, till, "https://example.com", true), false);
});

test("only current clean recovery reports allow installing an update", () => {
  const report = recoveryReport(ready, 1000);
  assert.equal(updateSafe(report, 1001), true);
  assert.equal(updateSafe(report, 31000), false);
  assert.equal(updateSafe(null), false);
  assert.equal(recoveryReport({ ...ready, pending: -1 }), null);
  for (const key of Object.keys(ready))
    assert.equal(updateSafe(recoveryReport({ ...ready, [key]: typeof ready[key] === "boolean" ? true : 1 })), false, key);
  assert.equal(needsConfirmation(report), false);
  assert.equal(needsConfirmation({ ...report, openTickets: 1 }), true);
  assert.equal(needsConfirmation({ ...report, pending: 1 }), true);
  assert.equal(needsConfirmation({ ...report, storageError: true }), true);
  assert.match(alertFor(ready, false), /déconnecté/);
  assert.match(alertFor({ ...ready, pending: 3 }, true), /synchronisation/);
  assert.equal(alertFor({ ...ready, uncertain: true }, true), "");
  assert.match(alertFor(ready, true), /Aucune opération/);
});
