const { contextBridge, ipcRenderer } = require('electron');

const HOME = /^http:\/\/app\.tycho\.localhost:\d+$/;

if (HOME.test(location.origin))
  contextBridge.exposeInMainWorld('tychoDesktop', {
    chooseFolder: (from) => ipcRenderer.invoke('choose-folder', from),
    showInFinder: (folder) => ipcRenderer.invoke('show-in-finder', folder),
    openAtLogin: () => ipcRenderer.invoke('open-at-login'),
    setOpenAtLogin: (on) => ipcRenderer.invoke('set-open-at-login', on),
    onCommand: (run) => {
      const listen = (_event, command) => run(command);
      ipcRenderer.on('command', listen);
      ipcRenderer.send('listening');
      return () => ipcRenderer.off('command', listen);
    },
  });
