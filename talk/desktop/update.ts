import { autoUpdater } from 'electron';
import { macVersion, NEWEST } from './releases.ts';

const HEADERS = { 'User-Agent': 'tycho.talk', 'Accept-Language': '*' };
let update: Promise<string | null> | null = null;

const ask = (address: string) =>
  new Promise<string | null>((done, fail) => {
    autoUpdater.removeAllListeners();
    autoUpdater.once('update-downloaded', (_event, _notes, version) => done(version));
    autoUpdater.once('update-not-available', () => done(null));
    autoUpdater.on('error', fail);
    if (process.platform === 'darwin') autoUpdater.setFeedURL({ url: `${address}/${macVersion(process.arch)}`, headers: HEADERS, serverType: 'json' });
    else autoUpdater.setFeedURL({ url: address });
    autoUpdater.checkForUpdates();
  });

export function downloadUpdate(address = NEWEST): Promise<string | null> {
  update ??= ask(address).then(
    (version) => {
      if (version === null) update = null;
      return version;
    },
    (e: Error) => {
      update = null;
      throw e;
    },
  );
  return update;
}
