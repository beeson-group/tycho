import { app, dialog, safeStorage, screen, shell } from 'electron';
import { startDesktop } from './app.ts';
import { chooseFile } from './choose-file.ts';
import { isExportBrowser, startExportBrowser } from './export-browser.ts';
import { isSquirrelEvent, LOGIN_ITEM } from './squirrel.ts';
import { createUpdate } from './update.ts';

if (isExportBrowser()) startExportBrowser();
else if (isSquirrelEvent(process.argv[1]) || !app.requestSingleInstanceLock()) app.exit(0);
else
  startDesktop({
    visible: true,
    chooseFolder: async (window, from) => {
      const { canceled, filePaths } = await dialog.showOpenDialog(window, { defaultPath: from, properties: ['openDirectory', 'createDirectory'] });
      return canceled ? null : (filePaths[0] ?? null);
    },
    chooseFile,
    showInFinder: (folder) => shell.showItemInFolder(folder),
    openExternal: (url) => void shell.openExternal(url),
    keychain: {
      seal: async (text) => (await safeStorage.encryptStringAsync(text)).toString('base64'),
      open: async (sealed) => (await safeStorage.decryptStringAsync(Buffer.from(sealed, 'base64'))).result,
    },
    openAtLogin: () => app.getLoginItemSettings(LOGIN_ITEM).openAtLogin,
    setOpenAtLogin: (openAtLogin) => app.setLoginItemSettings({ ...LOGIN_ITEM, openAtLogin }),
    secondDisplay: (window) => {
      const { id } = screen.getDisplayMatching(window.getBounds());
      return screen.getAllDisplays().find((display) => display.id !== id) ?? null;
    },
    updates: createUpdate,
  }).catch((e: Error) => {
    process.stderr.write(`${e.stack ?? e.message}\n`);
    app.exit(1);
  });
