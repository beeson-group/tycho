import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createWindowsInstaller } from 'electron-winstaller';
import { APP, DIST, NAME, TALK_PACKAGE } from './package.mjs';
import { macApp, macVersion, macVersionFile, WINDOWS_SETUP } from './releases.ts';

export const FOLDER = join(DIST, 'installer');
const LOGO = `https://raw.githubusercontent.com/beeson-group/tycho/talk-v${TALK_PACKAGE.version}/talk/brand/logo.png`;

const MAKE = {
  darwin: (folder, version, app) => {
    execFileSync('/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', app, join(folder, macApp(process.arch))]);
    writeFileSync(join(folder, macVersion(process.arch)), macVersionFile(version, process.arch));
  },
  win32: (folder, version, app) =>
    createWindowsInstaller({
      appDirectory: app,
      outputDirectory: folder,
      version,
      exe: `${NAME}.exe`,
      setupExe: WINDOWS_SETUP,
      setupIcon: join(app, 'resources', 'icon.ico'),
      iconUrl: LOGO,
      noMsi: true,
    }),
};

export async function makeInstaller(folder, { version = TALK_PACKAGE.version, app = APP } = {}) {
  if (!existsSync(app)) throw new Error(`${app} is missing, hence run npm run package first`);
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder);
  await MAKE[process.platform](folder, version, app);
}

if (import.meta.main) {
  await makeInstaller(FOLDER);
  process.stdout.write(`${FOLDER}\n`);
}
