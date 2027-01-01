import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { createWindowsInstaller } from 'electron-winstaller';
import { makeDiskImage } from './disk-image.mjs';
import { APPS, DIST, NAME, TALK_PACKAGE } from './package.mjs';
import { diskImage, FULL_VERSION, macApp, TEAM_ID, WINDOWS_SETUP } from './releases.ts';

export const FOLDER = join(DIST, 'installer');
const TEMPLATE = join(import.meta.dirname, 'node_modules', 'electron-winstaller', 'template.nuspectemplate');
const DEVELOPER_ID = 'notarized and anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13]';

function checkSignature(app, team) {
  if (!team) throw new Error('TEAM_ID in releases.ts is empty, hence the signature of a full version cannot be checked');
  const requirement = `${DEVELOPER_ID} and certificate leaf[subject.OU] = "${team}"`;
  try {
    execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--check-notarization', `-R=${requirement}`, app], { stdio: 'pipe' });
  } catch (e) {
    throw new Error(`${app} is not signed by the team ${team} and notarized, as every full version has to be: ${e.stderr}`);
  }
}

const MAKE = {
  darwin: (folder, version, apps) =>
    Promise.all(
      Object.entries(apps).flatMap(([kind, app]) => [
        makeDiskImage(app, NAME, join(folder, diskImage(kind))),
        ...(kind === 'universal' ? [] : [promisify(execFile)('/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', app, join(folder, macApp(kind))])]),
      ]),
    ),
  win32: async (folder, version, { x64: app }) => {
    const template = join(folder, 'template');
    writeFileSync(template, readFileSync(TEMPLATE, 'utf8').replace(/^.*<iconUrl>.*\n/m, ''));
    await createWindowsInstaller({
      appDirectory: app,
      outputDirectory: folder,
      version,
      exe: `${NAME}.exe`,
      setupExe: WINDOWS_SETUP,
      setupIcon: join(app, 'resources', 'icon.ico'),
      nuspecTemplate: template,
      noMsi: true,
    });
    for (const file of ['RELEASES', 'template']) rmSync(join(folder, file));
  },
};

export async function makeInstaller(
  folder,
  { version = TALK_PACKAGE.version, apps = APPS, team = TEAM_ID, isTagged = process.env.GITHUB_EVENT_NAME === 'push' } = {},
) {
  for (const app of Object.values(apps)) if (!existsSync(app)) throw new Error(`${app} is missing, hence run npm run package first`);
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder);
  if (process.platform === 'darwin' && isTagged && FULL_VERSION.test(version)) for (const app of Object.values(apps)) checkSignature(app, team);
  await MAKE[process.platform](folder, version, apps);
}

if (import.meta.main) {
  await makeInstaller(FOLDER);
  process.stdout.write(`${FOLDER}\n`);
}
