const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("customerDisplay", Object.freeze({
  onUpdate: (cb) => {
    const fn = (_e, data) => cb(data);
    ipcRenderer.on("cd:update", fn);
    return () => ipcRenderer.removeListener("cd:update", fn);
  },
}));
