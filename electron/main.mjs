import { receiptHtml, printOutcome } from "./receipt.mjs";
// main.mjs — caisse.bzh desktop v2.0 (Pure AOT):
// Runs the compiled Perry AOT native worker (prism-worker / prism-worker.exe)
// in an isolated child process paired with a local PRISM frame renderer,
// native ESC/POS & label printing, LAN Concert TPE, encrypted safeStorage
// merchant vault, P-256 offline journal, and Manage Remote Support cursor.
// Zero remote https://caisse.bzh web pages are loaded in the Electron window.

import { app, BrowserWindow, Menu, Notification, Tray, clipboard, desktopCapturer, dialog, ipcMain, nativeImage, nativeTheme, net, powerMonitor, powerSaveBlocker, protocol, safeStorage, screen, shell } from "electron";
import path from "node:path";
import os from "node:os";
import { existsSync } from "node:fs";
import { readFile, writeFile, unlink, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import electronUpdater from "electron-updater";
import { APP_ORIGIN, externalUrl } from "./security.mjs";
import { exchange as hwExchange, TargetStore, portUse, isPrivateIPv4, allowedPort } from "./hardware.mjs";
import { spoolRaw } from "./spooler.mjs";
import { UpdateController, registerAllowsUpdate, nightlyInstallDue, isNewerVersion } from "./updater.mjs";
import { manualCheck, updateCheckItem, updateStatus } from "./update-menu.mjs";
import {
  loadSettings,
  saveSettings,
  printOptions,
  printProfile,
  changePrintProfile,
  demoPdfOptions,
  visibleBounds,
  autostartDesktopEntry,
  DEFAULT_SETTINGS,
  THEMES,
  AUTO_PRINT_MODES,
  IDLE_LOCK_OPTIONS,
  TILL_START_PAGES,
  cashDrawerKickBase64,
  exportableSettings,
  importableSettings,
} from "./printing.mjs";
import { PrintQueue } from "./print-queue.mjs";
import { joinService, closeStation, stationActive } from "./service/companion.mjs";
import { healthLine } from "./service/health.mjs";
import { windowsStorageReady } from "./windows-storage.mjs";
import { registerService } from "./service/register.mjs";
import { serviceConfig } from "./service/hub.mjs";
import { WebOrderWatcher } from "./web-orders.mjs";
import { thermalReceipt } from "./thermal.mjs";
import { completedSale, extractCustomerDisplayState } from "./customer-display.mjs";
import { createLogger } from "./log.mjs";
import { desktopDistribution } from "./distribution.mjs";
import { changeLabelSetting, DEFAULT_LABEL_FORMAT, LABEL_FORMATS, labelOptions, labelPdfOptions } from "./labels.mjs";
import { registerPreferences } from "./preferences.mjs";
import { createJournal } from "./journal.mjs";
import { resolveAotDir, AotWorkerHost, isMerchantFrame } from "./aot-worker.mjs";
import { MerchantBridge, shopScopeFromLink } from "./merchant-bridge.mjs";
import { DesktopRemoteSupport } from "./remote-support.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const ALLOWED_AOT_ASSETS = new Set(["register-heading.ttf", "register-body.ttf", "register-mono.ttf"]);

protocol.registerSchemesAsPrivileged([
  { scheme: "aot-asset", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
]);

let win = null;
let customerWin = null;
let tray = null;
let controller = null;
let checkFromMenu;
let openPreferences;
let approveTarget = async () => false;
let settings = { ...DEFAULT_SETTINGS };
let settingsFile = "";
let awakeId = null;
let boundsTimer = null;
let writes = Promise.resolve();
let log = { info() {}, warn() {}, error() {}, debug() {}, file: "" };
let distribution = desktopDistribution({ platform: process.platform, windowsStore: process.windowsStore, appImage: !!process.env.APPIMAGE });
let aotPaths = null;
let aotWorker = null;
let merchant = null;
let remoteSupport = null;
let journal = null;
let targets = null;
let currentFrame = null;
let currentTheme = "light";
function lastReceipt() {
  const doc = merchant?.lastSealedPrint;
  return merchant?.active() && doc?.shopId === merchant.session.shop ? doc : null;
}
let lastSaleSummary = null;
let idleLockTriggered = false;
let workerRecovering = false;
let webOrders;

if (process.platform === "win32" && !process.windowsStore) app.setAppUserModelId("bzh.caisse.desktop");

const primary = app.requestSingleInstanceLock();
if (!primary) app.quit();
app.on("second-instance", () => {
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
});

function trustedRenderer(event) {
  if (event.sender !== win?.webContents || event.senderFrame !== event.sender.mainFrame) {
    throw new Error("Untrusted caller");
  }
}

function update(patch) {
  writes = writes.catch(() => {}).then(async () => {
    const next = typeof patch === "function" ? patch(settings) : patch;
    settings = await saveSettings(settingsFile, { ...settings, ...next });
    return settings;
  });
  return writes;
}

function focusTill() {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function sendToast(msg) {
  if (win && !win.isDestroyed()) win.webContents.send("aot:toast", String(msg || ""));
}

function openHostModal(name) {
  if (name === "pin") { service?.close(); closeStation(); }
  if (win && !win.isDestroyed()) win.webContents.send("aot:modal", String(name || ""));
}

const CHANGELOG_URL = APP_ORIGIN + "/nouveautes/application-de-bureau";
const shown = new Set();
function notify(title, body, onClick, { force = false } = {}) {
  try {
    if (!force && !settings.notifications) return;
    if (!Notification.isSupported()) return;
    const n = new Notification({ title, body, silent: true });
    shown.add(n);
    n.on("click", () => { shown.delete(n); onClick?.(); });
    n.on("close", () => shown.delete(n));
    n.show();
  } catch {}
}

function resolvedTheme() {
  if (settings.theme === "dark") return "dark";
  if (settings.theme === "system") return nativeTheme.shouldUseDarkColors ? "dark" : "light";
  return "light";
}

function rendererPrefsSnapshot() {
  return {
    kiosk: !!settings.kiosk,
    kioskTouchEscape: settings.kioskTouchEscape !== false,
    scanner: settings.scanner,
    audio: settings.audio,
    theme: resolvedTheme(),
  };
}

function pushPrefsToRenderer() {
  if (win && !win.isDestroyed()) win.webContents.send("aot:prefs", rendererPrefsSnapshot());
}

function applyTheme() {
  const next = resolvedTheme();
  if (currentTheme !== next) {
    currentTheme = next;
    if (win && !win.isDestroyed()) win.webContents.send("aot:theme", next);
  }
  pushCustomerDisplay();
}

function startPageTabAct(startPage) {
  if (startPage === "ventes") return "tab:floor";
  if (startPage === "catalogue") return "tab:catalog";
  if (startPage === "clients") return "tab:clients";
  if (startPage === "stats") return "tab:stats";
  return null;
}

async function pushCustomerDisplay() {
  if (!customerWin || customerWin.isDestroyed()) return;
  const m = merchant?.statusSummary() || {};
  const frame = currentFrame;
  // Live registers omit the replayable checkpoint. Ask the same worker for
  // its current ticket amount without forwarding merchant data to the display.
  const liveTotalCents = m.active && frame && !frame.checkpoint && aotWorker?.started
    ? await aotWorker.trainingCents().catch(() => 0) : 0;
  if (frame !== currentFrame || !customerWin || customerWin.isDestroyed() ||
      m.shopId !== merchant?.statusSummary()?.shopId) return;
  const payload = extractCustomerDisplayState(frame, {
    liveTotalCents,
    shopName: m.active ? (m.shopName || m.shopId || "caisse.bzh") : "caisse.bzh",
    theme: currentTheme,
    lastSale: lastSaleSummary?.receipt === lastReceipt() ? lastSaleSummary : null,
  });
  customerWin.webContents.send("cd:update", payload);
}

function syncCustomerDisplay() {
  const cfg = settings.customerDisplay || { enabled: false, displayIndex: 1 };
  if (!cfg.enabled) {
    if (customerWin && !customerWin.isDestroyed()) customerWin.close();
    customerWin = null;
    return;
  }
  const displays = screen.getAllDisplays();
  const idx = Math.min(Math.max(0, Number(cfg.displayIndex || 0)), Math.max(0, displays.length - 1));
  const targetDisplay = displays[idx] || screen.getPrimaryDisplay();
  const isSecondary = displays.length > 1 && targetDisplay.id !== screen.getPrimaryDisplay().id;
  if (customerWin && !customerWin.isDestroyed()) {
    if (isSecondary) {
      customerWin.setBounds(targetDisplay.bounds);
      customerWin.setFullScreen(true);
    }
    pushCustomerDisplay();
    return;
  }
  customerWin = new BrowserWindow({
    x: isSecondary ? targetDisplay.bounds.x : undefined,
    y: isSecondary ? targetDisplay.bounds.y : undefined,
    width: isSecondary ? targetDisplay.bounds.width : 820,
    height: isSecondary ? targetDisplay.bounds.height : 540,
    fullscreen: isSecondary,
    autoHideMenuBar: true,
    title: "Afficheur client · caisse.bzh",
    backgroundColor: currentTheme === "dark" ? "#0f171c" : "#fbf7ee",
    webPreferences: {
      preload: path.join(here, "customer-display-preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  customerWin.removeMenu();
  customerWin.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  customerWin.webContents.on("will-navigate", (e) => e.preventDefault());
  customerWin.webContents.once("did-finish-load", () => pushCustomerDisplay());
  customerWin.on("closed", () => { customerWin = null; });
  customerWin.loadFile(path.join(here, "customer-display.html")).catch(() => customerWin?.close());
}

function syncTray() {
  if (!settings.trayEnabled) {
    if (tray) { tray.destroy(); tray = null; }
    return;
  }
  if (!tray) {
    try {
      const iconPath = path.join(here, "..", "build", "icon.png");
      if (!existsSync(iconPath)) return;
      const img = nativeImage.createFromPath(iconPath).resize({ width: 18, height: 18 });
      tray = new Tray(img);
      tray.setToolTip("caisse.bzh");
      tray.on("click", () => focusTill());
    } catch (e) {
      log.warn("tray init", e);
      return;
    }
  }
  const m = merchant?.statusSummary() || { active: false };
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "Afficher la caisse", click: () => focusTill() },
    { label: "Réglages du poste…", click: () => { focusTill(); openPreferences?.("general"); } },
    { type: "separator" },
    { label: "Réimprimer le dernier ticket", enabled: !!lastReceipt(), click: () => printSealedReceipt(lastReceipt(), { auto: false }) },
    { label: "Ouvrir le tiroir-caisse", enabled: !!settings.cashDrawer?.enabled, click: () => openCashDrawer() },
    ...(m.active ? [{ label: "Synchroniser maintenant", click: () => { merchant.flushOfflineQueue(true).catch(() => {}); } }] : []),
    { type: "separator" },
    { label: "Quitter caisse.bzh", click: () => app.quit() },
  ]));
}

let serviceWindow, service, startingService = false;

async function openSharedService() {
  if (serviceWindow && !serviceWindow.isDestroyed()) { serviceWindow.focus(); return; }
  if (startingService) return;
  startingService = true;
  try {
    const config = serviceConfig();
    service = await registerService({
      merchant, config, online: () => net.isOnline(), printerStatus: () => activePrintQueue()?.status(),
      ended: () => {
        service = null;
        if (serviceWindow && !serviceWindow.isDestroyed()) serviceWindow.destroy();
        serviceWindow = null;
      },
      refresh: async boot => {
        const tpeConfig = merchant.loadTpeConfig();
        await aotWorker.dispatch({ merchantRefresh: boot, tpeConfig,
          tpeEnabled: !!tpeConfig.enabled && !!tpeConfig.host, printerConfig: printerConfigSnapshot() });
      },
    });
    if (!service.valid()) {
      service.close();
      service = null;
      throw Error("Session expirée");
    }
    const panel = serviceWindow = new BrowserWindow({
      parent: win, width: 1100, height: 780, minWidth: 480, minHeight: 420,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, partition: "service-" + Date.now() },
    });
    panel.setMenu(null);
    panel.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    panel.webContents.on("will-navigate", event => event.preventDefault());
    panel.on("closed", () => { if (serviceWindow === panel) service?.close(); });
    await panel.loadURL(service.ownerUrl);
  } catch {
    service?.close();
    sendToast("Service partagé indisponible. Vérifiez le coffre, le catalogue et la configuration HTTPS.");
  } finally { startingService = false; }
}

function canInstall() {
  if (service || startingService || stationActive() || activePrintQueue()?.running) return false;
  if (!win || win.isDestroyed() || win.webContents.isCrashed()) return false;
  return registerAllowsUpdate(currentFrame, merchant?.statusSummary(), aotWorker, remoteSupport?.active);
}

function applyKeepAwake() {
  if (settings.keepAwake && awakeId === null) awakeId = powerSaveBlocker.start("prevent-display-sleep");
  if (!settings.keepAwake && awakeId !== null) {
    powerSaveBlocker.stop(awakeId);
    awakeId = null;
  }
}

const autostartFile = () => path.join(app.getPath("appData"), "autostart", "caisse-bzh.desktop");
async function applyAutostart() {
  if (!app.isPackaged || distribution.store) return;
  try {
    if (process.platform === "linux") {
      if (settings.autostart && process.env.APPIMAGE) {
        await mkdir(path.dirname(autostartFile()), { recursive: true });
        await writeFile(autostartFile(), autostartDesktopEntry(process.env.APPIMAGE));
      } else await unlink(autostartFile()).catch(() => {});
    } else {
      app.setLoginItemSettings({ openAtLogin: settings.autostart });
    }
  } catch (e) {
    log.warn("autostart", e);
  }
}
const autostartSupported = () => distribution.autostartSupported;

async function printersList() {
  return win && !win.isDestroyed() ? await win.webContents.getPrintersAsync() : [];
}

function printerConfigSnapshot() {
  const autoMode = settings.receiptAutoPrint || "auto";
  const hasPrinter = !!(settings.networkPrinter?.enabled && settings.networkPrinter?.host) || !!settings.printer;
  return {
    printer: settings.printer || "",
    networkPrinter: settings.networkPrinter,
    cashDrawer: settings.cashDrawer,
    profile: printProfile(settings),
    labels: settings.labels,
    receiptAutoPrint: autoMode,
    autoPrint: autoMode !== "manual" && hasPrinter,
  };
}

async function probeTcpTarget(host, port) {
  const h = String(host || "").trim();
  const p = Number(port || 0);
  if (!isPrivateIPv4(h)) return { ok: false, host: h, port: p, error: "Adresse IPv4 privée requise (192.168.x.x, 10.x.x.x, 172.16-31.x.x)" };
  if (!allowedPort(p)) return { ok: false, host: h, port: p, error: "Port TCP non autorisé" };
  const r = await hwExchange(
    { host: h, port: p, data: "", read: 0, timeoutMs: 3500 },
    { store: targets, approve: approveTarget }
  );
  return { ok: !!r.ok, host: h, port: p, error: r.error || "" };
}

async function openCashDrawer({ quiet = false } = {}) {
  const kick = cashDrawerKickBase64(settings.cashDrawer?.pin === 1 ? 1 : 0);
  const netP = settings.networkPrinter;
  if (netP?.enabled && netP.host) {
    const r = await hwExchange(
      { host: netP.host, port: netP.port || 9100, data: kick, read: 0, timeoutMs: 4000 },
      { store: targets, approve: approveTarget }
    );
    if (r.ok) {
      if (!quiet) sendToast(`Tiroir ouvert via ${netP.host}:${netP.port || 9100}`);
      return { ok: true };
    }
    if (!quiet) sendToast(`Échec tiroir réseau : ${r.error || "injoignable"}`);
    return { ok: false, error: r.error || "injoignable" };
  }
  const printers = await printersList().catch(() => []);
  if (settings.printer && printers.some((p) => p.name === settings.printer)) {
    const r = await spoolRaw({ printer: settings.printer, data: kick }, { listPrinters: () => Promise.resolve(printers) });
    if (r.ok) {
      if (!quiet) sendToast(`Tiroir ouvert via ${settings.printer}`);
      return { ok: true };
    }
    if (!quiet) sendToast(`Échec tiroir USB : ${r.error || "erreur"}`);
    return { ok: false, error: r.error || "erreur" };
  }
  if (!quiet) sendToast("Configurez une imprimante thermique (USB ou LAN 9100) pour ouvrir le tiroir");
  return { ok: false, error: "Aucune imprimante thermique configurée" };
}

async function printDemo(parent = win, pdf = false, pattern = null) {
  const current = settings;
  const printers = pdf ? [] : await printersList().catch(() => []);
  const format = current.labels.format || DEFAULT_LABEL_FORMAT;
  const opts = pattern ? labelOptions(current.labels, format, printers) : printOptions(current, printers, { demo: true });
  const title = pattern ? "Étiquette de test" : "Ticket de test";
  const w = new BrowserWindow({ show: false, width: 320, height: 600, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
  try {
    if (pattern) {
      const { width, height, left = 0, top = 0 } = LABEL_FORMATS[format];
      await w.loadFile(path.join(here, "test-label.html"), { query: { width, height, left, top, pattern } });
    } else await w.loadFile(path.join(here, "test-ticket.html"), { query: { printer: pdf ? current.printer : opts.deviceName || "", v: app.getVersion() } });
    if (pdf) {
      const { canceled, filePath } = await dialog.showSaveDialog(parent, {
        title, defaultPath: pattern ? "etiquette-" + pattern + ".pdf" : "ticket-demo.pdf",
        filters: [{ name: "PDF", extensions: ["pdf"] }],
      });
      if (canceled || !filePath) return { canceled: true };
      const data = await w.webContents.printToPDF(pattern ? labelPdfOptions(format) : demoPdfOptions(printProfile(current)));
      await writeFile(filePath, data);
      return { ok: true };
    }
    const r = await new Promise((resolve) => w.webContents.print(opts, (ok, reason) => resolve({ ok, reason })));
    if (!r.ok && r.reason && r.reason !== "cancelled") {
      log.warn("test print failed", r.reason);
      dialog.showMessageBox(parent, { type: "warning", message: title + " · Échec de l’impression", detail: String(r.reason) });
    } else if (r.ok && opts.silent) notify("caisse.bzh", title + " · Envoi à " + opts.deviceName);
    return { ok: !!r.ok, silent: !!opts.silent, error: r.ok ? null : String(r.reason || "") };
  } catch (e) {
    log.warn("test print", e);
    return { ok: false, silent: false, error: String(e?.message || e) };
  } finally {
    if (!w.isDestroyed()) w.destroy();
  }
}

const printQueues = new Map();
function printScope() {
  const session = merchant?.session;
  return session?.ready && session.shop ? "receipts/" + session.shop + "/" + !!session.training : "";
}
function activePrintQueue() { return printQueues.get(printScope()); }
function queueForTill() {
  const scope = printScope();
  if (!scope) return null;
  if (printQueues.has(scope)) return printQueues.get(scope);
  const queue = new PrintQueue({
    scope, store: merchant.serviceStore(scope, true),
    send: async ({ target, bytes }) => {
      if (printScope() !== scope) return { sent: false, error: "offline" };
      if (target.host) {
        const printer = settings.networkPrinter;
        if (!printer?.enabled || printer.host !== target.host || (printer.port || 9100) !== target.port)
          return { sent: false, error: "changed" };
        return hwExchange({ ...target, data: bytes, read: 0, timeoutMs: 5000 }, { store: targets, approve: approveTarget });
      }
      if (settings.printer !== target.printer) return { sent: false, error: "changed" };
      return spoolRaw({ printer: target.printer, data: bytes }, { listPrinters: printersList });
    },
    changed: info => {
      if (printScope() !== scope) return;
      if (info.review) sendToast("Impression à vérifier dans Poste → Impressions en attente.");
      else if (info.state === "waiting") sendToast("Imprimante indisponible. Reprise automatique en attente.");
      else if (!info.queued) sendToast("File d’impression terminée.");
    },
  });
  printQueues.set(scope, queue);
  return queue;
}
async function resumePrinting() {
  try { await queueForTill()?.drain(); }
  catch { sendToast("File d’impression indisponible. Vérifiez le stockage."); }
}
async function showPrintQueue() {
  let queue;
  try { queue = queueForTill(); } catch { sendToast("File d’impression illisible."); return; }
  const info = queue?.status();
  if (!info?.queued) { sendToast("Aucune impression en attente."); return; }
  const review = info.state === "review";
  const answer = await dialog.showMessageBox(win, { type: "warning", defaultId: 0, cancelId: 0,
    message: info.queued + " impression(s) en attente",
    detail: review ? "Vérifiez la sortie et le journal. Archiver retire le premier travail sans réimpression. Demandez ensuite un duplicata si nécessaire."
      : "La reprise automatique concerne les tickets dont aucun octet n’a été envoyé.",
    buttons: ["Fermer", review ? "Archiver après vérification" : "Réessayer"] });
  if (answer.response !== 1 || queue !== activePrintQueue()) return;
  try {
    if (review) queue.reviewed(info.first);
    await resumePrinting();
  } catch { sendToast("Vérifiez le stockage de la file d’impression."); }
}
function serviceHealth() {
  return healthLine({ version: app.getVersion(), online: net.isOnline(), service: service?.diagnostics(),
    print: activePrintQueue()?.status(), register: merchant?.statusSummary(), worker: aotWorker?.started,
    update: controller?.snapshot()?.phase });
}

async function printSealedReceipt(printDoc, { auto = false, payload, sale } = {}) {
  if (!printDoc) {
    if (!auto) sendToast("Aucun ticket scellé récent à imprimer");
    return { ok: false, error: "Aucun ticket scellé récent" };
  }
  if (auto) {
    const summary = completedSale(printDoc, payload, sale);
    lastSaleSummary = summary && { ...summary, receipt: printDoc };
    pushCustomerDisplay();
    syncTray();
    buildMenu();
    if (summary?.cash && settings.cashDrawer?.enabled && settings.cashDrawer.autoOpenOnCash) {
      // The drawer and printer share one target. Finish the pulse before printing.
      const drawer = await openCashDrawer({ quiet: true }).catch(() => null);
      if (!drawer?.ok) sendToast("Vérifiez l’ouverture du tiroir-caisse.");
    }
    if (settings.receiptAutoPrint === "manual") {
      return { ok: true, skipped: true };
    }
  }

  const netP = settings.networkPrinter;
  const forceConfirm = auto && settings.receiptAutoPrint === "ask";
  const lan = netP?.enabled && netP.host;
  if (printDoc.shopId === merchant?.session?.shop && printDoc.source?.hash && merchant?.active()) {
    const id = printDoc.source.hash + "/" + printDoc.source.seq;
    if (!auto && activePrintQueue()?.data.jobs.some(job => job.id === id)) {
      sendToast("Ce ticket figure déjà dans les impressions en attente.");
      return { ok: false, error: "pending" };
    }
    if (auto && !forceConfirm && (lan || (settings.printer && printDoc.escposBase64))) {
      try {
        const queue = queueForTill();
        const target = lan ? { host: netP.host, port: netP.port || 9100 } : { printer: settings.printer };
        queue.enqueue({ id, target, bytes: lan ? thermalReceipt(printDoc, netP.width) : printDoc.escposBase64 });
        await queue.drain();
        return { ok: true, queued: queue.data.jobs.some(j => j.id === id) };
      } catch {
        sendToast("Vérifiez le ticket et le stockage avant de demander un duplicata.");
        return { ok: false, error: "storage" };
      }
    }
  }
  if (!forceConfirm && netP?.enabled && netP.host) {
    const data = thermalReceipt(printDoc, netP.width);
    const r = await hwExchange(
      { host: netP.host, port: netP.port || 9100, data, read: 0, timeoutMs: 5000 },
      { store: targets, approve: approveTarget }
    );
    if (r.ok) {
      sendToast(`Ticket envoyé à ${netP.host}:${netP.port || 9100}`);
      return { ok: true };
    }
    if (printOutcome(r) === "uncertain") {
      sendToast("Impression incertaine. Vérifiez la sortie avant de demander un duplicata.");
      return { ok: false, error: "uncertain" };
    }
    log.warn("lan escpos print failed", r.error);
    sendToast("Échec de l’impression réseau. Vérifiez l’imprimante.");
  }

  const printers = await printersList().catch(() => []);
  if (!forceConfirm && printDoc.escposBase64 && settings.printer && printers.some((p) => p.name === settings.printer)) {
    const r = await spoolRaw({ printer: settings.printer, data: printDoc.escposBase64 }, { listPrinters: () => Promise.resolve(printers) });
    if (printOutcome(r) === "uncertain") {
      sendToast("Impression incertaine. Vérifiez la sortie avant de demander un duplicata.");
      return { ok: false, error: "uncertain" };
    }
    if (r.ok) {
      sendToast(`Ticket envoyé à ${settings.printer}`);
      return { ok: true };
    }
  }
  // OS-driver thermal receipt fallback (Star TSP100, Epson driver, PDF/dialog)
  if (!auto || settings.printer || forceConfirm) {
    const opts = { ...printOptions(settings, printers), ...(forceConfirm ? { silent: false } : {}) };
    const w = new BrowserWindow({ show: false, width: 320, height: 640, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
    try {
      const html = receiptHtml(printDoc);
      await w.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html));
      const r = await new Promise((resolve) => w.webContents.print(opts, (ok, reason) => resolve({ ok, reason })));
      if (r.ok) sendToast(opts.silent ? `Ticket envoyé à ${opts.deviceName}` : "Ticket imprimé");
      else if (r.reason && r.reason !== "cancelled") sendToast(`Échec impression : ${r.reason}`);
      return { ok: !!r.ok, error: r.ok ? null : String(r.reason || "") };
    } catch (e) {
      log.warn("receipt html print", e);
      sendToast("Opération validée. Vérifiez le ticket avant de demander un duplicata.");
      return { ok: false, error: String(e?.message || e) };
    } finally {
      if (!w.isDestroyed()) w.destroy();
    }
  }
  return { ok: false, error: "Aucune imprimante" };
}

function diagnostics() {
  const upd = controller?.snapshot() || {};
  const m = merchant?.statusSummary() || { active: false };
  return [
    "caisse.bzh " + app.getVersion() + " (Pure AOT · Electron " + process.versions.electron + ")",
    "Système : " + process.platform + " " + os.release() + " " + process.arch + (process.env.APPIMAGE ? " · AppImage" : ""),
    "Moteur AOT : " + (aotPaths ? path.basename(aotPaths.workerBin) : "manquant"),
    "Boutique : " + (m.active ? `${m.shopName || m.shopId}${m.offline ? " (hors ligne)" : " (en direct)"}` : "Mode formation"),
    "Imprimante : " + (settings.printer || "boîte d'impression"),
    "Kiosque : " + (settings.kiosk ? "oui" : "non") + " · Écran allumé : " + (settings.keepAwake ? "oui" : "non") + " · Zoom : " + Math.round(settings.zoom * 100) + " %",
    "Mises à jour : " + (upd.phase || "?") + (upd.version ? " " + upd.version : ""),
  ].join("\n");
}

function preferenceSnapshot() {
  const {
    startPage,
    keepAwake,
    kiosk,
    kioskTouchEscape,
    trayEnabled,
    notifications,
    zoom,
    printer,
    theme,
    receiptAutoPrint,
    idleLockMinutes,
    networkPrinter,
    cashDrawer,
    scanner,
    audio,
    customerDisplay,
  } = settings;
  const primaryId = screen.getPrimaryDisplay().id;
  const displays = screen.getAllDisplays().map((d) => ({
    id: d.id,
    width: d.bounds.width,
    height: d.bounds.height,
    primary: d.id === primaryId,
  }));
  return {
    startPage,
    keepAwake,
    kiosk,
    kioskTouchEscape,
    trayEnabled,
    notifications,
    zoom,
    printer,
    theme,
    receiptAutoPrint,
    idleLockMinutes,
    networkPrinter,
    cashDrawer,
    scanner,
    audio,
    customerDisplay,
    displays,
    profile: printProfile(settings),
    labels: settings.labels,
    autostart: autostartSupported() && settings.autostart,
    autostartSupported: autostartSupported(),
  };
}

async function savePreference(key, value) {
  if (key === "labels") {
    const printers = value.key === "printer" && value.value ? await printersList() : [];
    await update((current) => ({ labels: changeLabelSetting(current.labels, value.key, value.value, printers) }));
    pushHardwareConfigToWorker();
    return preferenceSnapshot();
  }
  if (key === "profile") {
    await update((current) => ({ printerProfiles: changePrintProfile(current, value) }));
    pushHardwareConfigToWorker();
    return preferenceSnapshot();
  }
  if (key === "networkPrinter") {
    if (!value || typeof value !== "object") throw new Error("Invalid network printer");
    const host = String(value.host || "").trim();
    if (value.enabled && !isPrivateIPv4(host)) throw new Error("Adresse IPv4 privée requise (192.168.x.x, 10.x.x.x, 172.16-31.x.x)");
    await update({ networkPrinter: value });
    pushHardwareConfigToWorker();
    return preferenceSnapshot();
  }
  if (["cashDrawer", "scanner", "audio", "customerDisplay"].includes(key)) {
    if (!value || typeof value !== "object") throw new Error("Invalid preference object");
    await update({ [key]: value });
    if (key === "customerDisplay") syncCustomerDisplay();
    if (key === "cashDrawer") syncTray();
    pushPrefsToRenderer();
    pushHardwareConfigToWorker();
    return preferenceSnapshot();
  }
  if (key === "printer") {
    if (typeof value !== "string" || (value && !(await printersList()).some((p) => p.name === value)))
      throw new Error("Printer unavailable");
  } else if (key === "startPage") {
    if (!TILL_START_PAGES.includes(value)) throw new Error("Unknown start page");
  } else if (key === "theme") {
    if (!THEMES.includes(value)) throw new Error("Unknown theme");
  } else if (key === "receiptAutoPrint") {
    if (!AUTO_PRINT_MODES.includes(value)) throw new Error("Unknown auto-print mode");
  } else if (key === "idleLockMinutes") {
    if (!IDLE_LOCK_OPTIONS.includes(Number(value))) throw new Error("Unknown idle lock timeout");
    value = Number(value);
  } else if (key === "zoom") {
    if (!Number.isFinite(value) || value < 0.5 || value > 3) throw new Error("Invalid zoom");
  } else if (!["keepAwake", "notifications", "kiosk", "kioskTouchEscape", "trayEnabled", "autostart"].includes(key) ||
             typeof value !== "boolean" || (key === "autostart" && !autostartSupported())) {
    throw new Error("Invalid preference");
  }
  await update({ [key]: value });
  if (key === "autostart") await applyAutostart();
  if (key === "keepAwake") applyKeepAwake();
  if (key === "kiosk") win?.setKiosk(settings.kiosk);
  if (key === "zoom") win?.webContents.setZoomFactor(settings.zoom);
  if (key === "theme") applyTheme();
  if (key === "notifications") void webOrders?.poll();
  if (key === "trayEnabled") syncTray();
  pushPrefsToRenderer();
  pushHardwareConfigToWorker();
  buildMenu();
  return preferenceSnapshot();
}

async function restartAotWorker() {
  if (!aotWorker) return { ok: false };
  try {
    await aotWorker.close();
    const [w] = win && !win.isDestroyed() ? win.getContentSize() : [1366];
    await aotWorker.setViewport(w || 1366, currentTheme === "dark");
    const tpeConfig = merchant.loadTpeConfig();
    const initEv = {
      tab: 0,
      trainingTools: true,
      tpeEnabled: !!tpeConfig.enabled && !!tpeConfig.host,
      tpeConfig,
      printerConfig: printerConfigSnapshot(),
    };
    const cached = await merchant.restoreCachedForInstantBoot();
    if (cached) initEv.merchantBoot = cached.boot;
    else {
      const cp = merchant.loadTrainingCheckpoint();
      if (cp) initEv.restore = cp;
    }
    if (!await aotWorker.dispatch(initEv)) throw Error("Aucune réponse du moteur AOT");
    sendToast("Moteur AOT redémarré");
    return { ok: true };
  } catch (e) {
    log.error("manual worker restart failed", e);
    return { ok: false, error: String(e?.message || e) };
  }
}

async function exportDiagnosticBundle(parent = win) {
  const { canceled, filePath } = await dialog.showSaveDialog(parent, {
    title: "Exporter le pack de diagnostic",
    defaultPath: `caisse-bzh-diagnostic-${new Date().toISOString().slice(0, 10)}.txt`,
    filters: [{ name: "Texte", extensions: ["txt"] }],
  });
  if (canceled || !filePath) return { canceled: true };
  const printers = (await printersList().catch(() => [])).map((p) => `${p.name}${p.isDefault ? " (default)" : ""}`);
  const approved = targets ? (await targets.load()).map((t) => `${t.host}:${t.port} (${portUse(t.port)})`) : [];
  let recentLogs = "";
  if (log.file && existsSync(log.file)) {
    try {
      const raw = await readFile(log.file, "utf8");
      recentLogs = raw.split(/\r?\n/).slice(-80).join("\n");
    } catch {}
  }
  const report = [
    "=== caisse.bzh Diagnostic Bundle (sanitized, no tokens/PINs) ===",
    "Date : " + new Date().toISOString(),
    diagnostics(),
    "",
    "Imprimantes OS : " + (printers.length ? printers.join(", ") : "aucune"),
    "Appareils LAN autorisés : " + (approved.length ? approved.join(", ") : "aucun"),
    "",
    "Configuration poste (sanitized) :",
    JSON.stringify(exportableSettings(settings), null, 2),
    "",
    "Journaux récents (80 dernières lignes) :",
    recentLogs || "(vide)",
  ].join("\n");
  await writeFile(filePath, report, "utf8");
  return { ok: true, filePath };
}

async function exportTillConfig(parent = win) {
  const { canceled, filePath } = await dialog.showSaveDialog(parent, {
    title: "Exporter la configuration du poste",
    defaultPath: `caisse-bzh-poste-${new Date().toISOString().slice(0, 10)}.json`,
    filters: [{ name: "Configuration JSON", extensions: ["json"] }],
  });
  if (canceled || !filePath) return { canceled: true };
  await writeFile(filePath, JSON.stringify(exportableSettings(settings), null, 2) + "\n", "utf8");
  return { ok: true, filePath };
}

async function importTillConfig(parent = win) {
  const { canceled, filePaths } = await dialog.showOpenDialog(parent, {
    title: "Importer une configuration de poste",
    properties: ["openFile"],
    filters: [{ name: "Configuration JSON", extensions: ["json"] }],
  });
  if (canceled || !filePaths?.[0]) return { canceled: true };
  try {
    const raw = await readFile(filePaths[0], "utf8");
    const imported = importableSettings(raw);
    await update(imported);
    await applyAutostart();
    applyKeepAwake();
    win?.setKiosk(settings.kiosk);
    win?.webContents.setZoomFactor(settings.zoom);
    applyTheme();
    syncCustomerDisplay();
    syncTray();
    pushPrefsToRenderer();
    pushHardwareConfigToWorker();
    buildMenu();
    return { ok: true, snapshot: preferenceSnapshot() };
  } catch (e) {
    return { ok: false, error: e?.message || "Fichier de configuration invalide" };
  }
}

function pushHardwareConfigToWorker() {
  if (!aotWorker?.started || !merchant) return;
  const tpeConfig = merchant.loadTpeConfig();
  aotWorker.dispatch({
    tpeEnabled: !!tpeConfig.enabled && !!tpeConfig.host,
    tpeConfig,
    printerConfig: printerConfigSnapshot(),
  }).catch(() => {});
}

async function buildMenu() {
  const printers = await printersList().catch(() => []);
  const upd = controller?.snapshot() || { phase: "disabled" };
  const m = merchant?.statusSummary() || { active: false };
  const preferenceItem = () => ({ label: "Réglages du poste…", click: () => openPreferences() });
  const selected = printers.find((p) => p.name === settings.printer);
  const devices = [
    ...(settings.printer && !selected ? [{ label: "Imprimante mémorisée indisponible", enabled: false }] : []),
    { label: "Toujours demander", type: "radio", checked: !selected, click: () => savePreference("printer", "") },
    ...printers.map((p) => ({
      label: (p.displayName || p.name) + (p.isDefault ? " (par défaut)" : ""),
      type: "radio", checked: selected === p, click: () => savePreference("printer", p.name),
    })),
    { type: "separator" },
    { label: "Actualiser la liste", click: () => buildMenu() },
  ];
  const checkItem = () => updateCheckItem(upd.phase, distribution.store, checkFromMenu);
  const status = updateStatus(upd);
  const template = [
    ...(process.platform === "darwin" ? [{ role: "appMenu" }] : []),
    {
      label: "caisse.bzh",
      submenu: [
        { ...preferenceItem(), accelerator: "CmdOrCtrl+," },
        { label: m.active ? `Compte · ${m.shopName || m.shopId}` : "Connexion compte commerçant…", click: () => openHostModal("merchant") },
        ...(m.active ? [{ label: "Changer d’opérateur (code PIN)…", click: () => openHostModal("pin") }] : []),
        { label: "À propos de caisse.bzh", click: () => dialog.showMessageBox(win, { type: "info", title: "caisse.bzh", message: "caisse.bzh " + app.getVersion() + " (Pure AOT)", detail: "Moteur natif PRISM AOT compilé par Perry.\nby Inklura — Fait en Bretagne\nhttps://caisse.bzh" }) },
        { type: "separator" },
        ...(upd.phase === "available"
          ? [{ label: "Télécharger la version " + upd.version, click: () => shell.openExternal(APP_ORIGIN + "/telecharger") }]
          : [checkItem()]),
        ...(status && upd.phase !== "ready" ? [{ label: status, enabled: false }] : []),
        ...(upd.phase === "ready" ? [{
          label: "Redémarrer et installer la version " + upd.version,
          click: async () => {
            const r = await dialog.showMessageBox(win, { type: "question", buttons: ["Redémarrer maintenant", "Plus tard"], defaultId: 1, cancelId: 1, message: "Installer la mise à jour maintenant ?", detail: "Vérifiez qu'aucun ticket n'est en cours." });
            if (r.response === 0) {
              const result = controller?.install();
              if (result?.reason === "unsaved") dialog.showMessageBox(win, { type: "warning", message: result.message });
            }
          },
        }] : []),
        { type: "separator" },
        { role: "quit", label: "Quitter" },
      ],
    },
    {
      label: "Matériel",
      submenu: [
        { label: "Réimprimer le dernier ticket", accelerator: "CmdOrCtrl+Shift+R", enabled: !!lastReceipt(), click: () => printSealedReceipt(lastReceipt(), { auto: false }) },
        { label: "Ouvrir le tiroir-caisse", accelerator: "CmdOrCtrl+Shift+D", enabled: !!settings.cashDrawer?.enabled, click: () => openCashDrawer() },
        { label: "Imprimer un ticket de démonstration", accelerator: "CmdOrCtrl+Shift+P", click: () => printDemo() },
        { type: "separator" },
        { label: "Imprimante des tickets", submenu: devices },
        { label: "Réglages d’impression…", accelerator: "CmdOrCtrl+Alt+P", click: () => openPreferences("printing") },
        { label: "Étiquettes de prix · Réglages et tests…", accelerator: "CmdOrCtrl+Alt+L", click: () => openPreferences("labels") },
        { type: "separator" },
        { label: "Terminal de paiement (Concert LAN)…", accelerator: "CmdOrCtrl+6", click: () => openHostModal("tpe") },
      ],
    },
    {
      label: "Poste",
      submenu: [
        preferenceItem(),
        { label: "Service partagé…", click: openSharedService },
        { label: "Rejoindre un service…", click: () => joinService(win) },
        { label: "Impressions en attente…", click: showPrintQueue },
        { type: "separator" },
        { label: "Lancer au démarrage de l'ordinateur", type: "checkbox", checked: autostartSupported() && settings.autostart, enabled: autostartSupported(), click: (item) => savePreference("autostart", item.checked) },
        { label: "Garder l'écran allumé", type: "checkbox", checked: settings.keepAwake, click: (item) => savePreference("keepAwake", item.checked) },
        { label: "Mode kiosque", type: "checkbox", checked: settings.kiosk, accelerator: "CmdOrCtrl+Shift+K", click: (item) => savePreference("kiosk", item.checked) },
      ],
    },
    {
      label: "Affichage",
      submenu: [
        { role: "togglefullscreen", label: "Plein écran" },
        {
          label: "Thème",
          submenu: [
            { label: "Clair (parchemin caisse.bzh)", type: "radio", checked: settings.theme === "light", click: () => savePreference("theme", "light") },
            { label: "Sombre", type: "radio", checked: settings.theme === "dark", click: () => savePreference("theme", "dark") },
            { label: "Suivre le système", type: "radio", checked: settings.theme === "system", click: () => savePreference("theme", "system") },
          ],
        },
        { type: "separator" },
        { label: "Zoom actuel · " + Math.round(settings.zoom * 100) + " %", enabled: false },
        { label: "Agrandir", enabled: settings.zoom < 3, accelerator: "CmdOrCtrl+=", click: () => setZoom(settings.zoom + 0.1) },
        { label: "Réduire", enabled: settings.zoom > 0.5, accelerator: "CmdOrCtrl+-", click: () => setZoom(settings.zoom - 0.1) },
        { label: "Rétablir le zoom à 100 %", enabled: settings.zoom !== 1, accelerator: "CmdOrCtrl+0", click: () => setZoom(1) },
      ],
    },
    {
      label: "Aide",
      submenu: [
        { label: "Assistance à distance (support)…", accelerator: "CmdOrCtrl+Shift+S", click: () => openHostModal("remote-support") },
        { label: "Raccourcis clavier…", accelerator: "F1", click: () => openPreferences("shortcuts") },
        { type: "separator" },
        { label: "Guide de l'application de bureau", click: () => shell.openExternal(APP_ORIGIN + "/docs/application-de-bureau") },
        { label: "Nouveautés de l'application", click: () => shell.openExternal(CHANGELOG_URL) },
        ...(controller?.enabled ? [checkItem()] : []),
        { type: "separator" },
        { label: "Copier les informations de diagnostic", click: () => { clipboard.writeText(diagnostics()); sendToast("Informations copiées"); } },
        { label: "Ouvrir le journal de l'application", click: () => log.file && shell.showItemInFolder(log.file) },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function setZoom(z) {
  return savePreference("zoom", Math.round(Math.min(3, Math.max(0.5, z)) * 10) / 10);
}

function saveBoundsSoon() {
  clearTimeout(boundsTimer);
  boundsTimer = setTimeout(() => {
    if (!win || win.isDestroyed() || win.isKiosk() || win.isFullScreen() || win.isMinimized()) return;
    const b = win.getNormalBounds();
    update({ bounds: { ...b, maximized: win.isMaximized() } }).catch(() => {});
  }, 800);
}

function createWindow() {
  const saved = visibleBounds(settings.bounds, screen.getAllDisplays().map((d) => d.workArea));
  win = new BrowserWindow({
    width: saved?.width || 1366,
    height: saved?.height || 860,
    ...(saved ? { x: saved.x, y: saved.y } : {}),
    minWidth: 900,
    minHeight: 600,
    title: "caisse.bzh",
    backgroundColor: "#f5f6f2",
    icon: path.join(here, "..", "build", "icon.png"),
    kiosk: settings.kiosk,
    show: false,
    webPreferences: {
      preload: path.join(here, "aot-preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: false,
      spellcheck: false,
    },
  });
  win.once("ready-to-show", () => {
    if (saved?.maximized && !settings.kiosk) win.maximize();
    win.show();
  });
  win.webContents.on("did-finish-load", () => win?.webContents.setZoomFactor(settings.zoom));
  win.webContents.on("did-start-loading", () => merchant?.deviceCancel());
  win.webContents.on("render-process-gone", () => merchant?.deviceCancel());
  for (const ev of ["resize", "move", "maximize", "unmaximize"]) win.on(ev, saveBoundsSoon);

  // Pure AOT lock: never navigate away from local aot-app.html.
  win.webContents.on("will-navigate", (event, url) => {
    if (url.startsWith("file://") && url.includes("aot-app.html")) return;
    event.preventDefault();
    const ext = externalUrl(url);
    if (ext) shell.openExternal(ext);
  });
  win.webContents.on("will-redirect", (event) => {
    event.preventDefault();
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    const ext = externalUrl(url);
    if (ext) shell.openExternal(ext);
    return { action: "deny" };
  });
  win.on("close", (event) => {
    const state = merchant?.statusSummary();
    const pending = state?.pendingQueue || state?.offlineSales?.pending.length || state?.payments?.length || state?.storageError || state?.syncing;
    if (!ticketOpenInFrame() && !pending) return;
    const choice = dialog.showMessageBoxSync(win, {
      type: "warning",
      message: pending ? "Des opérations restent à vérifier ou à synchroniser." : "Un ticket est en cours sur la caisse.",
      detail: "Souhaitez-vous revenir à la caisse ou fermer quand même ?",
      buttons: ["Revenir à la caisse", "Fermer quand même"],
      defaultId: 0,
      cancelId: 0,
    });
    if (choice !== 1) event.preventDefault();
  });
  win.on("page-title-updated", (e) => e.preventDefault());
  win.loadFile(path.join(here, "aot-app.html")).catch((e) => log.error("loadFile aot-app.html", e));
}

async function handleHostAction(name) {
  if (name === "sync" || name === "merchant") openHostModal("merchant");
  else if (name === "shops") openHostModal("shops");
  else if (name === "staff") openHostModal("pin");
  else if (name === "settings") openPreferences();
  else if (name === "tpe") openHostModal("tpe");
  else if (name === "remoteSupport") openHostModal("remote-support");
  else if (name === "scan") sendToast("Branchez un lecteur code-barres USB ou saisissez le code dans Recherche");
  else openPreferences();
}

app.whenReady().then(async () => {
  if (!primary) return;
  const metadata = JSON.parse(await readFile(path.join(app.getAppPath(), "package.json"), "utf8"));
  distribution = desktopDistribution({
    platform: process.platform,
    windowsStore: process.windowsStore,
    storeBuild: metadata.windowsStoreBuild === true,
    appImage: !!process.env.APPIMAGE,
    macAutoUpdates: metadata.macAutoUpdates === true,
    isPackaged: app.isPackaged,
    updatesConfigured: existsSync(path.join(process.resourcesPath, "app-update.yml")),
  });
  settingsFile = path.join(app.getPath("userData"), "settings.json");
  log = createLogger(path.join(app.getPath("userData"), "logs"));
  settings = await loadSettings(settingsFile);
  currentTheme = resolvedTheme();
  nativeTheme.on("updated", () => {
    if (settings.theme === "system") applyTheme();
  });
  log.info("start pure-aot", app.getVersion(), process.platform, process.arch);

  aotPaths = resolveAotDir({
    appPath: app.getAppPath(),
    resourcesPath: process.resourcesPath,
    isPackaged: app.isPackaged,
  });
  if (!aotPaths) {
    dialog.showErrorBox("caisse.bzh — Moteur AOT introuvable", "Exécutez `npm run build:aot` pour compiler le moteur natif Perry avant de lancer l’application.");
    app.quit();
    return;
  }

  // Serve bundled TTF fonts strictly from the verified aot/ directory.
  protocol.handle("aot-asset", async (req) => {
    const name = new URL(req.url).hostname || new URL(req.url).pathname.replace(/^\/+/, "");
    if (!ALLOWED_AOT_ASSETS.has(name)) return new Response("Not found", { status: 404 });
    const full = path.join(aotPaths.dir, "fonts", name);
    if (!existsSync(full)) return new Response("Not found", { status: 404 });
    const buf = await readFile(full);
    return new Response(buf, { headers: { "Content-Type": "font/ttf", "Cache-Control": "public, max-age=31536000" } });
  });

  if (process.platform === "win32" && !await windowsStorageReady(app.getPath("userData"), safeStorage)) {
    dialog.showErrorBox("caisse.bzh — Stockage sécurisé indisponible",
      "Windows n’a pas pu initialiser le coffre du poste. Vérifiez le profil et l’espace disque, puis relancez l’application.");
    app.quit();
    return;
  }
  targets = new TargetStore(path.join(app.getPath("userData"), "hw-targets.json"));
  journal = createJournal({ dir: path.join(app.getPath("userData"), "offline-journal"), safeStorage });

  approveTarget = async (host, port) => {
    const r = await dialog.showMessageBox(win, {
      type: "question", buttons: ["Autoriser", "Refuser"], defaultId: 1, cancelId: 1, noLink: true,
      message: `Autoriser caisse.bzh à utiliser l'appareil ${host} (port ${port}) ?`,
      detail: `Usage habituel : ${portUse(port)}. Autorisez uniquement un appareil de votre réseau local.`,
    });
    return r.response === 0;
  };

  merchant = new MerchantBridge({
    journal, offline: () => !net.isOnline(),
    dataDir: app.getPath("userData"),
    safeStorage,
    log,
    onToast: sendToast,
    onHostAction: handleHostAction,
    onExportFile: async ({ filename, content }) => {
      const { canceled, filePath } = await dialog.showSaveDialog(win, { defaultPath: filename });
      if (!canceled && filePath) {
        await writeFile(filePath, content, "utf8");
        sendToast(`Export enregistré : ${path.basename(filePath)}`);
      }
    },
    onPrintReceipt: printSealedReceipt,
    onConcertCharge: async ({ msg }) => {
      const cfg = merchant.loadTpeConfig();
      if (!cfg.enabled || !cfg.host) return { ok: false, sent: false, reply: "", error: "not_configured" };
      const wire = Buffer.from(msg, "latin1").toString("base64");
      const r = await hwExchange(
        { host: cfg.host, port: cfg.port || 8888, data: wire, read: 4096, timeoutMs: 5000, readTimeoutMs: (cfg.timeoutS || 60) * 1000, readIdleMs: 900 },
        { store: targets, approve: approveTarget }
      );
      const reply = r.reply ? Buffer.from(r.reply, "base64").toString("latin1") : "";
      return { ok: r.ok, sent: r.sent, reply, error: r.error || "" };
    },
    onStatusChange: () => {
      if (service && !service.valid()) service.close();
      if (lastSaleSummary?.receipt !== lastReceipt()) lastSaleSummary = null;
      syncTray();
      void webOrders?.poll();
      return buildMenu();
    },
  });

  webOrders = new WebOrderWatcher({
    merchant,
    enabled: () => settings.notifications,
    online: () => net.isOnline(),
    update: feed => service?.updateWeb(feed),
    alert: (count, session) => {
      const text = count === 1 ? "Nouvelle commande web" : count + " nouvelles commandes web";
      sendToast(text);
      notify("caisse.bzh", text, () => {
        if (merchant.session !== session || !win || win.isDestroyed()) return;
        focusTill();
        if (!["order", "floor", "waiting"].includes(currentFrame?.screen)) return;
        aotWorker.dispatch({ openModule: "/app/pos/online-orders" }).catch(() => sendToast("Ouvrez les commandes web"));
      });
    },
  });
  // The watcher throttles requests to 30 s from login, independent of app startup.
  setInterval(() => { void webOrders.poll(); }, 5_000).unref();
  setInterval(() => {
    if (merchant.active()) void resumePrinting();
    if (remoteSupport?.active && remoteSupport.peerConnected && !remoteSupport.masked && !win?.isDestroyed())
      win?.webContents.send("rs:overlay", { type: "health", text: serviceHealth() });
  }, 10000).unref();

  aotWorker = new AotWorkerHost({
    workerBin: aotPaths.workerBin,
    assetFile: aotPaths.assetFile,
    manifestFile: aotPaths.manifestFile,
    log,
    onRequest: merchant,
    onFrame: (frame) => {
      currentFrame = frame;
      if (frame.checkpoint && !merchant.active()) {
        merchant.saveTrainingCheckpoint(frame.checkpoint);
      }
      if (win && !win.isDestroyed()) win.webContents.send("aot:frame", frame);
      pushCustomerDisplay();
    },
    onError: (err) => {
      log.error("AOT worker error", err);
      if (workerRecovering || !win || win.isDestroyed()) return;
      workerRecovering = true;
      sendToast("Redémarrage automatique du moteur AOT…");
      setTimeout(async () => {
        try {
          const [w] = win && !win.isDestroyed() ? win.getContentSize() : [1366];
          await aotWorker.setViewport(w || 1366, currentTheme === "dark");
          const tpeConfig = merchant.loadTpeConfig();
          const initEv = {
            tab: 0,
            trainingTools: true,
            tpeEnabled: !!tpeConfig.enabled && !!tpeConfig.host,
            tpeConfig,
            printerConfig: printerConfigSnapshot(),
          };
          const cached = await merchant.restoreCachedForInstantBoot();
          if (cached) initEv.merchantBoot = cached.boot;
          else {
            const cp = merchant.loadTrainingCheckpoint();
            if (cp) initEv.restore = cp;
          }
          await aotWorker.dispatch(initEv);
          sendToast("Moteur AOT restauré");
        } catch (e) {
          log.error("AOT worker recovery failed", e);
        } finally {
          workerRecovering = false;
        }
      }, 300);
    },
  });

  createWindow();

  remoteSupport = new DesktopRemoteSupport({
    win,
    appVersion: app.getVersion(),
    getWindowSize: () => {
      if (!win || win.isDestroyed()) return { width: 1280, height: 800 };
      const [width, height] = win.getContentSize();
      return { width, height };
    },
    onState: st => {
      if (win && !win.isDestroyed()) win.webContents.send("rs:state", {
        ...st, health: st.active && st.peerConnected && !st.masked ? serviceHealth() : "",
      });
    },
    onOverlayEvent: (ev) => win && !win.isDestroyed() && win.webContents.send("rs:overlay", ev),
    onToast: sendToast,
    log,
  });

  // ── Pure AOT IPC handlers ────────────────────────────────────────────────
  ipcMain.handle("aot:boot", async (event, vp) => {
    trustedRenderer(event);
    const meta = aotWorker.loadAssetMetadata();
    currentTheme = resolvedTheme();
    await aotWorker.setViewport(vp?.width || 1366, currentTheme === "dark");
    const tpeConfig = merchant.loadTpeConfig();
    const initEvent = {
      tab: 0,
      trainingTools: true,
      tpeEnabled: !!tpeConfig.enabled && !!tpeConfig.host,
      tpeConfig,
      printerConfig: printerConfigSnapshot(),
    };
    const cachedMerchant = await merchant.restoreCachedForInstantBoot();
    if (cachedMerchant) {
      initEvent.merchantBoot = cachedMerchant.boot;
    } else {
      const savedCp = merchant.loadTrainingCheckpoint();
      if (savedCp) initEvent.restore = savedCp;
    }
    const frame = await aotWorker.dispatch(initEvent);
    const resumeRoom = process.env.CAISSE_TILL_GROUP && process.env.CAISSE_SERVICE_RESUME === "1";
    if (cachedMerchant) {
      // Background SWR live refresh without blocking Frame 1
      merchant.refreshSavedLive().then((fresh) => {
        if (fresh?.ok && aotWorker?.started) {
          aotWorker.dispatch({
            merchantRefresh: fresh.boot,
            tpeEnabled: !!tpeConfig.enabled && !!tpeConfig.host,
            tpeConfig,
            printerConfig: printerConfigSnapshot(),
          }).catch(() => {});
        }
      }).catch(() => {}).finally(() => {
        if (resumeRoom && merchant.active() && !service && win && !win.isDestroyed()) void openSharedService();
      });
    }
    return {
      frame,
      images: meta.images || {},
      theme: currentTheme,
      prefs: rendererPrefsSnapshot(),
      startTabAct: startPageTabAct(settings.startPage),
    };
  });

  ipcMain.handle("aot:resize", async (event, vp) => {
    if (!win || win.isDestroyed() || event.sender.isDestroyed() || aotWorker?.closed) return null;
    trustedRenderer(event);
    await aotWorker.setViewport(vp?.width || 1366, !!vp?.dark);
    return await aotWorker.dispatch({});
  });

  ipcMain.handle("aot:event", async (event, ev) => {
    trustedRenderer(event);
    return await aotWorker.dispatch(ev && typeof ev === "object" ? ev : {});
  });

  ipcMain.handle("aot:action", async (event, { index, value }) => {
    trustedRenderer(event);
    const page = Number.isInteger(currentFrame?.active) ? currentFrame.active : 0;
    const payload = { index: Number(index), page };
    if (value !== null && value !== undefined) payload.value = String(value);
    return await aotWorker.dispatch(payload);
  });

  ipcMain.handle("aot:barcode", async (event, code) => {
    trustedRenderer(event);
    return await aotWorker.dispatch({ barcode: String(code || "") });
  });

  ipcMain.handle("aot:back", async (event) => {
    trustedRenderer(event);
    return await aotWorker.dispatch({ back: true });
  });

  // ── Merchant & TPE IPC handlers ──────────────────────────────────────────
  ipcMain.handle("merchant:reviewed", (event, id) => {
    trustedRenderer(event);
    return merchant.outbox.reviewed(id);
  });
  // Preparing the offline queue can outlast the authentication request. Do
  // not expose a live account over the bakery, even if loading the till fails.
  let openingShop = false;
  ipcMain.handle("merchant:status", (event) => {
    trustedRenderer(event);
    if (openingShop || (merchant.active() && !isMerchantFrame(currentFrame, merchant.session.summary.shop))) {
      return { active: false, pendingQueue: 0 };
    }
    return merchant.statusSummary();
  });
  async function openMerchant(authenticate) {
    if (openingShop) return { ok: false, error: "Ouverture déjà en cours." };
    openingShop = true;
    const before = merchant.session;
    try {
      const result = await authenticate();
      if (!result.ok) return result;
      const shop = result.boot.shop;
      if (merchant.session?.shop !== shop.id) throw Error("Shop changed");
      const tpeConfig = merchant.loadTpeConfig();
      const frame = await aotWorker.dispatch({
        merchantBoot: result.boot, trainingTools: true, tab: 0,
        tpeEnabled: !!tpeConfig.enabled && !!tpeConfig.host,
        tpeConfig, printerConfig: printerConfigSnapshot(),
      });
      if (!isMerchantFrame(frame, shop)) throw Error("Missing register frame");
      return { ok: true, shopName: shop.name || "" };
    } catch (error) {
      // Preserve the saved training ticket and all outbox records. A failed
      // mount must not leave the next operator connected to a hidden account.
      if (merchant.session && merchant.session !== before) {
        merchant.signOut();
        const restore = merchant.loadTrainingCheckpoint();
        try {
          await aotWorker.dispatch({ merchantSignOut: true });
          if (restore) await aotWorker.dispatch({ restore });
        } catch { log.warn("Register reset unavailable"); }
      }
      if (["forbidden", "shop_mismatch", "no_shop"].includes(error?.message)) {
        return { ok: false, status: "shop_unavailable", error: "Boutique inaccessible. Vérifiez le lien et le compte utilisé." };
      }
      return { ok: false, status: "unavailable", error: "Ouverture de la boutique impossible. Veuillez réessayer." };
    } finally { openingShop = false; }
  }
  ipcMain.handle("merchant:publication", (event, scope, method, op, body) => {
    trustedRenderer(event);
    return merchant.publication(scope, method, op, body);
  });
  ipcMain.handle("merchant:today", (event, scope) => {
    trustedRenderer(event);
    return merchant.readToday(scope);
  });
  ipcMain.handle("merchant:today-open", async (event, scope, key) => {
    trustedRenderer(event);
    const path = merchant.todayModule(scope, key);
    if (!path) return false;
    return !!(await aotWorker.dispatch({ openModule: path }));
  });
  ipcMain.handle("merchant:shop-link", (event, link) => {
    trustedRenderer(event);
    return shopScopeFromLink(link);
  });
  ipcMain.handle("merchant:login", async (event, { email, password, scope }) => {
    trustedRenderer(event);
    return openMerchant(() => merchant.signInPassword(email, password, scope));
  });
  ipcMain.handle("merchant:otp-request", (event, phone) => { trustedRenderer(event); return merchant.otpRequest(phone); });
  ipcMain.handle("merchant:otp-verify", async (event, { challengeId, code, scope }) => {
    trustedRenderer(event);
    return openMerchant(() => merchant.otpVerify(challengeId, code, scope));
  });
  ipcMain.handle("merchant:device-start", (event, scope) => { trustedRenderer(event); return merchant.deviceStart(scope); });
  ipcMain.handle("merchant:device-cancel", (event, code) => { trustedRenderer(event); merchant.deviceCancel(code); });
  ipcMain.handle("merchant:device-poll", async (event, code) => {
    trustedRenderer(event);
    return openMerchant(() => merchant.devicePoll(code));
  });
  ipcMain.handle("merchant:switch-shop", async (event, shopId) => {
    trustedRenderer(event);
    return openMerchant(() => merchant.switchShop(shopId));
  });
  ipcMain.handle("merchant:switch-pin", async (event, pin) => {
    trustedRenderer(event);
    const res = await merchant.switchStaffPin(pin);
    if (res.ok) await aotWorker.dispatch({ merchantRefresh: res.boot });
    return { ok: !!res.ok };
  });
  ipcMain.handle("merchant:sign-out", async (event) => {
    trustedRenderer(event);
    merchant.signOut();
    await aotWorker.dispatch({ merchantSignOut: true });
    sendToast("Déconnecté · mode formation actif");
    return { ok: true };
  });
  ipcMain.handle("merchant:refresh", async (event) => {
    trustedRenderer(event);
    await merchant.flushOfflineQueue(true);
    const res = await merchant.refreshSavedLive();
    if (res.ok) {
      await aotWorker.dispatch({ merchantRefresh: res.boot });
      const state = merchant.statusSummary();
      sendToast(state.storageError || state.pendingQueue || state.offlineSales?.pending.length || state.offlineSales?.held.length ? "Tickets en attente. Vérifiez la synchronisation." : "Synchronisation terminée");
    } else {
      sendToast("Synchronisation impossible (hors ligne)");
    }
    return { ok: !!res.ok };
  });
  ipcMain.handle("tpe:get", (event) => { trustedRenderer(event); return merchant.loadTpeConfig(); });
  ipcMain.handle("tpe:save", (event, cfg) => {
    trustedRenderer(event);
    const saved = merchant.saveTpeConfig(cfg);
    pushHardwareConfigToWorker();
    return saved;
  });
  ipcMain.handle("tpe:probe", async (event, { host, port }) => {
    trustedRenderer(event);
    return await probeTcpTarget(host, port || 8888);
  });
  ipcMain.handle("tpe:simulate", async (event, { cents, outcome }) => {
    trustedRenderer(event);
    return await aotWorker.simulateConcert(Number(cents || 1250), Number(outcome || 0));
  });
  ipcMain.handle("hardware:reprint-last", async (event) => {
    trustedRenderer(event);
    return await printSealedReceipt(lastReceipt(), { auto: false });
  });
  ipcMain.handle("hardware:kick-drawer", async (event) => {
    trustedRenderer(event);
    return await openCashDrawer();
  });
  ipcMain.handle("desktop:set-theme", async (event, theme) => {
    trustedRenderer(event);
    if (!THEMES.includes(theme)) throw new Error("Unknown theme");
    return await savePreference("theme", theme);
  });
  ipcMain.handle("desktop:exit-kiosk", async (event) => {
    trustedRenderer(event);
    return await savePreference("kiosk", false);
  });
  ipcMain.handle("desktop:open-preferences", (event, tab) => { trustedRenderer(event); openPreferences?.(tab); });

  // ── Remote Support IPC handlers ──────────────────────────────────────────
  ipcMain.handle("rs:start", (event, allow) => { trustedRenderer(event); return remoteSupport.start(!!allow); });
  ipcMain.handle("rs:stop", (event) => { trustedRenderer(event); return remoteSupport.stop(true); });
  ipcMain.handle("rs:control", (event, allow) => { trustedRenderer(event); remoteSupport.setControlGranted(!!allow); return remoteSupport.snapshot(); });
  ipcMain.on("rs:masked", (event, m) => { try { trustedRenderer(event); remoteSupport.setMasked(!!m); } catch {} });
  ipcMain.on("rs:rtc-signal", (event, msg) => { try { trustedRenderer(event); remoteSupport.onRendererRtcSignal(msg); } catch {} });
  ipcMain.handle("rs:media-source", async (event) => {
    trustedRenderer(event);
    try {
      if (win && !win.isDestroyed() && typeof win.getMediaSourceId === "function") return win.getMediaSourceId();
      const sources = await desktopCapturer.getSources({ types: ["window"] });
      const hit = sources.find((s) => s.name.includes("caisse.bzh"));
      return hit?.id || null;
    } catch {
      return null;
    }
  });

  // ── Auto-updater & Preferences ───────────────────────────────────────────
  const { autoUpdater } = electronUpdater;
  autoUpdater.logger = log;
  controller = new UpdateController(autoUpdater, { ...distribution.updates, canInstall });
  checkFromMenu = manualCheck(controller, app.getVersion(), (options) => {
    if (win && !win.isDestroyed()) return dialog.showMessageBox(win, options);
  });
  controller.on("state", () => buildMenu());

  applyKeepAwake();
  applyAutostart();
  syncCustomerDisplay();
  syncTray();
  openPreferences = registerPreferences(win, {
    snapshot: preferenceSnapshot,
    save: savePreference,
    printers: printersList,
    navigate: (name) => {
      if (name === "tpe") openHostModal("tpe");
      else if (name === "peripheriques") openPreferences("printing");
      else if (name === "labels") {
        focusTill();
        sendToast("Ouvrez Catalogue ou Stock dans la caisse pour préparer vos étiquettes");
      } else if (name === "labelHardware") openPreferences("labels");
    },
    print: printDemo,
    reprintLast: () => printSealedReceipt(lastReceipt(), { auto: false }),
    probeNetworkPrinter: () => probeTcpTarget(settings.networkPrinter?.host, settings.networkPrinter?.port || 9100),
    kickDrawer: () => openCashDrawer(),
    listTargets: async () => {
      const list = await targets.load();
      return list.map((t) => ({ ...t, use: portUse(t.port) }));
    },
    forgetTarget: (id) => targets.forget(id),
    systemStatus: () => {
      const m = merchant?.statusSummary() || {};
      const upd = controller?.snapshot() || {};
      return {
        version: app.getVersion(),
        electron: process.versions.electron,
        workerRunning: !!aotWorker?.started,
        workerBin: aotPaths ? path.basename(aotPaths.workerBin) : "",
        shopActive: !!m.active,
        shopName: m.shopName || "",
        shopId: m.shopId || "",
        offline: !!m.offline,
        pendingCount: (m.pendingQueue || 0) + (m.offlineSales?.pending?.length || 0),
        heldCount: m.offlineSales?.held?.length || 0,
        updatePhase: upd.phase || "disabled",
        updateVersion: upd.version || "",
        hasLastReceipt: !!lastReceipt(),
      };
    },
    checkUpdates: () => checkFromMenu?.(),
    restartWorker: () => restartAotWorker(),
    exportDiagnostics: (parent) => exportDiagnosticBundle(parent),
    exportConfig: (parent) => exportTillConfig(parent),
    importConfig: (parent) => importTillConfig(parent),
  });
  await buildMenu();
  controller.start();

  if (distribution.manualMacUpdates) {
    const checkManual = async () => {
      try {
        const r = await net.fetch("https://api.github.com/repos/benfavre/caisse-bzh-desktop/releases/latest", { headers: { accept: "application/vnd.github+json" } });
        if (!r.ok) return;
        const version = String((await r.json()).tag_name || "").replace(/^v/, "");
        if (isNewerVersion("v" + version, app.getVersion())) controller.setManual(version);
      } catch {}
    };
    setTimeout(checkManual, 15_000).unref?.();
  }

  setInterval(() => {
    if (merchant?.active() && net.isOnline()) merchant.flushOfflineQueue().catch(() => {});
  }, 30_000).unref?.();

  setInterval(() => {
    if (controller.snapshot().phase !== "ready") return;
    if (!nightlyInstallDue(new Date(), powerMonitor.getSystemIdleTime())) return;
    controller.install({ silent: true });
  }, 10 * 60_000).unref?.();

  // Operator PIN auto-lock after configured inactivity
  setInterval(() => {
    const mins = Number(settings.idleLockMinutes || 0);
    if (!mins || !merchant?.active() || !win || win.isDestroyed()) {
      idleLockTriggered = false;
      return;
    }
    const idleSec = powerMonitor.getSystemIdleTime();
    if (idleSec < 5) {
      idleLockTriggered = false;
    } else if (!idleLockTriggered && idleSec >= mins * 60) {
      idleLockTriggered = true;
      openHostModal("pin");
    }
  }, 15_000).unref?.();
});

app.on("before-quit", () => {
  service?.close();
  closeStation();
  remoteSupport?.stop(true);
  aotWorker?.close();
  if (customerWin && !customerWin.isDestroyed()) customerWin.destroy();
  if (tray) { tray.destroy(); tray = null; }
});
process.on("uncaughtException", (e) => log.error("uncaught", e));
app.on("window-all-closed", () => app.quit());
app.on("web-contents-created", (_e, contents) => {
  contents.on("will-attach-webview", (event) => event.preventDefault());
});
