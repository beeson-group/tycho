import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, globSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { promisify } from 'node:util';
import { FOLDER, makeInstaller } from '../installer.mjs';
import { APPS, filesIn, NAME, packageApp, programOf, TALK_PACKAGE } from '../package.mjs';
import { versionFile } from '../publish.mjs';
import { macApp, updateFileOf, VERSION_FILE, WINDOWS_SETUP } from '../releases.ts';
import { serveRelease, throughRedirects } from './release-server.mjs';

const { version, author, name } = TALK_PACKAGE;
const NEWER = '99.0.0';
const OLDER = '0.0.1';
const START_MS = 60_000;
const ONE_PROCESSOR = Buffer.from('cffaedfe', 'hex');
const files = readdirSync(FOLDER);
const read = (command, ...args) => execFileSync(command, args, { encoding: 'utf8' }).trim();
const powershell = (command) => read('powershell.exe', '-NoProfile', '-Command', command);
const until = async (check, what) => {
  for (const end = Date.now() + START_MS; !check(); await new Promise((done) => setTimeout(done, 500)))
    assert.ok(Date.now() < end, `timed out waiting for ${what}`);
};
const plistOf = (app) => join(app, 'Contents', 'Info.plist');
const signForUpdate = (app) => read('/usr/bin/codesign', '--force', '--sign', '-', '--requirements', '=designated => identifier "talk.tycho.desktop"', app);
const updateItself = async (program, offered, file) => {
  const name = updateFileOf(offered);
  const { releases, asked, close } = await serveRelease(offered, { [VERSION_FILE]: versionFile(offered, [], [file]), [name]: { path: file } });
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'tycho-update-')));
  try {
    const env = { ...process.env, TYCHO_DESKTOP_TEST_DIR: dir, TYCHO_DESKTOP_TEST_RELEASES: releases };
    const { stdout, stderr } = await promisify(execFile)(program, [], { env, timeout: 2 * START_MS }).catch((e) => {
      throw new Error(`${e.message}\n${e.stdout}\n${asked().join('\n')}`);
    });
    const states = stdout.split('\n').flatMap((line) => (line.startsWith('{"status"') ? [JSON.parse(line).status] : []));
    const [, reason] = /^the update to \S+ failed: (.+)$/m.exec(stderr) ?? [];
    return { states: [...new Set(states)], asked: asked(), ...(reason && { reason }) };
  } finally {
    close();
    await until(() => (rmSync(dir, { recursive: true, force: true, maxRetries: 10 }), !existsSync(dir)), 'the end of the files of the app');
  }
};
const NOT_UPDATED = { states: ['none'], asked: throughRedirects(VERSION_FILE, 'latest') };
const updatedFrom = (name) => ({ states: ['newer', 'downloading', 'ready'], asked: [...throughRedirects(VERSION_FILE, 'latest'), ...throughRedirects(name)] });

const NOTICES = {
  reftable: [/Google LLC/],
  sha1dc: [/Marc Stevens/],
  xdiff: [/Davide Libenzi/, /GNU LESSER GENERAL PUBLIC LICENSE\s+Version 2\.1/],
};
function assertNotices(git, notices) {
  assert.match(readFileSync(join(git, 'LICENSE'), 'utf8'), /GNU GENERAL PUBLIC LICENSE\s+Version 2/);
  for (const [library, texts] of Object.entries(notices)) {
    const folder = join(git, 'licenses', library);
    const written = readdirSync(folder).map((file) => readFileSync(join(folder, file), 'utf8'));
    for (const text of texts) assert.match(written.join('\n'), text, library);
  }
}

describe('on macOS', { skip: process.platform !== 'darwin' }, () => {
  let dir;
  before(() => (dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'tycho-installer-')))));
  after(() => rmSync(dir, { recursive: true, force: true }));

  test('each archive contains the signed app with the version of the release, and the universal one is for both processors', () => {
    assert.deepEqual(files.toSorted(), Object.keys(APPS).map(macApp).toSorted());
    for (const kind of Object.keys(APPS)) {
      read('/usr/bin/ditto', '-x', '-k', join(FOLDER, macApp(kind)), join(dir, kind));
      const app = join(dir, kind, `${NAME}.app`);
      read('/usr/bin/codesign', '--verify', '--deep', '--strict', app);
      const plist = JSON.parse(read('/usr/bin/plutil', '-convert', 'json', '-o', '-', plistOf(app)));
      assert.equal(plist.CFBundleIdentifier, 'talk.tycho.desktop');
      assert.equal(plist.CFBundleShortVersionString, version.split('-')[0], 'macOS compares only versions of three numbers');
      assert.equal(plist.CFBundleVersion, version);
      assert.equal(plist.ElectronSquirrelPreventDowngrades, true);
      const names = kind === 'universal' ? ['arm64', 'x86_64'] : [process.arch === 'x64' ? 'x86_64' : process.arch];
      const inApp = filesIn(app);
      const git = ['git', 'git-remote-https'].map((name) => join(app, 'Contents', 'Helpers', name));
      for (const program of [programOf(app), ...git]) assert.deepEqual(read('/usr/bin/lipo', '-archs', program).split(' ').toSorted(), names, program);
      assertNotices(join(app, 'Contents', 'Resources', 'git'), NOTICES);
      assert.deepEqual(inApp.flatMap((file) => /v8_context_snapshot\.(.+)\.bin$/.exec(file)?.[1] ?? []).toSorted(), names);
      const forOne = inApp.filter((file) => readFileSync(file).subarray(0, 4).equals(ONE_PROCESSOR));
      assert.equal(forOne.length === 0, kind === 'universal', forOne.join());
    }
  });

  test('each program of the git inside the app is part of the signature of the app', () => {
    const verify = (app) => spawnSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app], { encoding: 'utf8' });
    for (const name of ['git', 'git-remote-https']) {
      const app = packageApp(join(dir, 'changed'));
      assert.equal(verify(app).status, 0);
      appendFileSync(join(app, 'Contents', 'Helpers', name), ' ');
      assert.match(verify(app).stderr, new RegExp(`/Contents/Helpers/${name}\n`));
    }
  });

  test('the archive of a full version is not made from an app without a Developer ID signature', async () => {
    const folder = join(dir, 'unsigned');
    for (const [kind, app] of Object.entries(APPS)) {
      await assert.rejects(makeInstaller(folder, { version: '1.2.3', apps: { [kind]: app } }), /is not signed with a Developer ID and notarized/);
      assert.deepEqual(readdirSync(folder), []);
    }
  });

  describe('the update of the app', { skip: !process.env.CI }, () => {
    const started = () => join(dir, 'update', 'started');
    const zipOf = (bundleVersion) => {
      const app = join(dir, bundleVersion, `${NAME}.app`);
      const about = join(app, 'Contents', 'Resources', 'app', 'package.json');
      cpSync(join(dir, 'one', `${NAME}.app`), app, { recursive: true, verbatimSymlinks: true });
      writeFileSync(about, JSON.stringify({ ...JSON.parse(readFileSync(about, 'utf8')), version: NEWER }));
      for (const key of ['CFBundleShortVersionString', 'CFBundleVersion']) read('/usr/bin/plutil', '-replace', key, '-string', bundleVersion, plistOf(app));
      signForUpdate(app);
      const zip = join(dir, bundleVersion, updateFileOf(NEWER));
      read('/usr/bin/ditto', '-c', '-k', '--sequesterRsrc', '--keepParent', app, zip);
      return zip;
    };
    const forTest = { main: 'desktop/test/update/main.ts', more: ['desktop/test'] };
    let app;
    before(() => {
      packageApp(join(dir, 'one'), forTest);
      app = packageApp(join(dir, 'update'), { ...forTest, universal: true });
      signForUpdate(app);
    });

    test('an app with a lower version in its bundle than the installed one is refused by macOS, also when a newer version is offered', async () => {
      const { reason, ...refused } = await updateItself(programOf(app), NEWER, zipOf(OLDER));
      assert.deepEqual(refused, { ...updatedFrom(updateFileOf(NEWER)), states: ['newer', 'downloading', 'ready', 'failed'] });
      assert.match(reason, /downgrade/i);
      assert.equal(existsSync(started()), false);
    });

    test('the universal app installs a newer version for its processor through the redirects of a release, and is started again', async () => {
      const zip = zipOf(NEWER);
      assert.deepEqual(await updateItself(programOf(app), OLDER, zip), NOT_UPDATED);
      assert.deepEqual(await updateItself(programOf(app), NEWER, zip), updatedFrom(updateFileOf(NEWER)));
      await until(() => existsSync(started()), 'the start of the installed update');
      assert.equal(readFileSync(started(), 'utf8'), NEWER);
    });
  });
});

describe('on Windows', { skip: process.platform !== 'win32' || !process.env.CI }, () => {
  const installed = join(process.env.LOCALAPPDATA ?? '', name);
  const shortcuts = [
    join(homedir(), 'Desktop', `${NAME}.lnk`),
    join(process.env.APPDATA ?? '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', author, `${NAME}.lnk`),
  ];
  const programs = () => globSync(`app-*/${NAME}.exe`, { cwd: installed }).map((program) => join(installed, program));
  const packed = files.find((file) => file.endsWith('-full.nupkg'));
  const icon = () => powershell(`(Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${name}').DisplayIcon`);
  const folderOfUpdate = join(installed, 'update');
  let app;

  test('the setup program installs the app, which starts, and has no address of an icon to request', async () => {
    assert.deepEqual(files.toSorted(), [packed, WINDOWS_SETUP].toSorted());
    const spec = read(join(process.env.SystemRoot, 'System32', 'tar.exe'), '-xOf', join(FOLDER, packed), `${name}.nuspec`);
    assert.match(spec, new RegExp(`<id>${name}</id>`));
    assert.doesNotMatch(spec, /iconUrl/i);
    read(join(FOLDER, WINDOWS_SETUP), '--silent');
    const [program] = programs();
    assert.ok(program, 'the installed app');
    assert.deepEqual(shortcuts.map(existsSync), [true, true]);
    assert.equal(icon(), program);
    const about = JSON.parse(powershell(`(Get-Item '${program}').VersionInfo | Select-Object ProductName, ProductVersion, CompanyName | ConvertTo-Json`));
    assert.deepEqual(about, { ProductName: NAME, ProductVersion: version, CompanyName: author });
    const git = join(program, '..', 'resources', 'git');
    assertNotices(git, { ...NOTICES, libidn2: [/Simon Josefsson/, /GNU LESSER GENERAL PUBLIC LICENSE\s+Version 3/, /Unicode, Inc\./] });
    for (const library of ['brotli', 'curl', 'gettext-runtime', 'libiconv', 'libidn2', 'libpsl', 'libssh2', 'libunistring', 'pcre2', 'zlib', 'zstd'])
      assert.ok(readdirSync(join(git, 'licenses', library)).length, library);
    app = spawn(program, { stdio: 'inherit' });
    await until(() => powershell(`(Get-Process -Id ${app.pid}).MainWindowTitle`) === NAME, 'the window of the app');
    app.kill();
    await until(() => app.exitCode !== null || app.signalCode !== null, 'the end of the app');
  });

  test('the app updates itself to a newer version through the redirects of a release, which is then started', async () => {
    const [program] = programs();
    const source = join(installed, program.slice(installed.length + 1).split('\\')[0], 'resources', 'app');
    cpSync(join(import.meta.dirname), join(source, 'desktop', 'test'), { recursive: true });
    const about = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'));
    writeFileSync(join(source, 'package.json'), JSON.stringify({ ...about, main: 'desktop/test/update/main.ts' }));
    const newer = mkdtempSync(join(tmpdir(), 'tycho-newer-'));
    await makeInstaller(join(newer, 'installer'), { version: NEWER });
    assert.deepEqual(await updateItself(program, OLDER, join(FOLDER, packed)), NOT_UPDATED);
    assert.deepEqual(await updateItself(program, NEWER, join(newer, 'installer', updateFileOf(NEWER))), updatedFrom(updateFileOf(NEWER)));
    const started = () => powershell(`(Get-Process | Where-Object MainWindowTitle -eq '${NAME}').Path`);
    await until(() => started() === join(installed, `app-${NEWER}`, `${NAME}.exe`), 'the window of the newer version');
    assert.equal(icon(), join(installed, `app-${NEWER}`, `${NAME}.exe`));
    assert.ok(existsSync(join(folderOfUpdate, updateFileOf(NEWER))));
    rmSync(newer, { recursive: true, force: true });
  });

  test('the uninstall ends the open app and removes its shortcuts', async () => {
    read(join(installed, 'Update.exe'), '--uninstall', '-s');
    assert.deepEqual(shortcuts.map(existsSync), [false, false]);
    assert.equal(existsSync(folderOfUpdate), false);
    await until(() => powershell(`@(Get-Process | Where-Object Path -like '${installed}\\app-*').Count`) === '0', 'the end of the app');
  });
});
