// Check each native feed on its own runner, then check the merged set before upload.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url)));
const feeds = {
  windows: ["latest.yml", "win-x64.exe"],
  linux: ["latest-linux.yml", "linux-x86_64.AppImage"],
  macos: ["latest-mac.yml", "mac-arm64.zip", "mac-arm64.dmg"],
  "macos-x64": ["latest-mac.yml", "mac-x64.zip", "mac-x64.dmg"],
};

export function verifyReleaseFiles(target, dir, version = pkg.version) {
  const all = target === "all";
  assert.ok(all || Object.hasOwn(feeds, target), "Unknown release target");
  const expected = new Map();
  for (const [feed, ...suffixes] of all ? Object.values(feeds) : [feeds[target]]) {
    const names = suffixes.map(s => "caisse-bzh-" + version + "-" + s);
    expected.set(feed, [...(expected.get(feed) || []), ...names]);
  }
  const hashes = new Map();
  function read(name) {
    const bytes = readFileSync(join(dir, name));
    assert.ok(bytes.length > 0, "Empty file: " + name);
    hashes.set(name, createHash("sha256").update(bytes).digest("hex"));
    return bytes;
  }
  for (const [feed, names] of expected) {
    const doc = yaml.load(read(feed).toString());
    assert.equal(doc.version, version, feed);
    assert.deepEqual(doc.files.map(f => f.url).sort(), names.sort(), feed);
    const primary = doc.files.find(f => f.url === doc.path);
    assert.ok(primary && (feed !== "latest-mac.yml" || primary.url.endsWith(".zip")), feed + " path");
    assert.equal(doc.sha512, primary.sha512, feed + " sha512");
    for (const file of doc.files) {
      const bytes = read(file.url);
      assert.equal(bytes.length, file.size, file.url + " size");
      assert.equal(createHash("sha512").update(bytes).digest("base64"), file.sha512, file.url + " sha512");
      if (!file.url.endsWith(".AppImage")) read(file.url + ".blockmap");
    }
  }
  if (all) {
    assert.deepEqual(readdirSync(dir).sort(), [...hashes.keys(), "SHA256SUMS"].sort(), "Unexpected release files");
    const sums = [...hashes.keys()].sort().map(f => hashes.get(f) + "  " + f).join("\n") + "\n";
    assert.equal(readFileSync(join(dir, "SHA256SUMS"), "utf8"), sums, "Incomplete or stale SHA256SUMS");
  }
  return hashes;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const hashes = verifyReleaseFiles(process.argv[2], process.argv[3] || "release");
  for (const [name, hash] of hashes) console.log(hash + "  " + name);
}
