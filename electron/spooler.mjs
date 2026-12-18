// spooler.mjs — raw bytes to a printer installed on this computer (release
// 1.5.0, hardware slice 6): label printers (ZPL, TSPL), ticket printers (FGL)
// and receipt printers that only have an OS driver (USB on Windows, where the
// browser cannot claim a printer bound to its driver).
//
// The page builds every byte; this module is a pipe, like hardware.mjs.
//
//   spoolRaw({ printer, data }, { listPrinters, run, platform, tmp })
//     -> { ok, sent, error }      (the promise never rejects)
//
// Rules (hardware.md 8.3):
//   - the printer name must be EXACTLY one the OS lists at call time
//     (webContents.getPrintersAsync), never a free text;
//   - the process is started with execFile and an argument array, never a
//     shell string: "lp -d <name> -o raw <file>" on Linux and macOS, and on
//     Windows "powershell -NoProfile -NonInteractive -File <fixed script>
//     -Printer <name> -Path <file>", the script being a constant of this file
//     written next to the bytes;
//   - the bytes go through a temporary folder made with mkdtemp and removed
//     in finally; at most 512 kB per call;
//   - one job at a time per printer; 60 s at most.
// "sent" false when the spooler refused the job (nothing was queued); a
// timeout is "sent" true (unknown: the job may be in the queue).
import { execFile } from "node:child_process";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export const MAX_BYTES = 512 * 1024;
export const MAX_DATA_CHARS = 700000;
export const MAX_NAME = 200;
export const SPOOL_MS = 60000;

// Windows: WritePrinter through winspool.drv with the RAW data type, so the
// driver passes the bytes untouched. Fixed text; the printer name and the file
// path arrive as parameters, never inside the script.
export const WINDOWS_SCRIPT = [
  "param([Parameter(Mandatory=$true)][string]$Printer, [Parameter(Mandatory=$true)][string]$Path)",
  "$ErrorActionPreference = 'Stop'",
  "$src = @'",
  "using System; using System.Runtime.InteropServices;",
  "public static class CbzRaw {",
  "  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] public class DOCINFO { public string pDocName; public string pOutputFile; public string pDataType; }",
  "  [DllImport(\"winspool.drv\", CharSet=CharSet.Unicode, SetLastError=true)] public static extern bool OpenPrinter(string name, out IntPtr h, IntPtr d);",
  "  [DllImport(\"winspool.drv\", SetLastError=true)] public static extern bool ClosePrinter(IntPtr h);",
  "  [DllImport(\"winspool.drv\", CharSet=CharSet.Unicode, SetLastError=true)] public static extern int StartDocPrinter(IntPtr h, int level, DOCINFO di);",
  "  [DllImport(\"winspool.drv\", SetLastError=true)] public static extern bool EndDocPrinter(IntPtr h);",
  "  [DllImport(\"winspool.drv\", SetLastError=true)] public static extern bool StartPagePrinter(IntPtr h);",
  "  [DllImport(\"winspool.drv\", SetLastError=true)] public static extern bool EndPagePrinter(IntPtr h);",
  "  [DllImport(\"winspool.drv\", SetLastError=true)] public static extern bool WritePrinter(IntPtr h, byte[] b, int n, out int w);",
  "  public static int Send(string printer, byte[] bytes) {",
  "    IntPtr h; if (!OpenPrinter(printer, out h, IntPtr.Zero)) return 2;",
  "    try {",
  "      DOCINFO di = new DOCINFO(); di.pDocName = \"caisse.bzh\"; di.pDataType = \"RAW\";",
  "      if (StartDocPrinter(h, 1, di) == 0) return 3;",
  "      try { if (!StartPagePrinter(h)) return 4; int w; bool ok = WritePrinter(h, bytes, bytes.Length, out w); EndPagePrinter(h); return ok && w == bytes.Length ? 0 : 5; }",
  "      finally { EndDocPrinter(h); }",
  "    } finally { ClosePrinter(h); }",
  "  }",
  "}",
  "'@",
  "Add-Type -TypeDefinition $src",
  "$bytes = [System.IO.File]::ReadAllBytes($Path)",
  "exit [CbzRaw]::Send($Printer, $bytes)",
  "",
].join("\r\n");

export function cleanSpoolRequest(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  return {
    printer: typeof r.printer === "string" ? r.printer.slice(0, MAX_NAME + 1) : "",
    data: typeof r.data === "string" ? r.data : "",
  };
}

function defaultRun(file, args, timeoutMs) {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 64 * 1024 }, (err, stdout, stderr) => {
      if (!err) return resolve({ code: 0, killed: false, stderr: String(stderr || "").slice(0, 300) });
      resolve({ code: typeof err.code === "number" ? err.code : -1, killed: !!err.killed, stderr: String(stderr || err.message || "").slice(0, 300) });
    });
  });
}

const busy = new Set();

export async function spoolRaw(raw, opts = {}) {
  const refuse = (error) => ({ ok: false, sent: false, error });
  const req = cleanSpoolRequest(raw);
  if (!req.printer || req.printer.length > MAX_NAME || /[\u0000-\u001f]/.test(req.printer)) return refuse("bad_printer");
  if (req.data.length > MAX_DATA_CHARS || !/^[A-Za-z0-9+/]*={0,2}$/.test(req.data)) return refuse("too_large");
  const bytes = Buffer.from(req.data, "base64");
  if (!bytes.length) return refuse("empty");
  if (bytes.length > MAX_BYTES) return refuse("too_large");
  let names = [];
  try { names = ((await (opts.listPrinters ? opts.listPrinters() : [])) || []).map((p) => (p && typeof p.name === "string" ? p.name : "")); }
  catch { return refuse("no_printers"); }
  if (!names.includes(req.printer)) return refuse("unknown_printer");
  if (busy.has(req.printer)) return refuse("busy");
  busy.add(req.printer);
  const platform = opts.platform || process.platform;
  const run = opts.run || defaultRun;
  let dir = "";
  try {
    dir = await mkdtemp(path.join(opts.tmp || os.tmpdir(), "cbz-spool-"));
    const file = path.join(dir, "job.bin");
    await writeFile(file, bytes);
    let res;
    if (platform === "win32") {
      const script = path.join(dir, "raw.ps1");
      await writeFile(script, WINDOWS_SCRIPT);
      res = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, "-Printer", req.printer, "-Path", file], SPOOL_MS);
    } else {
      res = await run("lp", ["-d", req.printer, "-o", "raw", file], SPOOL_MS);
    }
    if (res.code === 0) return { ok: true, sent: true, error: "" };
    if (res.killed) return { ok: false, sent: true, error: "timeout" };
    return { ok: false, sent: false, error: "spool_refused" };
  } catch {
    return { ok: false, sent: false, error: "spool_error" };
  } finally {
    busy.delete(req.printer);
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
