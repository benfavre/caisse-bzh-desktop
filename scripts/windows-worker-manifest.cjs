// electron-builder signs extraResources during copying. Record the signed
// worker's bytes in the packaged manifest, leaving the compiler output intact.
const { createHash } = require("node:crypto");
const { readFile, writeFile, rename } = require("node:fs/promises");
const { join } = require("node:path");

module.exports = async ({ appOutDir, electronPlatformName }) => {
  if (electronPlatformName !== "win32") return;
  const dir = join(appOutDir, "resources", "aot");
  const file = join(dir, "manifest.json");
  const manifest = JSON.parse(await readFile(file, "utf8"));
  if (manifest.worker !== "prism-worker.exe") throw new Error("Unexpected Windows PRISM worker.");
  const worker = await readFile(join(dir, manifest.worker));
  manifest.workerBytes = worker.length;
  manifest.workerSha256 = createHash("sha256").update(worker).digest("hex");
  // An extra resource can be a hard link to the original build input.
  await writeFile(file + ".signed", JSON.stringify(manifest, null, 2) + "\n", { flag: "wx" });
  await rename(file + ".signed", file);
};
