import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { link, mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import updateManifest from "../scripts/windows-worker-manifest.cjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const signing = {
  WINDOWS_SIGNING_PROFILE: "release-profile",
  WINDOWS_SIGNING_PUBLISHER: "CN=Sample Publisher, O=Sample Publisher, C=FR",
  AZURE_CLIENT_ID: "test-client", AZURE_TENANT_ID: "test-tenant", AZURE_CLIENT_SECRET: "test-only",
};
function config(overrides, target = "config") {
  return spawnSync(process.execPath, ["-e", `
    const config = require("./electron-builder.${target}.cjs");
    const { validateConfiguration } = require("app-builder-lib/out/util/config/config");
    validateConfiguration(config, {}).then(() => console.log(JSON.stringify(config)));
  `], {
    cwd: root, encoding: "utf8",
    env: { ...process.env, GITHUB_ACTIONS: "true", REQUIRE_MAC_SIGNING: "false",
      WIN_CSC_LINK: "", CSC_LINK: "", WINDOWS_SIGNING_PROFILE: "", WINDOWS_SIGNING_PUBLISHER: "", ...overrides },
  });
}

test("Azure signing requires credentials, a certificate subject and one signing provider", () => {
  for (const [key, value] of Object.entries({
    WINDOWS_SIGNING_PROFILE: "", WINDOWS_SIGNING_PUBLISHER: "Publisher", WIN_CSC_LINK: "private.pfx",
    AZURE_CLIENT_SECRET: "", AZURE_TENANT_ID: "", AZURE_CLIENT_ID: "",
  })) {
    const result = config({ ...signing, [key]: value });
    assert.notEqual(result.status, 0);
    assert.ok(result.stderr.includes(key), result.stderr);
  }
});

test("signed NSIS config enforces signing, timestamping and publisher checks without serializing secrets", () => {
  const result = config(signing);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!result.stdout.includes(signing.AZURE_CLIENT_SECRET));
  const { win } = JSON.parse(result.stdout);
  assert.equal(win.forceCodeSigning, true);
  assert.equal(win.verifyUpdateCodeSignature, true);
  assert.equal(win.azureSignOptions.publisherName, signing.WINDOWS_SIGNING_PUBLISHER);
  assert.equal(win.azureSignOptions.certificateProfileName, signing.WINDOWS_SIGNING_PROFILE);
  assert.equal(win.azureSignOptions.timestampRfc3161, "http://timestamp.acs.microsoft.com");
  assert.equal(win.azureSignOptions.timestampDigest, "SHA256");
  assert.equal(win.azureSignOptions.fileDigest, "SHA256");
});

test("local builds and the separate Partner Center package do not require Azure", () => {
  for (const result of [config({}), config({ ...signing, STORE_PREPARATION: "true", AZURE_CLIENT_SECRET: "" }, "store")]) {
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).win.azureSignOptions, undefined);
  }
});

test("packaged worker integrity reflects signing and preserves the original compiler manifest", async t => {
  const appOutDir = await mkdtemp(join(tmpdir(), "caisse-sign-"));
  t.after(() => rm(appOutDir, { recursive: true, force: true }));
  const dir = join(appOutDir, "resources", "aot");
  await mkdir(dir, { recursive: true });
  const original = join(appOutDir, "source.json");
  const file = join(dir, "manifest.json");
  const before = { worker: "prism-worker.exe", workerBytes: 1, workerSha256: "original", compiler: "perry" };
  const bytes = Buffer.from("changed worker bytes");
  await writeFile(original, JSON.stringify(before));
  await link(original, file);
  await writeFile(join(dir, before.worker), bytes);
  await updateManifest({ appOutDir, electronPlatformName: "win32" });
  assert.deepEqual(JSON.parse(await readFile(file)), {
    ...before, workerBytes: bytes.length, workerSha256: createHash("sha256").update(bytes).digest("hex"),
  });
  assert.deepEqual(JSON.parse(await readFile(original)), before);
});

test("Windows accepts a real timestamped executable and rejects another publisher or unsigned file",
  { skip: process.platform !== "win32" }, () => {
    const result = spawnSync("pwsh", ["-NoProfile", "-NonInteractive", "-Command", `
      $ErrorActionPreference = 'Stop'
      $node = (Get-Command node.exe).Source
      $publisher = (Get-AuthenticodeSignature -LiteralPath $node).SignerCertificate.Subject
      ./scripts/verify-windows-signature.ps1 -Path $node -Publisher $publisher
      try {
        ./scripts/verify-windows-signature.ps1 -Path $node -Publisher 'CN=Other'
        throw 'Accepted a different publisher'
      } catch { if ($_.Exception.Message -notlike 'Unexpected publisher*') { throw } }
      try {
        ./scripts/verify-windows-signature.ps1 -Path ./scripts/verify-windows-signature.ps1 -Publisher $publisher
        throw 'Accepted an unsigned file'
      } catch { if ($_.Exception.Message -notlike 'Missing or untrusted*') { throw } }
      # A handled throw can leave pwsh -Command with a false final success flag.
      Write-Output 'Both signature rejection checks passed'
    `], { encoding: "utf8", cwd: root });
    assert.equal(result.status, 0, [result.error, result.stdout, result.stderr].join("\n"));
    assert.match(result.stdout, /Verified signed and timestamped/);
    assert.match(result.stdout, /Both signature rejection checks passed/);
  });

test("a public Windows release cannot silently omit the publisher or signing credentials", () => {
  const required = { REQUIRE_WINDOWS_SIGNING: "true" };
  assert.notEqual(config(required).status, 0);
  assert.notEqual(config({ ...required, WIN_CSC_LINK: "private.pfx" }).status, 0);
  const publisher = "CN=Sample Publisher, O=Sample Publisher, C=FR";
  const cert = config({ ...required, WIN_CSC_LINK: "private.pfx", WINDOWS_SIGNING_PUBLISHER: publisher });
  assert.equal(cert.status, 0, cert.stderr);
  const { win } = JSON.parse(cert.stdout);
  assert.equal(win.forceCodeSigning, true);
  assert.equal(win.signtoolOptions.publisherName, publisher);
  assert.equal(win.verifyUpdateCodeSignature, true);
});

test("packaging requires both x64 runtime libraries beside the Windows worker", async t => {
  const appOutDir = await mkdtemp(join(tmpdir(), "caisse-crt-"));
  t.after(() => rm(appOutDir, { recursive: true, force: true }));
  const target = join(appOutDir, "resources", "aot");
  await mkdir(target, { recursive: true });
  const pack = () => spawnSync(process.execPath, ["-e", `
    require("./scripts/windows-runtime.cjs")({
      electronPlatformName: "win32", appOutDir: process.env.WINDOWS_CRT_DIR,
    });
  `], { cwd: root, encoding: "utf8", env: { ...process.env, WINDOWS_CRT_DIR: appOutDir } });
  const dll = Buffer.alloc(96);
  dll.writeUInt32LE(64, 60);
  dll.writeUInt32LE(0x4550, 64);
  dll.writeUInt16LE(0x8664, 68);
  await writeFile(join(appOutDir, "vcruntime140.dll"), dll);
  assert.match(pack().stderr, /ENOENT/);
  const x86 = Buffer.from(dll);
  x86.writeUInt16LE(0x14c, 68);
  await writeFile(join(appOutDir, "vcruntime140_1.dll"), x86);
  assert.match(pack().stderr, /Expected Microsoft x64 runtime/);
  await writeFile(join(appOutDir, "vcruntime140_1.dll"), dll);
  const result = pack();
  assert.equal(result.status, 0, result.stderr);
  for (const name of ["vcruntime140.dll", "vcruntime140_1.dll"]) {
    assert.deepEqual(await readFile(join(target, name)), dll);
  }
});
