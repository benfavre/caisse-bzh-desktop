import { app, BrowserWindow, ipcMain } from "electron";
import { LABEL_FORMATS, DEFAULT_LABEL_FORMAT } from "./labels.mjs";
import { normalizePreferencesSection } from "./printing.mjs";
import { fileURLToPath } from "node:url";

const page = new URL("./preferences.html", import.meta.url);
const preload = fileURLToPath(new URL("./preferences-preload.cjs", import.meta.url));

// This bridge belongs only to the local dialog, never to the till or sign-in page.
export function registerPreferences(parent, {
  snapshot,
  save,
  printers,
  navigate,
  print,
  reprintLast,
  probeNetworkPrinter,
  kickDrawer,
  listTargets,
  forgetTarget,
  systemStatus,
  checkUpdates,
  restartWorker,
  exportDiagnostics,
  exportConfig,
  importConfig,
}) {
  let panel = null;
  const handle = (channel, action) => ipcMain.handle("preferences:" + channel, (event, ...args) => {
    if (!panel || event.sender !== panel.webContents || event.senderFrame !== event.sender.mainFrame ||
        event.senderFrame?.url !== page.href) throw new Error("Untrusted preferences request");
    return action(...args);
  });
  handle("read", () => ({
    ...snapshot(),
    formats: LABEL_FORMATS,
    defaultFormat: DEFAULT_LABEL_FORMAT,
    version: app.getVersion(),
    mac: process.platform === "darwin",
  }));
  handle("save", save);
  handle("printers", async () => (await printers()).map(({ name, displayName, isDefault }) =>
    ({ name, label: displayName || name, isDefault })));
  handle("print", () => print(panel));
  handle("pdf", () => print(panel, true));
  handle("reprintLast", () => reprintLast ? reprintLast() : { ok: false, error: "Aucun ticket récent" });
  handle("labelTest", (pattern, pdf) => {
    if (!["price", "grid"].includes(pattern)) throw new Error("Unknown label test");
    return print(panel, pdf === true, pattern);
  });
  handle("configure", (device) => {
    if (!["peripheriques", "tpe", "labels", "labelHardware"].includes(device)) throw new Error("Unknown device");
    panel.close();
    navigate(device);
  });
  handle("probeNetworkPrinter", () => probeNetworkPrinter ? probeNetworkPrinter(panel) : { ok: false, error: "Non configuré" });
  handle("kickDrawer", () => kickDrawer ? kickDrawer(panel) : { ok: false, error: "Tiroir non configuré" });
  handle("targets", () => listTargets ? listTargets() : []);
  handle("forgetTarget", (id) => forgetTarget ? forgetTarget(String(id || "")) : false);
  handle("systemStatus", () => systemStatus ? systemStatus() : {});
  handle("checkUpdates", () => checkUpdates ? checkUpdates() : { ok: false });
  handle("restartWorker", () => restartWorker ? restartWorker() : { ok: false });
  handle("exportDiagnostics", () => exportDiagnostics ? exportDiagnostics(panel) : { canceled: true });
  handle("exportConfig", () => exportConfig ? exportConfig(panel) : { canceled: true });
  handle("importConfig", () => importConfig ? importConfig(panel) : { canceled: true });

  return function open(section = "general") {
    const targetSection = normalizePreferencesSection(section);
    if (panel) {
      panel.focus();
      panel.webContents.send("preferences:section", targetSection);
      return;
    }
    panel = new BrowserWindow({
      parent, modal: true, show: false, width: 1000, height: 740, minWidth: 740, minHeight: 520,
      title: "Réglages du poste", backgroundColor: "#f6f8fa", autoHideMenuBar: true,
      webPreferences: { preload, contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
    });
    panel.removeMenu();
    panel.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    panel.webContents.on("will-navigate", event => event.preventDefault());
    panel.on("closed", () => { panel = null; });
    panel.once("ready-to-show", () => {
      panel?.webContents.send("preferences:section", targetSection);
      panel?.show();
    });
    panel.loadURL(page.href).catch(() => panel?.close());
  };
}
