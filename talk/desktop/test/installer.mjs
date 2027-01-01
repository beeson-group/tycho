import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, globSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DIST, NAME, TALK_PACKAGE } from '../package.mjs';

const FOLDER = join(DIST, 'installer');
const { version, author, name } = TALK_PACKAGE;
const START_MS = 60_000;
const DEBUGGING_PORT = 9222;
const files = readdirSync(FOLDER);
const read = (command, ...args) => execFileSync(command, args, { encoding: 'utf8' }).trim();
const powershell = (command) => read('powershell.exe', '-NoProfile', '-Command', command);
const until = async (check, what) => {
  for (const end = Date.now() + START_MS; !(await check()); await new Promise((done) => setTimeout(done, 500)))
    assert.ok(Date.now() < end, `timed out waiting for ${what}`);
};
const setOpenAtLogin = async (on) => {
  const pages = await (await fetch(`http://127.0.0.1:${DEBUGGING_PORT}/json`)).json();
  const socket = new WebSocket(pages.find(({ url }) => url.startsWith('http://app.tycho.localhost:')).webSocketDebuggerUrl);
  await new Promise((opened) => (socket.onopen = opened));
  const params = { expression: `tychoDesktop.setOpenAtLogin(${on})`, awaitPromise: true, returnByValue: true };
  socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params }));
  const { data } = await new Promise((answered) => (socket.onmessage = answered));
  socket.close();
  return JSON.parse(data).result.result.value;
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

test(
  'the setup program installs the app, which starts and is opened at login, and the uninstall ends the open app and removes its shortcuts and its login item',
  { skip: process.platform !== 'win32' || !process.env.CI },
  async (t) => {
    const setup = `tycho-talk-${version}-windows-x64.exe`;
    const packed = files.find((file) => file.endsWith('-full.nupkg'));
    assert.deepEqual(files.toSorted(), ['RELEASES', packed, setup].toSorted());
    const installed = join(process.env.LOCALAPPDATA, name);
    const shortcuts = [
      join(homedir(), 'Desktop', `${NAME}.lnk`),
      join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', author, `${NAME}.lnk`),
    ];
    const loginItem = () =>
      powershell(
        `(Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run').PSObject.Properties.Value | Where-Object { $_ -like '*\\${name}\\*' }`,
      ).replaceAll('"', '');
    read(join(FOLDER, setup), '--silent');
    const [program] = globSync(`app-*/${NAME}.exe`, { cwd: installed });
    assert.ok(program, 'the installed app');
    assert.deepEqual(shortcuts.map(existsSync), [true, true]);
    const about = JSON.parse(
      powershell(`(Get-Item '${join(installed, program)}').VersionInfo | Select-Object ProductName, ProductVersion, CompanyName | ConvertTo-Json`),
    );
    assert.deepEqual(about, { ProductName: NAME, ProductVersion: version, CompanyName: author });
    const app = spawn(join(installed, program), [`--remote-debugging-port=${DEBUGGING_PORT}`], { stdio: 'inherit' });
    t.after(() => app.kill());
    await until(() => powershell(`(Get-Process -Id ${app.pid}).MainWindowTitle`) === NAME, 'the window of the app');
    const programOfEveryVersion = join(installed, `${NAME}.exe`);
    assert.ok(existsSync(programOfEveryVersion));
    assert.deepEqual([await setOpenAtLogin(true), loginItem()], [true, programOfEveryVersion]);
    assert.deepEqual([await setOpenAtLogin(false), loginItem()], [false, '']);
    assert.equal(await setOpenAtLogin(true), true);
    read(join(installed, 'Update.exe'), '--uninstall', '-s');
    assert.deepEqual([...shortcuts.map(existsSync), loginItem()], [false, false, '']);
    await until(() => app.exitCode !== null, 'the end of the app');
  },
);
