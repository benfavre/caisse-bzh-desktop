import { app, BrowserWindow, ipcMain } from "electron";
import { LABEL_FORMATS, DEFAULT_LABEL_FORMAT } from "./labels.mjs";
import { fileURLToPath } from "node:url";

const page = new URL("./preferences.html", import.meta.url);
const preload = fileURLToPath(new URL("./preferences-preload.cjs", import.meta.url));

// This bridge belongs only to the local dialog, never to the till or sign-in page.
export function registerPreferences(parent, { snapshot, save, printers, navigate, print }) {
  let panel = null;
  const handle = (channel, action) => ipcMain.handle("preferences:" + channel, (event, ...args) => {
    if (!panel || event.sender !== panel.webContents || event.senderFrame !== event.sender.mainFrame ||
        event.senderFrame?.url !== page.href) throw new Error("Untrusted preferences request");
    return action(...args);
  });
  handle("read", () => ({ ...snapshot(), formats: LABEL_FORMATS, defaultFormat: DEFAULT_LABEL_FORMAT, version: app.getVersion(), mac: process.platform === "darwin" }));
  handle("save", save);
  handle("printers", async () => (await printers()).map(({ name, displayName, isDefault }) =>
    ({ name, label: displayName || name, isDefault })));
  handle("print", () => print(panel));
  handle("pdf", () => print(panel, true));
  handle("labelTest", (pattern, pdf) => {
    if (!["price", "grid"].includes(pattern)) throw new Error("Unknown label test");
    return print(panel, pdf === true, pattern);
  });
  handle("configure", (device) => {
    if (!["peripheriques", "tpe", "labels", "labelHardware"].includes(device)) throw new Error("Unknown device");
    panel.close();
    navigate(device);
  });

  return function open(section = "general") {
    if (panel) {
      panel.focus();
      panel.webContents.send("preferences:section", section);
      return;
    }
    panel = new BrowserWindow({
      parent, modal: true, show: false, width: 960, height: 700, minWidth: 700, minHeight: 490,
      title: "Réglages du poste", backgroundColor: "#f6f8fa", autoHideMenuBar: true,
      webPreferences: { preload, contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
    });
    panel.removeMenu();
    panel.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    panel.webContents.on("will-navigate", event => event.preventDefault());
    panel.on("closed", () => { panel = null; });
    panel.once("ready-to-show", () => {
      panel?.webContents.send("preferences:section", section);
      panel?.show();
    });
    panel.loadURL(page.href).catch(() => panel?.close());
  };
}
