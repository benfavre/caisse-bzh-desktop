// Standalone, sample-only preview. No register profile, native worker, update
// feed, credentials, hardware requests or merchant bridge.
import { app, BrowserWindow, dialog, screen } from "electron";
import { existsSync, readFileSync, renameSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { sampleService } from "../electron/service/board.mjs";
import { serviceConfig, startService } from "../electron/service/hub.mjs";

const profile = join(app.getPath("appData"), "Caisse-Service-Demo");
mkdirSync(profile, { recursive: true });
app.setPath("userData", profile);
const file = join(profile, "formation.json");
if (!app.requestSingleInstanceLock()) app.exit(0);
else app.whenReady().then(async () => {
  const hub = await startService({
    boot: sampleService, config: serviceConfig(),
    saved: existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null,
    persist: next => {
      writeFileSync(file + ".tmp", JSON.stringify(next), { mode: 0o600, flush: true });
      renameSync(file + ".tmp", file);
    },
  });
  app.on("before-quit", hub.stop);
  const area = screen.getPrimaryDisplay().workArea;
  const width = Math.floor(area.width / 2);
  function open(partition, title, x, url) {
    const panel = new BrowserWindow({
      title, x, y: area.y, width, height: area.height, minWidth: 360, minHeight: 420,
      webPreferences: { partition, sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    panel.setMenu(null);
    panel.on("page-title-updated", event => event.preventDefault());
    panel.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    panel.webContents.on("will-navigate", event => event.preventDefault());
    panel.loadURL(url).catch(() => app.quit());
    return panel;
  }
  const guest = hub.inviteCompanion(hub.localOrigin);
  const owner = open("host", "Caisse principale · Formation", area.x, hub.ownerUrl);
  owner.on("closed", () => app.quit());
  open("tablet", "Tablette · Formation", area.x + width, guest);
}).catch(() => {
  dialog.showErrorBox("Service partagé", "Vérifiez le dossier de formation et la configuration HTTPS.");
  app.exit(1);
});
