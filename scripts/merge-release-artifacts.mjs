#!/usr/bin/env node
// merge-release-artifacts.mjs — Combines per-OS GitHub Actions artifacts into a
// single release directory, merging split macOS (arm64 + x64) latest-mac.yml
// update manifests so electron-updater serves both architectures, and writes SHA256SUMS.

import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";

export function mergeMacManifests(docs) {
  if (docs.length === 0) return null;
  const base = { ...docs[0] };
  const byUrl = new Map();
  for (const doc of docs) {
    if (!doc || !Array.isArray(doc.files)) continue;
    for (const file of doc.files) {
      if (file?.url && !byUrl.has(file.url)) byUrl.set(file.url, file);
    }
    if (doc.releaseDate && (!base.releaseDate || doc.releaseDate > base.releaseDate)) {
      base.releaseDate = doc.releaseDate;
    }
  }
  const files = Array.from(byUrl.values()).sort((a, b) => String(a.url).localeCompare(String(b.url)));
  base.files = files;
  // Keep top-level path/sha512 pointing to a valid ZIP entry (prefer x64 for legacy electron-updater fallback, matching electron-builder multi-arch output).
  const preferred = files.find((f) => String(f.url).endsWith("-x64.zip")) || files.find((f) => String(f.url).endsWith(".zip")) || files[0];
  if (preferred) {
    base.path = preferred.url;
    base.sha512 = preferred.sha512;
  }
  return base;
}

export function mergeReleaseArtifacts(rawDir, outDir) {
  mkdirSync(outDir, { recursive: true });
  const macManifests = [];
  const entries = readdirSync(rawDir).sort();

  for (const entry of entries) {
    const full = path.join(rawDir, entry);
    if (!statSync(full).isDirectory()) continue;
    for (const file of readdirSync(full).sort()) {
      const src = path.join(full, file);
      if (!statSync(src).isFile()) continue;
      if (file === "latest-mac.yml") {
        macManifests.push(yaml.load(readFileSync(src, "utf8")));
      } else {
        copyFileSync(src, path.join(outDir, file));
      }
    }
  }

  if (macManifests.length > 0) {
    const merged = mergeMacManifests(macManifests);
    writeFileSync(path.join(outDir, "latest-mac.yml"), yaml.dump(merged, { lineWidth: -1 }), "utf8");
  }

  const outFiles = readdirSync(outDir)
    .filter((f) => f !== "SHA256SUMS" && statSync(path.join(outDir, f)).isFile())
    .sort();
  const sums = outFiles.map((f) => {
    const digest = createHash("sha256").update(readFileSync(path.join(outDir, f))).digest("hex");
    return `${digest}  ${f}`;
  });
  writeFileSync(path.join(outDir, "SHA256SUMS"), sums.join("\n") + "\n", "utf8");
  return { files: outFiles, mergedMacCount: macManifests.length };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const [rawDir, outDir] = process.argv.slice(2);
  if (!rawDir || !outDir) {
    console.error("Usage: node scripts/merge-release-artifacts.mjs <raw-dir> <out-dir>");
    process.exit(1);
  }
  const result = mergeReleaseArtifacts(rawDir, outDir);
  console.log(`[merge-release] Prepared ${result.files.length} files + SHA256SUMS (merged ${result.mergedMacCount} macOS manifest(s)).`);
}
