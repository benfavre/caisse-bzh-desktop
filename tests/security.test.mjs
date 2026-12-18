import { test } from "node:test";
import assert from "node:assert/strict";
import { isInAppUrl, isAppPage, isAppWorkPage, externalUrl, shortcutUrl, START_URL } from "../electron/security.mjs";

test("the till and its login stay inside the window", () => {
  for (const u of [START_URL, "https://caisse.bzh/app/fiscal?ticket=3", "https://www.caisse.bzh/", "https://auth.1clic.pro/oauth2/authorize?x=1"]) assert.ok(isInAppUrl(u), u);
});
test("anything else never loads in the window", () => {
  for (const u of ["http://caisse.bzh/", "https://caisse.bzh.evil.com/", "https://evil.com/?https://caisse.bzh", "https://user:pw@caisse.bzh/", "https://caisse.bzh:8443/", "javascript:alert(1)", "file:///etc/passwd", "data:text/html,x", "not a url"]) assert.equal(isInAppUrl(u), false, u);
});
test("only caisse.bzh pages may call the desktop bridge", () => {
  assert.ok(isAppPage("https://caisse.bzh/app/pos"));
  assert.equal(isAppPage("https://auth.1clic.pro/login"), false);
  assert.equal(isAppPage("file:///x/offline.html"), false);
});
test("external links: https, mailto and tel only", () => {
  assert.equal(externalUrl("https://inklura.fr/"), "https://inklura.fr/");
  assert.equal(externalUrl("mailto:bonjour@caisse.bzh"), "mailto:bonjour@caisse.bzh");
  assert.equal(externalUrl("tel:+33298000000"), "tel:+33298000000");
  for (const u of ["file:///etc/passwd", "smb://x/y", "javascript:alert(1)", "https://a:b@x.com"]) assert.equal(externalUrl(u), null, u);
});
test("menu shortcuts resolve to caisse.bzh pages", () => {
  assert.equal(shortcutUrl("cuisine"), "https://caisse.bzh/app/pos/kitchen");
  assert.equal(shortcutUrl("nope"), null);
});
test("web permissions: clipboard write and fullscreen for caisse.bzh only", async () => {
  const { permissionAllowed } = await import("../electron/security.mjs");
  assert.ok(permissionAllowed("clipboard-sanitized-write", "https://caisse.bzh"));
  assert.ok(permissionAllowed("fullscreen", "https://www.caisse.bzh/app/pos"));
  assert.equal(permissionAllowed("clipboard-sanitized-write", "https://auth.1clic.pro"), false);
  assert.equal(permissionAllowed("clipboard-sanitized-write", "file:///x/offline.html"), false);
  for (const p of ["media", "geolocation", "notifications", "clipboard-read", "openExternal"]) assert.equal(permissionAllowed(p, "https://caisse.bzh"), false, p);
});
test("start page: caisse by default, cuisine for a kitchen screen", async () => {
  const { startUrl } = await import("../electron/security.mjs");
  assert.equal(startUrl("cuisine"), "https://caisse.bzh/app/pos/kitchen");
  assert.equal(startUrl("tableau"), "https://caisse.bzh/app");
  assert.equal(startUrl("fiscal"), START_URL, "only the listed start pages");
  assert.equal(startUrl("controle"), "https://caisse.bzh/app/pos/scan", "R2: the ticket scanner");
  assert.equal(startUrl(undefined), START_URL);
});

test("1.4.0: USB, serial and HID for caisse.bzh pages; camera video only, on the till pages only", async () => {
  const { permissionAllowed, devicePermissionAllowed, isTillPage } = await import("../electron/security.mjs");
  for (const p of ["serial", "usb", "hid"]) {
    assert.ok(permissionAllowed(p, "https://caisse.bzh"), p);
    assert.equal(permissionAllowed(p, "https://auth.1clic.pro"), false, p);
    assert.ok(devicePermissionAllowed(p, "https://caisse.bzh"), p);
    assert.equal(devicePermissionAllowed(p, "file:///x/offline.html"), false, p);
  }
  assert.equal(devicePermissionAllowed("bluetooth", "https://caisse.bzh"), false);
  assert.ok(isTillPage("https://caisse.bzh/app/pos/scan"));
  assert.ok(isTillPage("https://caisse.bzh/app/pos"));
  assert.equal(isTillPage("https://caisse.bzh/app/posx"), false);
  assert.equal(isTillPage("https://caisse.bzh/app/fiscal"), false);
  const video = (url) => ({ mediaTypes: ["video"], requestingUrl: url });
  assert.ok(permissionAllowed("media", "https://caisse.bzh", video("https://caisse.bzh/app/pos/scan")));
  assert.ok(permissionAllowed("media", "https://caisse.bzh", { mediaType: "video", requestingUrl: "https://caisse.bzh/app/pos/billets" }));
  assert.equal(permissionAllowed("media", "https://caisse.bzh", video("https://caisse.bzh/app/fiscal")), false);
  assert.equal(permissionAllowed("media", "https://caisse.bzh", { mediaTypes: ["audio"], requestingUrl: "https://caisse.bzh/app/pos" }), false, "audio capture still refused");
  assert.equal(permissionAllowed("media", "https://caisse.bzh", { mediaTypes: ["video", "audio"], requestingUrl: "https://caisse.bzh/app/pos" }), false);
  assert.equal(permissionAllowed("media", "https://evil.test", video("https://evil.test/app/pos")), false);
  assert.equal(permissionAllowed("geolocation", "https://caisse.bzh/app/pos", video("https://caisse.bzh/app/pos")), false);
});

test("1.4.0: menu shortcuts to the ticket control and the peripherals", () => {
  assert.equal(shortcutUrl("controle"), "https://caisse.bzh/app/pos/scan");
  assert.equal(shortcutUrl("peripheriques"), "https://caisse.bzh/app/pos/peripheriques");
});

test("the raw TCP bridge answers app work pages only, never a public page", () => {
  assert.ok(isAppWorkPage("https://caisse.bzh/app/pos"));
  assert.ok(isAppWorkPage("https://caisse.bzh/app"));
  assert.ok(isAppWorkPage("https://www.caisse.bzh/app/pos/peripheriques/paiements"));
  assert.equal(isAppWorkPage("https://caisse.bzh/"), false);
  assert.equal(isAppWorkPage("https://caisse.bzh/tarifs"), false);
  assert.equal(isAppWorkPage("https://caisse.bzh/application"), false);
  assert.equal(isAppWorkPage("https://caisse.bzh/billetterie/musee/app/x"), false);
  assert.equal(isAppWorkPage("https://evil.example/app/pos"), false);
});
