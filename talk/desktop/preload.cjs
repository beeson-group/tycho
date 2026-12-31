const { contextBridge, ipcRenderer } = require('electron');

const HOME = /^http:\/\/app\.tycho\.localhost:\d+$/;

if (HOME.test(location.origin))
  contextBridge.exposeInMainWorld('tychoDesktop', {
    chooseFolder: (from) => ipcRenderer.invoke('choose-folder', from),
    showInFinder: (folder) => ipcRenderer.invoke('show-in-finder', folder),
    openAtLogin: () => ipcRenderer.invoke('open-at-login'),
    setOpenAtLogin: (on) => ipcRenderer.invoke('set-open-at-login', on),
    cacheTalk: (id) => ipcRenderer.send('cache-talk', id),
    openTalk: (id, updateTheme) => ipcRenderer.send('open-talk', id, updateTheme),
    talkDrawn: (id) => ipcRenderer.send('talk-drawn', id),
    showHome: () => ipcRenderer.send('show-home'),
    onCommand: (run) => {
      const listen = (_event, command) => run(command);
      ipcRenderer.on('command', listen);
      ipcRenderer.send('listening');
      return () => ipcRenderer.off('command', listen);
    },
  });
