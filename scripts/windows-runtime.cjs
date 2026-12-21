// Ship the Microsoft x64 redistributable DLLs next to the Perry executable.
// Copy after signing extraResources so the Microsoft signatures stay intact.
const { execFileSync } = require("node:child_process");
const { existsSync, readdirSync } = require("node:fs");
const { copyFile, readFile } = require("node:fs/promises");
const { join } = require("node:path");

const names = ["vcruntime140.dll", "vcruntime140_1.dll"];
function runtimeDir() {
  if (process.env.WINDOWS_CRT_DIR) return process.env.WINDOWS_CRT_DIR;
  if (process.platform === "win32") {
    const vswhere = join(process.env["ProgramFiles(x86)"], "Microsoft Visual Studio", "Installer", "vswhere.exe");
    const vs = execFileSync(vswhere, ["-latest", "-products", "*", "-requires",
      "Microsoft.VisualStudio.Component.VC.Tools.x86.x64", "-property", "installationPath"], { encoding: "utf8" }).trim();
    if (vs) {
      const root = join(vs, "VC", "Redist", "MSVC");
      const versions = readdirSync(root).filter(v => /^14[.][0-9.]+$/.test(v))
        .sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
      for (const version of versions) {
        const x64 = join(root, version, "x64");
        if (!existsSync(x64)) continue;
        for (const crt of readdirSync(x64).filter(v => /^Microsoft[.]VC14[0-9][.]CRT$/i.test(v))) {
          const dir = join(x64, crt);
          if (names.every(name => existsSync(join(dir, name)))) return dir;
        }
      }
    }
  }
  throw Error("Set WINDOWS_CRT_DIR to the Visual C++ x64 redistributable CRT directory.");
}

module.exports = async function bundleRuntime({ electronPlatformName, appOutDir }) {
  if (electronPlatformName !== "win32") return;
  const dir = runtimeDir();
  const target = join(appOutDir, "resources", "aot");
  for (const name of names) {
    const path = join(dir, name);
    const bytes = await readFile(path);
    const pe = bytes.length >= 64 ? bytes.readUInt32LE(60) : 0;
    if (!pe || pe + 6 > bytes.length || bytes.readUInt32LE(pe) !== 0x4550 || bytes.readUInt16LE(pe + 4) !== 0x8664)
      throw Error("Expected Microsoft x64 runtime: " + name);
    await copyFile(path, join(target, name));
  }
};
