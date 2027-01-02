import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, globSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { promisify } from 'node:util';
import { FOLDER, makeInstaller } from '../installer.mjs';
import { APPS, filesIn, ICON, NAME, packageApp, programOf, TALK_PACKAGE } from '../package.mjs';
import { versionFile } from '../publish.mjs';
import { diskImage, macApp, updateFileOf, VERSION_FILE, WINDOWS_SETUP } from '../releases.ts';
import { serveRelease, throughRedirects } from './release-server.mjs';

const { version, author, name } = TALK_PACKAGE;
const NEWER = '99.0.0';
const OLDER = '0.0.1';
const START_MS = 60_000;
const CALL_MS = 120_000;
const RUNNER_ANSWERS_NO_ICON = process.arch === 'x64';
const DEBUGGING_PORT = 9222;
const ONE_PROCESSOR = Buffer.from('cffaedfe', 'hex');
const files = readdirSync(FOLDER);
const read = (command, ...args) => execFileSync(command, args, { encoding: 'utf8', timeout: CALL_MS, killSignal: 'SIGKILL' }).trim();
const powershell = (command) => read('powershell.exe', '-NoProfile', '-Command', command);
const until = async (check, what, found = () => '') => {
  for (const end = Date.now() + START_MS; !(await check()); await new Promise((done) => setTimeout(done, 500)))
    if (Date.now() >= end) assert.fail(`timed out waiting for ${what}\n${found()}`);
};
const inHome = async (call) => {
  const pages = await (await fetch(`http://127.0.0.1:${DEBUGGING_PORT}/json`)).json();
  const socket = new WebSocket(pages.find(({ url }) => url.startsWith('http://app.tycho.localhost:')).webSocketDebuggerUrl);
  await new Promise((opened) => (socket.onopen = opened));
  const params = { expression: `tychoDesktop.${call}`, awaitPromise: true, returnByValue: true };
  socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params }));
  const { data } = await new Promise((answered) => (socket.onmessage = answered));
  socket.close();
  return JSON.parse(data).result.result.value;
};
const plistOf = (app) => join(app, 'Contents', 'Info.plist');
const signForUpdate = (app) => read('/usr/bin/codesign', '--force', '--sign', '-', '--requirements', '=designated => identifier "talk.tycho.desktop"', app);
const updateItself = async (program, offered, file, given = {}) => {
  const name = updateFileOf(offered);
  const { releases, asked, close } = await serveRelease(offered, { [VERSION_FILE]: versionFile(offered, [], [file]), [name]: { path: file } });
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'tycho-update-')));
  try {
    const env = { ...process.env, TYCHO_DESKTOP_TEST_DIR: dir, TYCHO_DESKTOP_TEST_RELEASES: releases, ...given };
    const { stdout, stderr } = await promisify(execFile)(program, [], { env, timeout: 2 * START_MS }).catch((e) => {
      throw new Error(`${e.message}\n${e.stdout}\n${asked().join('\n')}`);
    });
    const told = stdout.split('\n').flatMap((line) => (line.startsWith('{"') ? [JSON.parse(line)] : []));
    const states = told.flatMap(({ status }) => status ?? []);
    const reasons = [...stderr.matchAll(/^the update to \S+ failed: (.+)$/gm)].map((found) => found[1]);
    const keptEdits = told.flatMap(({ edited, text }) => (edited ? [readFileSync(edited, 'utf8').includes(text)] : []));
    return { states: states.filter((status, k) => status !== 'downloading' || states[k - 1] !== status), asked: asked(), reasons, keptEdits };
  } finally {
    close();
    await until(() => (rmSync(dir, { recursive: true, force: true, maxRetries: 10 }), !existsSync(dir)), 'the end of the files of the app');
  }
};
const NOT_UPDATED = { states: ['none'], asked: throughRedirects(VERSION_FILE, 'latest'), reasons: [], keptEdits: [] };
const updatedFrom = (name) => ({
  states: ['newer', 'downloading', 'ready'],
  asked: [...throughRedirects(VERSION_FILE, 'latest'), ...throughRedirects(name)],
  reasons: [],
  keptEdits: [true],
});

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
const DRAWN = 256;
const BACKGROUND_AT = [128, 40];
const DRAW_ICON = `ObjC.import('AppKit');
function run([file, size, x, y, to]) {
  const [image, side] = [$.NSBitmapImageRep.alloc, Number(size)];
  const bits = image.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(null, side, side, 8, 4, true, false, $.NSDeviceRGBColorSpace, 0, 0);
  $.NSGraphicsContext.setCurrentContext($.NSGraphicsContext.graphicsContextWithBitmapImageRep(bits));
  const icon = file.endsWith('.icns') ? $.NSImage.alloc.initWithContentsOfFile(file) : $.NSWorkspace.sharedWorkspace.iconForFile(file);
  icon.drawInRect($.NSMakeRect(0, 0, side, side));
  $.NSGraphicsContext.currentContext.flushGraphics;
  bits.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $({})).writeToFileAtomically(to, true);
  const color = bits.colorAtXY(Number(x), Number(y));
  return JSON.stringify(['redComponent', 'greenComponent', 'blueComponent', 'alphaComponent'].map((part) => Math.round(255 * ObjC.unwrap(color[part]))));
}`;
const FIND_BACKGROUND = `ObjC.import('Foundation');
ObjC.bindFunction('CFURLCreateBookmarkDataFromAliasRecord', ['id', ['id', 'id']]);
function run([settings]) {
  const bytes = $.NSData.alloc.initWithBase64EncodedStringOptions(settings, 0);
  const alias = $.NSPropertyListSerialization.propertyListWithDataOptionsFormatError(bytes, 0, null, null).objectForKey('backgroundImageAlias');
  const bookmark = $.CFURLCreateBookmarkDataFromAliasRecord($(), alias);
  const withoutWindow = $.NSURLBookmarkResolutionWithoutUI | $.NSURLBookmarkResolutionWithoutMounting;
  return $.NSURL.URLByResolvingBookmarkDataOptionsRelativeToURLBookmarkDataIsStaleError(bookmark, withoutWindow, $(), null, null).path.js;
}`;
function backgroundIn(layout) {
  const at = layout.indexOf('icvpblob') + 'icvpblob'.length;
  const settings = layout.subarray(at + 4, at + 4 + layout.readUInt32BE(at));
  return read('/usr/bin/osascript', '-l', 'JavaScript', '-e', FIND_BACKGROUND, settings.toString('base64'));
}
function imagesIn(file) {
  const ico = readFileSync(file);
  return Array.from({ length: ico.readUInt16LE(4) }, (_, i) => {
    const [size, from] = [ico.readUInt32LE(6 + 16 * i + 8), ico.readUInt32LE(6 + 16 * i + 12)];
    return ico.subarray(from, from + size);
  });
}

describe('on macOS', { skip: process.platform !== 'darwin' }, () => {
  let dir;
  before(() => (dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'tycho-installer-')))));
  after(() => rmSync(dir, { recursive: true, force: true }));

  const checkApp = (app, kind) => {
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
    assert.equal(plist.CFBundleIconName, NAME);
    const drawn = RUNNER_ANSWERS_NO_ICON ? join(app, 'Contents', 'Resources', plist.CFBundleIconFile) : app;
    const [red, green, blue, alpha] = JSON.parse(
      read('/usr/bin/osascript', '-l', 'JavaScript', '-e', DRAW_ICON, drawn, DRAWN, ...BACKGROUND_AT, join(dir, 'icon.png')),
    );
    const [isLilac, isBlack] = [blue > 240 && blue - green > 10 && red > green, Math.max(red, green, blue) < 10];
    assert.ok(alpha === 255 && (isLilac || isBlack), `the background of the icon has the color ${[red, green, blue, alpha]}`);
  };

  test('the archive, with which the app updates itself, contains the signed app with the version of the release', () => {
    assert.deepEqual(files.toSorted(), [macApp(process.arch), ...Object.keys(APPS).map(diskImage)].toSorted());
    read('/usr/bin/ditto', '-x', '-k', join(FOLDER, macApp(process.arch)), join(dir, 'archive'));
    checkApp(join(dir, 'archive', `${NAME}.app`), process.arch);
  });

  for (const kind of Object.keys(APPS))
    test(`the disk image (${kind}) is mounted with the signed app, a link to Applications, and the places of both`, () => {
      const volume = join(dir, `volume-${kind}`);
      mkdirSync(volume);
      read('/usr/bin/hdiutil', 'attach', join(FOLDER, diskImage(kind)), '-readonly', '-nobrowse', '-mountpoint', volume);
      try {
        const shown = readdirSync(volume).filter((file) => !/^\.(fseventsd|Trashes)$/.test(file));
        assert.deepEqual(shown.toSorted(), ['.DS_Store', '.background.tiff', 'Applications', `${NAME}.app`]);
        assert.equal(readlinkSync(join(volume, 'Applications')), '/Applications');
        const layout = readFileSync(join(volume, '.DS_Store'));
        for (const file of ['Applications', `${NAME}.app`]) assert.ok(layout.includes(Buffer.concat([Buffer.from(file, 'utf16le').swap16(), Buffer.from('Iloc')])), file);
        assert.equal(backgroundIn(layout), join(realpathSync.native(volume), '.background.tiff'));
        checkApp(join(volume, `${NAME}.app`), kind);
      } finally {
        read('/usr/bin/hdiutil', 'detach', volume, '-force');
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

  test('in the run of a tag, the files of a full version are made only from an app that is signed by the team of tycho.talk', async () => {
    const folder = join(dir, 'unsigned');
    const signed = { version: '1.2.3', isTagged: true };
    for (const [kind, app] of Object.entries(APPS)) {
      const notSigned = /is not signed by the team ABCDE12345 and notarized.*failed to satisfy specified code requirement/s;
      await assert.rejects(makeInstaller(folder, { ...signed, apps: { [kind]: app }, team: 'ABCDE12345' }), notSigned);
      assert.deepEqual(readdirSync(folder), []);
    }
    const apps = { arm64: join(dir, 'small', `${NAME}.app`) };
    mkdirSync(apps.arm64, { recursive: true });
    await assert.rejects(makeInstaller(folder, { ...signed, apps, team: '' }), /TEAM_ID in releases\.ts is empty/);
    await makeInstaller(folder, { ...signed, apps, team: '', isTagged: false });
    assert.deepEqual(readdirSync(folder).toSorted(), [diskImage('arm64'), macApp('arm64')]);
  });

  describe('the update of the app', { skip: !process.env.CI }, () => {
    const started = (folder = 'update') => join(dir, folder, 'started');
    const zipOf = (bundleVersion) => {
      const zip = join(dir, bundleVersion, updateFileOf(NEWER));
      if (existsSync(zip)) return zip;
      const app = join(dir, bundleVersion, `${NAME}.app`);
      const about = join(app, 'Contents', 'Resources', 'app', 'package.json');
      cpSync(join(dir, 'one', `${NAME}.app`), app, { recursive: true, verbatimSymlinks: true });
      writeFileSync(about, JSON.stringify({ ...JSON.parse(readFileSync(about, 'utf8')), version: NEWER }));
      for (const key of ['CFBundleShortVersionString', 'CFBundleVersion']) read('/usr/bin/plutil', '-replace', key, '-string', bundleVersion, plistOf(app));
      signForUpdate(app);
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

    test('an app with a lower version in its bundle than the installed one is refused by macOS, also at a second try, and when a newer version is offered', async () => {
      const { reasons, ...refused } = await updateItself(programOf(app), NEWER, zipOf(OLDER));
      const { states, asked } = updatedFrom(updateFileOf(NEWER));
      assert.deepEqual(refused, { states: [...states, 'installFailed', 'installFailed'], asked, keptEdits: [] });
      assert.deepEqual(
        reasons.map((reason) => /downgrade/i.test(reason)),
        [true, true],
        reasons.join('\n'),
      );
      assert.equal(existsSync(started()), false);
    });

    test('the universal app installs a newer version for its processor through the redirects of a release, and is started again with the last edit on the disk', async () => {
      const zip = zipOf(NEWER);
      assert.deepEqual(await updateItself(programOf(app), OLDER, zip), NOT_UPDATED);
      assert.deepEqual(await updateItself(programOf(app), NEWER, zip), updatedFrom(updateFileOf(NEWER)));
      await until(() => existsSync(started()), 'the start of the installed update');
      assert.equal(readFileSync(started(), 'utf8'), NEWER);
    });

    test('a newer version is installed and started also when the page of the talk in front is blocked', async () => {
      const blocked = join(dir, 'blocked', `${NAME}.app`);
      cpSync(join(dir, 'one', `${NAME}.app`), blocked, { recursive: true, verbatimSymlinks: true });
      signForUpdate(blocked);
      assert.deepEqual(await updateItself(programOf(blocked), NEWER, zipOf(NEWER), { TYCHO_DESKTOP_TEST_BLOCKED: 'true' }), updatedFrom(updateFileOf(NEWER)));
      await until(() => existsSync(started('blocked')), 'the start of the installed update');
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
  const programOfEveryVersion = join(installed, `${NAME}.exe`);
  const loginItem = () =>
    powershell(
      `(Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run').PSObject.Properties.Value | Where-Object { $_ -like '*\\${name}\\*' }`,
    ).replaceAll('"', '');
  const open = (program) => spawn(program, [`--remote-debugging-port=${DEBUGGING_PORT}`], { stdio: 'inherit' });
  const inApp = `Get-Process | Where-Object Path -like '${installed}\\app-*'`;
  const isEnded = () => powershell(`@(${inApp}).Count`) === '0';
  const endApp = () => powershell(`${inApp} | Stop-Process -Force -ErrorAction SilentlyContinue; exit 0`);
  const found = () =>
    [
      powershell(
        [
          `Get-CimInstance Win32_Process | Where-Object ExecutablePath -like '${installed}\\*' | Format-List ProcessId, CreationDate, CommandLine`,
          `Get-Process | Where-Object MainWindowTitle | Format-List Id, StartTime, Responding, MainWindowTitle, Path`,
          `Get-WinEvent -FilterHashtable @{ LogName = 'Application'; Level = 1, 2; StartTime = (Get-Date).AddMinutes(-5) } -ErrorAction SilentlyContinue | Format-List TimeCreated, ProviderName, Message`,
          'exit 0',
        ].join('; '),
      ),
      ...globSync('*.log', { cwd: installed }).map((log) => `${log}\n${readFileSync(join(installed, log), 'utf8').slice(-4000)}`),
    ].join('\n');
  after(endApp);

  test('the setup program installs the app, which starts, is opened at login, and has no address of an icon to request', async () => {
    assert.deepEqual(files.toSorted(), [packed, WINDOWS_SETUP].toSorted());
    const spec = read(join(process.env.SystemRoot, 'System32', 'tar.exe'), '-xOf', join(FOLDER, packed), `${name}.nuspec`);
    assert.match(spec, new RegExp(`<id>${name}</id>`));
    assert.doesNotMatch(spec, /iconUrl/i);
    read(join(FOLDER, WINDOWS_SETUP), '--silent');
    const [program] = programs();
    assert.ok(program, 'the installed app');
    const sizes = imagesIn(join(ICON, `${NAME}.ico`));
    assert.equal(sizes.length, 9);
    for (const file of [program, join(FOLDER, WINDOWS_SETUP)])
      assert.ok(
        sizes.every((image) => readFileSync(file).includes(image)),
        `the icon of ${file}`,
      );
    assert.deepEqual(shortcuts.map(existsSync), [true, true]);
    assert.equal(icon(), program);
    const about = JSON.parse(powershell(`(Get-Item '${program}').VersionInfo | Select-Object ProductName, ProductVersion, CompanyName | ConvertTo-Json`));
    assert.deepEqual(about, { ProductName: NAME, ProductVersion: version, CompanyName: author });
    const git = join(program, '..', 'resources', 'git');
    assertNotices(git, { ...NOTICES, libidn2: [/Simon Josefsson/, /GNU LESSER GENERAL PUBLIC LICENSE\s+Version 3/, /Unicode, Inc\./] });
    for (const library of ['brotli', 'curl', 'gettext-runtime', 'libiconv', 'libidn2', 'libpsl', 'libssh2', 'libunistring', 'pcre2', 'zlib', 'zstd'])
      assert.ok(readdirSync(join(git, 'licenses', library)).length, library);
    const app = open(program);
    await until(() => powershell(`(Get-Process -Id ${app.pid}).MainWindowTitle`) === NAME, 'the window of the app', found);
    assert.deepEqual([await inHome('setOpenAtLogin(true)'), loginItem()], [true, programOfEveryVersion]);
    assert.deepEqual([await inHome('setOpenAtLogin(false)'), loginItem()], [false, '']);
    assert.equal(await inHome('setOpenAtLogin(true)'), true);
    app.kill();
    await until(isEnded, 'the end of the app');
  });

  test('the app updates itself to a newer version through the redirects of a release, which is then started with the last edit on the disk, also at login', async () => {
    const [program] = programs();
    const source = join(installed, program.slice(installed.length + 1).split('\\')[0], 'resources', 'app');
    cpSync(join(import.meta.dirname), join(source, 'desktop', 'test'), { recursive: true });
    const about = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'));
    writeFileSync(join(source, 'package.json'), JSON.stringify({ ...about, main: 'desktop/test/update/main.ts' }));
    const newer = mkdtempSync(join(tmpdir(), 'tycho-newer-'));
    const app = packageApp(join(newer, 'app'), { main: 'desktop/test/update/steps.ts', more: ['desktop/test'] });
    await makeInstaller(join(newer, 'installer'), { version: NEWER, apps: { x64: app } });
    assert.deepEqual(await updateItself(program, OLDER, join(FOLDER, packed)), NOT_UPDATED);
    assert.deepEqual(await updateItself(program, NEWER, join(newer, 'installer', updateFileOf(NEWER))), updatedFrom(updateFileOf(NEWER)));
    const newerProgram = join(installed, `app-${NEWER}`, `${NAME}.exe`);
    const withWindow = `Get-Process | Where-Object MainWindowTitle -eq '${NAME}'`;
    const isNewerOpen = () => powershell(`(${withWindow}).Path`) === newerProgram;
    await until(isNewerOpen, 'the window of the newer version', found);
    assert.equal(icon(), newerProgram);
    assert.ok(existsSync(join(folderOfUpdate, updateFileOf(NEWER))));
    rmSync(newer, { recursive: true, force: true });
    endApp();
    await until(isEnded, 'the end of the newer version');
    open(loginItem());
    await until(isNewerOpen, 'the window of the newer version, opened as at login', found);
    assert.equal(await inHome('openAtLogin()'), true);
  });

  test('the uninstall ends the open app and removes its shortcuts and its login item', async () => {
    read(join(installed, 'Update.exe'), '--uninstall', '-s');
    assert.deepEqual([...shortcuts.map(existsSync), loginItem()], [false, false, '']);
    assert.equal(existsSync(folderOfUpdate), false);
    await until(isEnded, 'the end of the app');
  });
});
