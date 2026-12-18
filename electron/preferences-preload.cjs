const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("preferences", {
  read: () => ipcRenderer.invoke("preferences:read"),
  save: (key, value) => ipcRenderer.invoke("preferences:save", key, value),
  printers: () => ipcRenderer.invoke("preferences:printers"),
  pdf: () => ipcRenderer.invoke("preferences:pdf"),
  print: () => ipcRenderer.invoke("preferences:print"),
  labelTest: (pattern, pdf) => ipcRenderer.invoke("preferences:labelTest", pattern, pdf),
  configure: device => ipcRenderer.invoke("preferences:configure", device),
  onSection: show => ipcRenderer.on("preferences:section", (_, section) => show(section)),
});
