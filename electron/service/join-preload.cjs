const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("station", {
  resume: forget => ipcRenderer.invoke("service:resume", forget),
  discover: () => ipcRenderer.invoke("service:discover"),
  join: data => ipcRenderer.invoke("service:join", data),
});
