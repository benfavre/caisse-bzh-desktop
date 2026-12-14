import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { UpdateController } from "../electron/updater.mjs";
import { updateCheckItem, manualCheck } from "../electron/update-menu.mjs";

function setup() {
  const updater = new EventEmitter();
  const controller = new UpdateController(updater);
  const dialogs = [];
  const click = manualCheck(controller, "1.6.3", options => dialogs.push(options));
  const command = () => updateCheckItem(controller.snapshot().phase, false, click);
  return { updater, controller, dialogs, command };
}

test("automatic checks remain silent and a manual check stays available after success or failure", async () => {
  const { updater, controller, dialogs, command } = setup();
  updater.checkForUpdates = async () => updater.emit("update-not-available");
  await controller.check();
  assert.equal(dialogs.length, 0);
  assert.equal(command().label, "Rechercher des mises à jour…");
  assert.ok(command().enabled);
  updater.checkForUpdates = async () => { throw Error("private details"); };
  await command().click();
  assert.equal(dialogs[0].type, "warning");
  assert.doesNotMatch(dialogs[0].detail, /private details/);
  assert.ok(command().enabled);
  updater.checkForUpdates = async () => updater.emit("update-not-available");
  await command().click();
  assert.match(dialogs[1].message, /est à jour/);
  assert.match(dialogs[1].detail, /1\.6\.3/);
});

test("checks from both menus share the same request and result dialog", async () => {
  const { updater, dialogs, command } = setup();
  let resolve, requests = 0;
  updater.checkForUpdates = () => new Promise(done => { requests++; resolve = done; });
  const first = command().click(), second = command().click();
  updater.emit("update-available", {version:"1.6.4"});
  updater.emit("download-progress", {percent:34.2});
  resolve();
  await Promise.all([first, second]);
  assert.equal(requests, 1);
  assert.equal(dialogs.length, 1);
  assert.match(dialogs[0].message, /1\.6\.4 \(34 %\)/);
  updater.emit("update-downloaded", {version:"1.6.4"});
  await command().click();
  assert.match(dialogs[1].message, /1\.6\.4 est prête/);
  assert.deepEqual(dialogs[1].buttons, ["Fermer"]);
  assert.equal(requests, 1);
});

test("Store, unconfigured builds and installation keep the check disabled", () => {
  assert.equal(updateCheckItem("disabled", true).label, "Mises à jour via Microsoft Store");
  assert.equal(updateCheckItem("idle", true).enabled, false);
  assert.equal(updateCheckItem("disabled", false).enabled, false);
  assert.equal(updateCheckItem("installing", false).enabled, false);
});
