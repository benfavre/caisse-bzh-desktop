#!/usr/bin/env node
// build-web.mjs - Builds the zero-server-state Browser Web Worker PRISM bundle
// for https://app.caisse.bzh/ into ./web-dist/ using the exact same UI shell
// (electron/aot-app.html, aot-app.css, aot-renderer.js, aot-frames.mjs) as
// the Pure AOT desktop application.

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "web-dist");

export function findBextRoot(env = process.env, baseDir = root) {
  const candidates = [
    env?.BEXT_ROOT,
    path.resolve(baseDir, "../bext-publish-infra"),
    path.resolve(baseDir, "../bext-caisse-parity"),
    path.resolve(baseDir, "../bext-caisse"),
    path.resolve(baseDir, "../bext"),
  ].filter(Boolean);
  for (const c of candidates) {
    if (
      existsSync(path.join(c, "tools/prism-native-adapter/server/prism/go/build.ts")) &&
      existsSync(path.join(c, "sites/pos-inklura-prism"))
    ) {
      return c;
    }
  }
  throw new Error("BEXT_ROOT not found. Set BEXT_ROOT to a benfavre/bext checkout.");
}

export function hasExportWebAppSupport(bextRoot) {
  return (
    existsSync(path.join(bextRoot, "tools/prism-native-adapter/server/prism/go/web-app.ts")) &&
    existsSync(path.join(bextRoot, "tools/prism-native-adapter/server/prism/go/cli.ts"))
  );
}

export function buildExportWebAppArgs({ siteDir, outDir: targetOutDir }) {
  return [
    "server/prism/go/cli.ts",
    siteDir,
    "export-web-app",
    "--source-register",
    "--merchant",
    "--output",
    targetOutDir,
    "--json",
  ];
}

function sha256File(filePath) {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

function readGitHeadCommit(repoDir) {
  try {
    const sha = execFileSync("git", ["-C", repoDir, "rev-parse", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return /^[0-9a-f]{40}$/i.test(sha) ? sha : null;
  } catch {
    return null;
  }
}

export function createBuildProvenance({ bextCommit, desktopCommit, outDir: targetOutDir, builtAt = new Date().toISOString() }) {
  return {
    bextCommit: bextCommit || null,
    desktopCommit: desktopCommit || null,
    caisseJsonSha256: sha256File(path.join(targetOutDir, "caisse.json")),
    workerSha256: sha256File(path.join(targetOutDir, "prism-web-worker.js")),
    bridgeSha256: sha256File(path.join(targetOutDir, "web-bridge.js")),
    builtAt,
  };
}

function main() {
  // Shell-only rebuilds can reuse an already validated PRISM worker release.
  // Always run the same worker smoke test and re-hash all shell assets.
  const assets = process.argv.find((arg) => arg.startsWith("--worker-assets="))?.slice("--worker-assets=".length);
  const bextRoot = assets ? root : findBextRoot(process.env, root);
  const adapterDir = path.join(bextRoot, "tools/prism-native-adapter");
  const siteDir = path.join(bextRoot, "sites/pos-inklura-prism");
  const bunBin = process.platform === "win32" ? "bun.exe" : "bun";

  if (assets && (path.resolve(assets) === outDir || path.resolve(assets).startsWith(outDir + path.sep))) {
    throw Error("Worker input must be outside web-dist");
  }
  rmSync(outDir, { recursive: true, force: true });

  const useFirstClassWebAppExport = !assets && hasExportWebAppSupport(bextRoot);
  if (!useFirstClassWebAppExport) {
    mkdirSync(outDir, { recursive: true });
  }

  // 1. Export PRISM register engine + worker protocol + fonts + caisse.json via Bun
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "caisse-web-build-"));
  try {
    const smokeScript = `
// Smoke-test the minified browser worker in-process using a minimal self mock
const workerCode = readFileSync(join(outDir, 'prism-web-worker.js'), 'utf8');
const replies: any[] = [];
const mockSelf: any = {
  postMessage(m: any) { replies.push(m); },
  onmessage: null,
};
const fn = new Function('self', workerCode);
fn(mockSelf);
mockSelf.onmessage({ data: { id: 1, msg: JSON.stringify({ op: 'viewport', width: 1280, dark: false }) } });
mockSelf.onmessage({ data: { id: 2, msg: JSON.stringify({ op: 'event', event: { tab: 0, trainingTools: true } }) } });
mockSelf.onmessage({ data: { id: 3, msg: JSON.stringify({ op: 'close' }) } });
const r1 = JSON.parse(replies.find((x) => x.id === 1)?.out || '{}');
const r2 = JSON.parse(replies.find((x) => x.id === 2)?.out || '{}');
const r3 = JSON.parse(replies.find((x) => x.id === 3)?.out || '{}');
if (!r1.ready || !Array.isArray(r2.tree) || !r3.closed) {
  throw new Error('Browser worker smoke test failed: ' + JSON.stringify({ r1, treeOk: Array.isArray(r2.tree), r3 }));
}
console.log(JSON.stringify({ ok: true, screen: r2.screen, treeTag: r2.tree[0] }));
`;

    let smoke;
    if (useFirstClassWebAppExport) {
      console.log("[build:web] Delegating PRISM Browser Web Worker export to cli.ts export-web-app...");
      const cliArgs = buildExportWebAppArgs({ siteDir, outDir });
      execFileSync(bunBin, cliArgs, {
        cwd: adapterDir,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "inherit"],
        maxBuffer: 16 * 1024 * 1024,
      });
      mkdirSync(outDir, { recursive: true });
      for (const fontName of ["register-body.ttf", "register-heading.ttf", "register-mono.ttf"]) {
        const flatPath = path.join(outDir, fontName);
        const nestedPath = path.join(outDir, "fonts", fontName);
        if (!existsSync(flatPath) && existsSync(nestedPath)) {
          copyFileSync(nestedPath, flatPath);
        }
      }
      const smokeOnlyFile = path.join(tmpDir, "smoke-web-worker.ts");
      writeFileSync(
        smokeOnlyFile,
        `import { readFileSync } from 'node:fs';\nimport { join } from 'node:path';\nconst outDir = process.argv[2];\n` + smokeScript,
        "utf8"
      );
      const smokeOut = execFileSync(bunBin, [smokeOnlyFile, outDir], {
        cwd: root,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "inherit"],
        maxBuffer: 16 * 1024 * 1024,
      });
      smoke = JSON.parse(smokeOut.trim().split("\n").pop() || "{}");
    } else {
      const genScript = path.join(tmpDir, "gen-web-worker.ts");
      const generate = `import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { build } from ${JSON.stringify(path.join(adapterDir, "server/prism/go/build.ts"))};
import { worker } from ${JSON.stringify(path.join(adapterDir, "server/prism/go/aot/perry/index.ts"))};

const site = resolve(process.argv[2]);
const outDir = resolve(process.argv[3]);
const tmpDir = resolve(process.argv[4]);
const perryDir = ${JSON.stringify(path.join(adapterDir, "server/prism/go/aot/perry"))};

const project = await build(site, 'android', false, false, true);
const { js, rules, ...metadata } = project.bundle;
const concertPath = join(site, 'public/islands/hw-concert.js');
const concert = metadata.id === 'caisse' && existsSync(concertPath) ? readFileSync(concertPath, 'utf8') : '';
const hardware = concert
  ? '\\n;globalThis.__prismConcert=(()=>{const window:any={};\\n' + concert + '\\nreturn window.caisseHWConcert})();\\n'
  : '';
const workerProto = readFileSync(join(perryDir, 'worker.ts.in'), 'utf8');
const webIo = \`
self.onmessage = (ev: any) => {
  const data = ev && ev.data ? ev.data : {};
  try {
    const raw = typeof data.msg === 'string' ? data.msg : JSON.stringify(data.msg);
    const out = reply(raw);
    self.postMessage({ id: data.id, out });
  } catch (err: any) {
    self.postMessage({ id: data.id, out: JSON.stringify({ error: 'action', detail: String(err?.message || err) }) });
  }
};
self.postMessage({ booted: true });
\`;

const entryPath = join(tmpDir, 'prism-web-worker.ts');
writeFileSync(entryPath, worker(project.bundle).source + hardware + workerProto + webIo, 'utf8');

const buildRes = await Bun.build({
  entrypoints: [entryPath],
  outdir: outDir,
  target: 'browser',
  format: 'iife',
  minify: true,
  naming: 'prism-web-worker.js',
});
if (!buildRes.success) {
  console.error(buildRes.logs);
  process.exit(1);
}

if (metadata.id === 'caisse' && project.info.webCss) {
  for (const [family, file] of [
    ['Unbounded', 'heading'],
    ['Instrument Sans', 'body'],
    ['JetBrains Mono', 'mono'],
  ] as const) {
    const marker = '@font-face{font-family:"' + family + '";src:url(data:font/ttf;base64,';
    const data = project.info.webCss.split(marker)[1]?.split(')')[0];
    if (!data) continue;
    writeFileSync(join(outDir, 'register-' + file + '.ttf'), Buffer.from(data, 'base64'));
  }
}

writeFileSync(
  join(outDir, 'caisse.json'),
  JSON.stringify({ ...metadata, ...(rules ? { rules: [] } : {}), nativeAbi: 1, merchant: true })
);

`;
      if (assets) {
        for (const name of ["prism-web-worker.js", "caisse.json", "register-body.ttf", "register-heading.ttf", "register-mono.ttf"]) {
          copyFileSync(path.join(assets, name), path.join(outDir, name));
        }
      }
      writeFileSync(
        genScript,
        (assets
          ? `import { readFileSync } from 'node:fs';\nimport { join } from 'node:path';\nconst outDir = process.argv[3];\n`
          : generate) + smokeScript,
        "utf8"
      );

      console.log("[build:web] Compiling PRISM Browser Web Worker and assets...");
      const smokeOut = execFileSync(bunBin, [genScript, siteDir, outDir, tmpDir], {
        cwd: assets ? root : adapterDir,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "inherit"],
        maxBuffer: 16 * 1024 * 1024,
      });
      smoke = JSON.parse(smokeOut.trim().split("\n").pop() || "{}");
    }

    // 2. Bundle web/web-bridge.mjs (including electron/aot-frames.mjs) as classic browser script
    execFileSync(
      bunBin,
      [
        "build",
        path.join(root, "web/web-bridge.mjs"),
        "--outfile",
        path.join(outDir, "web-bridge.js"),
        "--target=browser",
        "--format=iife",
        "--minify",
      ],
      { cwd: root, stdio: "inherit" }
    );

    // 3. Emit web-dist/index.html, aot-app.css, app.js, icon.png, sw.js, manifest.webmanifest
    const html = readFileSync(path.join(root, "electron/aot-app.html"), "utf8")
      .replace(
        /<meta http-equiv="Content-Security-Policy"[^>]*>/,
        `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; connect-src 'self'; script-src 'self'; worker-src 'self'; frame-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; manifest-src 'self';">\n  <link rel="icon" href="./icon.png" sizes="any">\n  <link rel="apple-touch-icon" href="./icon.png">\n  <link rel="manifest" href="./manifest.webmanifest">`
      )
      .replace("Moteur natif AOT · Démarrage instantané", "Moteur PRISM · Démarrage instantané")
      .replace('<script src="./vendor/prism-runtime/prism-dom-style.js"></script>', '<script src="./prism-dom-style.js"></script>')
      .replace('<script src="./vendor/publication.js"></script>', "")
      .replace('<script src="./aot-renderer.js"></script>', '<script src="./web-bridge.js"></script>\n  <script type="module" src="./app.js"></script>');
    // The existing Bun relay injects both items (and a development nonce).
    // Standalone builds must load the same bridge exactly once.
    const page = process.argv.includes("--relay-injects-bridge")
      ? html.replace(" connect-src 'self';", "").replace('<script src="./web-bridge.js"></script>\n  ', "")
      : html;
    writeFileSync(path.join(outDir, "index.html"), page, "utf8");

    const css = readFileSync(path.join(root, "electron/aot-app.css"), "utf8").replaceAll("aot-asset://", "./");
    writeFileSync(path.join(outDir, "aot-app.css"), css, "utf8");

    copyFileSync(path.join(root, "electron/vendor/prism-runtime/prism-dom-style.js"), path.join(outDir, "prism-dom-style.js"));
    // Bundle the exact same locally packaged publication screen as Electron.
    writeFileSync(path.join(outDir, "app.js"), readFileSync(path.join(root, "electron/vendor/publication.js"), "utf8") + "\n" +
      readFileSync(path.join(root, "electron/aot-renderer.js"), "utf8"));
    copyFileSync(path.join(root, "build/icon.png"), path.join(outDir, "icon.png"));
    copyFileSync(path.join(root, "web/manifest.webmanifest"), path.join(outDir, "manifest.webmanifest"));

    const shell = createHash("sha256");
    for (const name of [
      "index.html",
      "prism-dom-style.js",
      "app.js",
      "web-bridge.js",
      "prism-web-worker.js",
      "aot-app.css",
      "caisse.json",
      "manifest.webmanifest",
      "icon.png",
      "register-body.ttf",
      "register-heading.ttf",
      "register-mono.ttf",
    ]) {
      shell.update(readFileSync(path.join(outDir, name)));
    }
    const sw = readFileSync(path.join(root, "web/sw.js"), "utf8")
      .replace("caisse-prism-web-v2.0.2", "caisse-prism-web-" + shell.digest("hex").slice(0, 16));
    writeFileSync(path.join(outDir, "sw.js"), sw);

    // 4. Stamp build-provenance.json
    const provenance = createBuildProvenance({
      bextCommit: assets ? null : readGitHeadCommit(bextRoot),
      desktopCommit: readGitHeadCommit(root),
      outDir,
    });
    writeFileSync(path.join(outDir, "build-provenance.json"), JSON.stringify(provenance, null, 2) + "\n", "utf8");

    const workerKb = (statSync(path.join(outDir, "prism-web-worker.js")).size / 1024).toFixed(1);
    const bridgeKb = (statSync(path.join(outDir, "web-bridge.js")).size / 1024).toFixed(1);
    console.log(
      `[build:web] OK: web-dist/ ready (prism-web-worker.js=${workerKb} KB, web-bridge.js=${bridgeKb} KB, ` +
      `export=${useFirstClassWebAppExport ? "cli:export-web-app" : assets ? "worker-assets" : "inline"}, ` +
      `smoke=${smoke.ok}, screen=${smoke.screen})`
    );
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

const isMain = Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main();
}
