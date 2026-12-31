import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, globSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { promisify } from 'node:util';
import { FOLDER, makeInstaller } from '../installer.mjs';
import { NAME, packageApp, programOf, TALK_PACKAGE } from '../package.mjs';
import { addressOf, macApp, macVersion, macVersionFile, WINDOWS_SETUP } from '../releases.ts';
import { serveRelease } from './release-server.mjs';

const { version, author, name } = TALK_PACKAGE;
const NEWER = '99.0.0';
const START_MS = 60_000;
const files = readdirSync(FOLDER);
const read = (command, ...args) => execFileSync(command, args, { encoding: 'utf8' }).trim();
const powershell = (command) => read('powershell.exe', '-NoProfile', '-Command', command);
const until = async (check, what) => {
  for (const end = Date.now() + START_MS; !check(); await new Promise((done) => setTimeout(done, 500)))
    assert.ok(Date.now() < end, `timed out waiting for ${what}`);
};
const askForUpdate = async (program, address) => {
  const { stdout } = await promisify(execFile)(program, [], { env: { ...process.env, TYCHO_DESKTOP_TEST_ADDRESS: address } });
  return JSON.parse(stdout.trim().split('\n').at(-1));
};
const askedFor = (requests) => requests.map(({ place, name }) => `${place}/${name}`);
const throughRedirects = (file) => [`latest/${file}`, `download/${file}`, `files/${file}`];

describe('on macOS', { skip: process.platform !== 'darwin' }, () => {
  let dir;
  before(() => (dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'tycho-installer-')))));
  after(() => rmSync(dir, { recursive: true, force: true }));

  test('the archive contains the signed app with the version of the release, and its address is in the file of the version', () => {
    assert.deepEqual(files.toSorted(), [macVersion(process.arch), macApp(process.arch)]);
    read('/usr/bin/ditto', '-x', '-k', join(FOLDER, macApp(process.arch)), dir);
    const app = join(dir, `${NAME}.app`);
    read('/usr/bin/codesign', '--verify', '--deep', '--strict', app);
    const plist = JSON.parse(read('/usr/bin/plutil', '-convert', 'json', '-o', '-', join(app, 'Contents', 'Info.plist')));
    assert.equal(plist.CFBundleIdentifier, 'talk.tycho.desktop');
    assert.equal(plist.CFBundleShortVersionString, version);
    assert.equal(plist.CFBundleVersion, version);
    assert.equal(read('/usr/bin/lipo', '-archs', programOf(app)), process.arch === 'x64' ? 'x86_64' : process.arch);
    const { currentRelease, releases } = JSON.parse(readFileSync(join(FOLDER, macVersion(process.arch)), 'utf8'));
    assert.equal(currentRelease, version);
    assert.deepEqual(releases, [{ version, updateTo: { version, name: version, url: `${addressOf(version)}/${macApp(process.arch)}` } }]);
  });

  test('the app downloads and installs a newer version of the same signature through the redirects of a release', { skip: !process.env.CI }, async () => {
    const app = packageApp(join(dir, 'update'), { main: 'desktop/test/update/main.ts', more: ['desktop/test'] });
    const zip = join(dir, macApp(process.arch));
    read('/usr/bin/ditto', '-c', '-k', '--sequesterRsrc', '--keepParent', app, zip);
    const filesAt = (offered) => (address) => ({
      [macVersion(process.arch)]: macVersionFile(offered, process.arch, address),
      [macApp(process.arch)]: { path: zip },
    });
    for (const [offered, answer, asked] of [
      [version, null, throughRedirects(macVersion(process.arch))],
      [NEWER, NEWER, [...throughRedirects(macVersion(process.arch)), ...throughRedirects(macApp(process.arch)).slice(1)]],
    ]) {
      const { address, requests, close } = await serveRelease(filesAt(offered));
      const folder = statSync(app).ino;
      try {
        assert.deepEqual(await askForUpdate(programOf(app), address), { version: answer });
      } finally {
        close();
      }
      assert.deepEqual(askedFor(requests), asked);
      const { host, connection, ...sent } = requests[0].headers;
      assert.deepEqual(sent, { accept: 'application/json', 'accept-encoding': 'gzip, deflate', 'accept-language': '*', 'user-agent': 'tycho.talk' });
      if (answer) await until(() => existsSync(app) && statSync(app).ino !== folder, 'the installed update');
    }
  });
});

describe('on Windows', { skip: process.platform !== 'win32' || !process.env.CI }, () => {
  const installed = join(process.env.LOCALAPPDATA ?? '', name);
  const shortcuts = [
    join(homedir(), 'Desktop', `${NAME}.lnk`),
    join(process.env.APPDATA ?? '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', author, `${NAME}.lnk`),
  ];
  const programs = () => globSync(`app-*/${NAME}.exe`, { cwd: installed }).map((program) => join(installed, program));
  let app;

  test('the setup program installs the app, which starts', async () => {
    const packed = files.find((file) => file.endsWith('-full.nupkg'));
    assert.deepEqual(files.toSorted(), ['RELEASES', packed, WINDOWS_SETUP].toSorted());
    read(join(FOLDER, WINDOWS_SETUP), '--silent');
    const [program] = programs();
    assert.ok(program, 'the installed app');
    assert.deepEqual(shortcuts.map(existsSync), [true, true]);
    const about = JSON.parse(powershell(`(Get-Item '${program}').VersionInfo | Select-Object ProductName, ProductVersion, CompanyName | ConvertTo-Json`));
    assert.deepEqual(about, { ProductName: NAME, ProductVersion: version, CompanyName: author });
    app = spawn(program, { stdio: 'inherit' });
    await until(() => powershell(`(Get-Process -Id ${app.pid}).MainWindowTitle`) === NAME, 'the window of the app');
    app.kill();
    await until(() => app.exitCode !== null || app.signalCode !== null, 'the end of the app');
  });

  test('the app downloads and installs a newer version through the redirects of a release, which is started next', async () => {
    const [program] = programs();
    const source = join(installed, program.slice(installed.length + 1).split('\\')[0], 'resources', 'app');
    cpSync(join(import.meta.dirname), join(source, 'desktop', 'test'), { recursive: true });
    const about = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'));
    writeFileSync(join(source, 'package.json'), JSON.stringify({ ...about, main: 'desktop/test/update/main.ts' }));
    const newer = mkdtempSync(join(tmpdir(), 'tycho-newer-'));
    await makeInstaller(join(newer, 'installer'), { version: NEWER });
    for (const [folder, answer] of [
      [FOLDER, null],
      [join(newer, 'installer'), NEWER],
    ]) {
      const released = readdirSync(folder);
      const { address, requests, close } = await serveRelease(() => Object.fromEntries(released.map((file) => [file, { path: join(folder, file) }])));
      try {
        assert.deepEqual(await askForUpdate(program, address), { version: answer });
      } finally {
        close();
      }
      const { host, connection, ...sent } = requests[0].headers;
      assert.deepEqual(sent, {});
      assert.deepEqual([...new URLSearchParams(requests[0].search).keys()], ['id', 'localVersion', 'arch']);
      const packed = released.find((file) => file.endsWith('-full.nupkg'));
      const asked = askedFor(requests);
      assert.deepEqual(asked.slice(0, 3), throughRedirects('RELEASES'));
      assert.deepEqual(asked.filter((file) => file.endsWith(packed)), answer ? throughRedirects(packed) : []);
    }
    assert.ok(programs().includes(join(installed, `app-${NEWER}`, `${NAME}.exe`)), 'the folder of the newer version');
    app = spawn(join(installed, `${NAME}.exe`), { stdio: 'inherit' });
    const started = () => powershell(`(Get-Process | Where-Object MainWindowTitle -eq '${NAME}').Path`);
    await until(() => started() === join(installed, `app-${NEWER}`, `${NAME}.exe`), 'the window of the newer version');
    rmSync(newer, { recursive: true, force: true });
  });

  test('the uninstall ends the open app and removes its shortcuts', async () => {
    read(join(installed, 'Update.exe'), '--uninstall', '-s');
    assert.deepEqual(shortcuts.map(existsSync), [false, false]);
    await until(() => powershell(`@(Get-Process | Where-Object Path -like '${installed}\\app-*').Count`) === '0', 'the end of the app');
  });
});
