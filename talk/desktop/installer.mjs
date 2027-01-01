import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { createWindowsInstaller } from 'electron-winstaller';
import { makeDiskImage } from './disk-image.mjs';
import { APP, DIST, NAME, TALK_PACKAGE } from './package.mjs';

const { version } = TALK_PACKAGE;
const FOLDER = join(DIST, 'installer');
const LOGO = `https://raw.githubusercontent.com/beeson-group/tycho/talk-v${version}/talk/brand/logo.png`;

const nameOf = (system, ending) => `tycho-talk-${version}-${system}-${process.arch}.${ending}`;

const MAKE = {
  darwin: () =>
    Promise.all([
      promisify(execFile)('/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', APP, join(FOLDER, nameOf('mac', 'zip'))]),
      makeDiskImage(APP, NAME, join(FOLDER, nameOf('mac', 'dmg'))),
    ]),
  win32: () =>
    createWindowsInstaller({
      appDirectory: APP,
      outputDirectory: FOLDER,
      exe: `${NAME}.exe`,
      setupExe: nameOf('windows', 'exe'),
      setupIcon: join(APP, 'resources', 'icon.ico'),
      iconUrl: LOGO,
      noMsi: true,
    }),
};

if (!existsSync(APP)) throw new Error(`${APP} is missing, hence run npm run package first`);
rmSync(FOLDER, { recursive: true, force: true });
mkdirSync(FOLDER);
await MAKE[process.platform]();
process.stdout.write(`${FOLDER}\n`);
