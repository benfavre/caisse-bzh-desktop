const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("station", {
  discover: () => ipcRenderer.invoke("service:discover"),
  join: data => ipcRenderer.invoke("service:join", data),
});
