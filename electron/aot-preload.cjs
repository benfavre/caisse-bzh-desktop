// aot-preload.cjs — Sandboxed bridge for the Pure AOT desktop renderer.
// No Node APIs or credentials ever touch the renderer.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("prismAot", Object.freeze({
  boot: (viewport) => ipcRenderer.invoke("aot:boot", viewport),
  resize: (viewport) => ipcRenderer.invoke("aot:resize", viewport),
  event: (ev) => ipcRenderer.invoke("aot:event", ev),
  action: (index, value) => ipcRenderer.invoke("aot:action", { index, value }),
  barcode: (code) => ipcRenderer.invoke("aot:barcode", String(code || "")),
  back: () => ipcRenderer.invoke("aot:back"),
  merchantReviewed: id => ipcRenderer.invoke("merchant:reviewed", id),
  merchantStatus: () => ipcRenderer.invoke("merchant:status"),
  webPublication: (scope, method, op, body) => ipcRenderer.invoke("merchant:publication", scope, method, op, body),
  merchantToday: scope => ipcRenderer.invoke("merchant:today", scope),
  openTodayModule: (scope, key) => ipcRenderer.invoke("merchant:today-open", scope, key),
  merchantShopLink: (link) => ipcRenderer.invoke("merchant:shop-link", link),
  merchantLogin: (email, password, scope) => ipcRenderer.invoke("merchant:login", { email, password, scope }),
  merchantOtpRequest: (phone) => ipcRenderer.invoke("merchant:otp-request", String(phone || "")),
  merchantOtpVerify: (challengeId, code, scope) => ipcRenderer.invoke("merchant:otp-verify", { challengeId, code, scope }),
  merchantDeviceStart: (scope) => ipcRenderer.invoke("merchant:device-start", scope),
  merchantDevicePoll: (code) => ipcRenderer.invoke("merchant:device-poll", String(code || "")),
  merchantDeviceCancel: (code) => ipcRenderer.invoke("merchant:device-cancel", String(code || "")),
  merchantSwitchShop: (shopId) => ipcRenderer.invoke("merchant:switch-shop", String(shopId || "")),
  merchantSwitchPin: (pin) => ipcRenderer.invoke("merchant:switch-pin", String(pin || "")),
  merchantSignOut: () => ipcRenderer.invoke("merchant:sign-out"),
  merchantRefresh: () => ipcRenderer.invoke("merchant:refresh"),
  tpeGet: () => ipcRenderer.invoke("tpe:get"),
  tpeSave: (cfg) => ipcRenderer.invoke("tpe:save", cfg),
  tpeProbe: (host, port) => ipcRenderer.invoke("tpe:probe", { host, port }),
  tpeSimulate: (cents, outcome) => ipcRenderer.invoke("tpe:simulate", { cents, outcome }),
  reprintLast: () => ipcRenderer.invoke("hardware:reprint-last"),
  kickDrawer: () => ipcRenderer.invoke("hardware:kick-drawer"),
  setTheme: (theme) => ipcRenderer.invoke("desktop:set-theme", theme),
  exitKiosk: () => ipcRenderer.invoke("desktop:exit-kiosk"),
  openPreferences: (tab) => ipcRenderer.invoke("desktop:open-preferences", tab),
  remoteSupportStart: (allowControl) => ipcRenderer.invoke("rs:start", !!allowControl),
  remoteSupportStop: () => ipcRenderer.invoke("rs:stop"),
  remoteSupportToggleControl: (allow) => ipcRenderer.invoke("rs:control", !!allow),
  remoteSupportSetMasked: (masked) => ipcRenderer.send("rs:masked", !!masked),
  remoteSupportSignal: (msg) => ipcRenderer.send("rs:rtc-signal", msg),
  remoteSupportMediaSource: () => ipcRenderer.invoke("rs:media-source"),
  onFrame: (cb) => {
    const fn = (_e, frame) => cb(frame);
    ipcRenderer.on("aot:frame", fn);
    return () => ipcRenderer.removeListener("aot:frame", fn);
  },
  onToast: (cb) => {
    const fn = (_e, msg) => cb(msg);
    ipcRenderer.on("aot:toast", fn);
    return () => ipcRenderer.removeListener("aot:toast", fn);
  },
  onTheme: (cb) => {
    const fn = (_e, theme) => cb(theme);
    ipcRenderer.on("aot:theme", fn);
    return () => ipcRenderer.removeListener("aot:theme", fn);
  },
  onPrefs: (cb) => {
    const fn = (_e, prefs) => cb(prefs);
    ipcRenderer.on("aot:prefs", fn);
    return () => ipcRenderer.removeListener("aot:prefs", fn);
  },
  onModal: (cb) => {
    const fn = (_e, modal) => cb(modal);
    ipcRenderer.on("aot:modal", fn);
    return () => ipcRenderer.removeListener("aot:modal", fn);
  },
  onRemoteState: (cb) => {
    const fn = (_e, state) => cb(state);
    ipcRenderer.on("rs:state", fn);
    return () => ipcRenderer.removeListener("rs:state", fn);
  },
  onRemoteOverlay: (cb) => {
    const fn = (_e, ev) => cb(ev);
    ipcRenderer.on("rs:overlay", fn);
    return () => ipcRenderer.removeListener("rs:overlay", fn);
  },
}));
