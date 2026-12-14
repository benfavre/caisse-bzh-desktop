// preload.cjs — the only bridge between https://caisse.bzh and the desktop shell.
// Sandboxed; exposes a narrow API. The main process re-checks the calling page.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("caisseDesktop", {
  info: () => ipcRenderer.invoke("desktop:info"),
  recoveryState: (s) => ipcRenderer.invoke("recovery:state", s && {
    pending: s.pending, openTickets: s.openTickets, uncertain: s.uncertain,
    storageError: s.storageError, busy: s.busy, shiftOpen: s.shiftOpen,
  }),
  // Print the current page (the till's receipt / Z sheet uses print CSS).
  print: () => ipcRenderer.invoke("print:page"),
  printers: () => ipcRenderer.invoke("print:printers"),
  setPrinter: (name) => ipcRenderer.invoke("print:set-printer", String(name || "")),
  printTest: () => ipcRenderer.invoke("print:test"),
  // { autostart?, keepAwake?, kiosk?, startPage? } — re-validated in main.
  setOptions: (patch) => ipcRenderer.invoke("desktop:set", {
    autostart: typeof patch?.autostart === "boolean" ? patch.autostart : undefined,
    keepAwake: typeof patch?.keepAwake === "boolean" ? patch.keepAwake : undefined,
    kiosk: typeof patch?.kiosk === "boolean" ? patch.kiosk : undefined,
    startPage: typeof patch?.startPage === "string" ? patch.startPage : undefined,
  }),
  // Devices of the local network (1.4.0): raw TCP to a printer or a card
  // terminal the operator approved on this computer. Bytes travel as base64.
  hw: Object.freeze({
    caps: () => ipcRenderer.invoke("hw:caps"),
    tcp: (req) => ipcRenderer.invoke("hw:tcp", {
      host: typeof req?.host === "string" ? req.host.slice(0, 15) : "",
      port: Number.isInteger(req?.port) ? req.port : 0,
      data: typeof req?.data === "string" && req.data.length <= 700000 ? req.data : "",
      read: Number.isFinite(req?.read) ? Math.floor(req.read) : 0,
      timeoutMs: Number.isFinite(req?.timeoutMs) ? Math.floor(req.timeoutMs) : 8000,
      readTimeoutMs: Number.isFinite(req?.readTimeoutMs) ? Math.floor(req.readTimeoutMs) : 0,
      readIdleMs: Number.isFinite(req?.readIdleMs) ? Math.floor(req.readIdleMs) : 0,
    }),
    targets: () => ipcRenderer.invoke("hw:targets"),
    forget: (id) => ipcRenderer.invoke("hw:forget", String(id || "").slice(0, 30)),
    // 1.5.0: raw bytes to a printer installed on this computer (label printers,
    // printers with an OS driver only). The name must be one the OS lists.
    spoolRaw: (req) => ipcRenderer.invoke("hw:spool", {
      printer: typeof req?.printer === "string" ? req.printer.slice(0, 200) : "",
      data: typeof req?.data === "string" && req.data.length <= 700000 ? req.data : "",
    }),
  }),
  updateState: () => ipcRenderer.invoke("updates:state"),
  checkUpdates: () => ipcRenderer.invoke("updates:check"),
  installUpdate: () => ipcRenderer.invoke("updates:install"),
  onUpdate: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on("updates:state", listener);
    return () => ipcRenderer.removeListener("updates:state", listener);
  },
});

// The app's own copy of the offline journal of the till (offline selling,
// slice 4, journal.mjs): append-only, each entry's hash signed with a key the
// page cannot use. Every call answers a promise; main re-checks the page.
contextBridge.exposeInMainWorld("caisseLedger", {
  append: (shopId, entry) => ipcRenderer.invoke("ledger:append", String(shopId || ""), entry),
  sigs: (shopId, registerId, from, to) => ipcRenderer.invoke("ledger:sigs", String(shopId || ""), String(registerId || ""), Number(from) || 0, Number(to) || 0),
  pub: () => ipcRenderer.invoke("ledger:pub"),
  header: (shopId) => ipcRenderer.invoke("ledger:header", String(shopId || "")),
  setHeader: (shopId, h) => ipcRenderer.invoke("ledger:set-header", String(shopId || ""), h),
  head: (shopId, registerId) => ipcRenderer.invoke("ledger:head", String(shopId || ""), String(registerId || "")),
  range: (shopId, registerId, from, to) => ipcRenderer.invoke("ledger:range", String(shopId || ""), String(registerId || ""), Number(from) || 0, Number(to) || 0),
  prune: (shopId, registerId, upTo, beforeIso) => ipcRenderer.invoke("ledger:prune", String(shopId || ""), String(registerId || ""), Number(upTo) || 0, String(beforeIso || "")),
});
