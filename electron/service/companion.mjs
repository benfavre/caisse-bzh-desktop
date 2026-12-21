import { BrowserWindow, ipcMain } from "electron";
import { fileURLToPath } from "node:url";
import { discover } from "./network.mjs";
import { connectStation } from "./station.mjs";

const joinFile = new URL("./join.html", import.meta.url);
let window, station, connecting = false;
function trusted(event) {
  return window && !station && event.sender === window.webContents && event.senderFrame === event.sender.mainFrame &&
    event.senderFrame.url === joinFile.href;
}

ipcMain.handle("service:discover", event => trusted(event) ? discover() : []);
ipcMain.handle("service:join", async (event, data) => {
  if (!trusted(event) || connecting) return false;
  connecting = true;
  try {
    const next = await connectStation(data);
    if (!trusted(event)) { next.close(); return false; }
    station = next;
    await window.loadURL(station.url);
    return true;
  } catch {
    station?.close();
    station = null;
    return false;
  } finally { connecting = false; }
});
export const stationActive = () => !!window;
export function closeStation() { window?.destroy(); }

export function joinService(parent) {
  if (window) return window.focus();
  const panel = window = new BrowserWindow({
    parent, width: 1060, height: 760, minWidth: 420, minHeight: 420,
    webPreferences: { partition: "join-" + Date.now(), contextIsolation: true, sandbox: true,
      nodeIntegration: false, preload: fileURLToPath(new URL("./join-preload.cjs", import.meta.url)) },
  });
  const session = panel.webContents.session;
  const camera = (contents, permission) => contents === panel.webContents && !station &&
    contents.getURL() === joinFile.href && permission === "media";
  session.setPermissionCheckHandler(camera);
  session.setPermissionRequestHandler((contents, permission, respond, details) =>
    respond(camera(contents, permission) && details.mediaTypes?.every(type => type === "video") === true));
  panel.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  panel.webContents.on("will-navigate", event => event.preventDefault());
  panel.setMenu(null);
  panel.on("closed", () => { station?.close(); station = window = null; });
  void panel.loadFile(fileURLToPath(joinFile)).catch(() => panel.destroy());
}
