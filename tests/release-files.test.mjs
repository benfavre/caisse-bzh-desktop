import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyReleaseFiles } from "../scripts/verify-release-files.mjs";
import { mergeReleaseArtifacts } from "../scripts/merge-release-artifacts.mjs";

const version = "2.3.3";
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "caisse-feeds-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const raw = join(root, "raw");
  for (const [platform, feed, ...suffixes] of [
    ["linux", "latest-linux.yml", "linux-x86_64.AppImage"],
    ["windows", "latest.yml", "win-x64.exe"],
    ["macos", "latest-mac.yml", "mac-arm64.zip", "mac-arm64.dmg"],
    ["macos-x64", "latest-mac.yml", "mac-x64.zip", "mac-x64.dmg"],
  ]) {
    const dir = join(raw, platform);
    mkdirSync(dir, { recursive: true });
    const files = suffixes.map(s => {
      const url = "caisse-bzh-" + version + "-" + s;
      const bytes = Buffer.from("sample " + s);
      writeFileSync(join(dir, url), bytes);
      if (platform !== "linux") writeFileSync(join(dir, url + ".blockmap"), "map");
      return { url, size: bytes.length, sha512: createHash("sha512").update(bytes).digest("base64") };
    });
    writeFileSync(join(dir, feed), JSON.stringify({ version, files, path: files[0].url, sha512: files[0].sha512 }));
    verifyReleaseFiles(platform, dir, version);
  }
  const out = join(root, "merged");
  mergeReleaseArtifacts(raw, out);
  return out;
}

test("all four packages are covered by the feeds and exact checksum list", t => {
  const out = fixture(t);
  assert.equal(verifyReleaseFiles("all", out, version).size, 14);
  assert.throws(() => verifyReleaseFiles("all", out, "2.1.0"), /latest/);
  writeFileSync(join(out, "SHA256SUMS"), "");
  assert.throws(() => verifyReleaseFiles("all", out, version), /SHA256SUMS/);
});

test("incomplete or modified packages cannot pass the merged check", t => {
  const out = fixture(t);
  assert.throws(() => verifyReleaseFiles("macos", out, version), /latest-mac/);
  const mac = join(out, "caisse-bzh-" + version + "-mac-arm64.zip");
  writeFileSync(mac, "sample mac-arm65.zip");
  assert.throws(() => verifyReleaseFiles("all", out, version), /mac-arm64.zip sha512/);
  rmSync(join(out, "caisse-bzh-" + version + "-win-x64.exe.blockmap"));
  assert.throws(() => verifyReleaseFiles("all", out, version), /blockmap/);
});
