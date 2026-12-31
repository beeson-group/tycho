import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, globSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DIST, NAME, TALK_PACKAGE } from '../package.mjs';

const FOLDER = join(DIST, 'installer');
const { version, author, name } = TALK_PACKAGE;
const START_MS = 60_000;
const files = readdirSync(FOLDER);
const read = (command, ...args) => execFileSync(command, args, { encoding: 'utf8' }).trim();
const powershell = (command) => read('powershell.exe', '-NoProfile', '-Command', command);
const until = async (check, what) => {
  for (const end = Date.now() + START_MS; !check(); await new Promise((done) => setTimeout(done, 500))) assert.ok(Date.now() < end, `timed out waiting for ${what}`);
};

test('the archive contains the signed app with the version of the release', { skip: process.platform !== 'darwin' }, () => {
  assert.deepEqual(files, [`tycho-talk-${version}-mac-${process.arch}.zip`]);
  const dir = mkdtempSync(join(tmpdir(), 'tycho-installer-'));
  try {
    read('/usr/bin/ditto', '-x', '-k', join(FOLDER, files[0]), dir);
    const app = join(dir, `${NAME}.app`);
    read('/usr/bin/codesign', '--verify', '--deep', '--strict', app);
    const plist = JSON.parse(read('/usr/bin/plutil', '-convert', 'json', '-o', '-', join(app, 'Contents', 'Info.plist')));
    assert.equal(plist.CFBundleIdentifier, 'talk.tycho.desktop');
    assert.equal(plist.CFBundleShortVersionString, version);
    assert.equal(plist.CFBundleVersion, version);
    assert.equal(read('/usr/bin/lipo', '-archs', join(app, 'Contents', 'MacOS', 'Electron')), process.arch === 'x64' ? 'x86_64' : process.arch);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the setup program installs the app, which starts, and the app is uninstalled again', { skip: process.platform !== 'win32' || !process.env.CI }, async () => {
  const setup = `tycho-talk-${version}-windows-x64.exe`;
  const packed = files.find((file) => file.endsWith('-full.nupkg'));
  assert.deepEqual(files.toSorted(), ['RELEASES', packed, setup].toSorted());
  const installed = join(process.env.LOCALAPPDATA, name);
  const shortcuts = [join(homedir(), 'Desktop', `${NAME}.lnk`), join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', author, `${NAME}.lnk`)];
  read(join(FOLDER, setup), '--silent');
  const [program] = globSync(`app-*/${NAME}.exe`, { cwd: installed });
  assert.ok(program, 'the installed app');
  assert.deepEqual(shortcuts.map(existsSync), [true, true]);
  const about = JSON.parse(powershell(`(Get-Item '${join(installed, program)}').VersionInfo | Select-Object ProductName, ProductVersion, CompanyName | ConvertTo-Json`));
  assert.deepEqual(about, { ProductName: NAME, ProductVersion: version, CompanyName: author });
  const app = spawn(join(installed, program), { stdio: 'inherit' });
  await until(() => powershell(`(Get-Process -Id ${app.pid}).MainWindowTitle`) === NAME, 'the window of the app');
  read('taskkill.exe', '/PID', String(app.pid), '/T', '/F');
  read(join(installed, 'Update.exe'), '--uninstall', '-s');
  await until(() => !existsSync(join(installed, program)), 'the end of the uninstall').catch((e) => {
    console.log(powershell(`Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like '${installed}*' } | Select-Object ProcessId, ParentProcessId, CommandLine | Format-List | Out-String -Width 400`));
    for (const log of [...globSync(join(process.env.LOCALAPPDATA, 'SquirrelTemp', '*.log')), ...globSync(join(installed, '**', '*.log'))]) console.log(log, readFileSync(log, 'utf8'));
    console.log(readdirSync(installed), shortcuts.map(existsSync));
    throw e;
  });
  assert.deepEqual(shortcuts.map(existsSync), [false, false]);
});
