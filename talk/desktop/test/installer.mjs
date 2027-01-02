import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, globSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { DIST, ICON, NAME, TALK_PACKAGE } from '../package.mjs';

const FOLDER = join(DIST, 'installer');
const { version, author, name } = TALK_PACKAGE;
const START_MS = 60_000;
const CALL_MS = 120_000;
const RUNNER_ANSWERS_NO_ICON = process.arch === 'x64';
const DEBUGGING_PORT = 9222;
const files = readdirSync(FOLDER);
const read = (command, ...args) => execFileSync(command, args, { encoding: 'utf8', timeout: CALL_MS, killSignal: 'SIGKILL' }).trim();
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
  const [image, archive] = ['dmg', 'zip'].map((ending) => `tycho-talk-${version}-mac-${process.arch}.${ending}`);
  let dir;
  before(() => (dir = mkdtempSync(join(tmpdir(), 'tycho-installer-'))));
  after(() => rmSync(dir, { recursive: true, force: true }));
  const checkApp = (app) => {
    read('/usr/bin/codesign', '--verify', '--deep', '--strict', app);
    const plist = JSON.parse(read('/usr/bin/plutil', '-convert', 'json', '-o', '-', join(app, 'Contents', 'Info.plist')));
    assert.equal(plist.CFBundleIdentifier, 'talk.tycho.desktop');
    assert.equal(plist.CFBundleShortVersionString, version);
    assert.equal(plist.CFBundleVersion, version);
    assert.equal(read('/usr/bin/lipo', '-archs', join(app, 'Contents', 'MacOS', 'Electron')), process.arch === 'x64' ? 'x86_64' : process.arch);
    assert.equal(plist.CFBundleIconName, NAME);
    const drawn = RUNNER_ANSWERS_NO_ICON ? join(app, 'Contents', 'Resources', plist.CFBundleIconFile) : app;
    const [red, green, blue, alpha] = JSON.parse(
      read('/usr/bin/osascript', '-l', 'JavaScript', '-e', DRAW_ICON, drawn, DRAWN, ...BACKGROUND_AT, join(dir, 'icon.png')),
    );
    const [isLilac, isBlack] = [blue > 240 && blue - green > 10 && red > green, Math.max(red, green, blue) < 10];
    assert.ok(alpha === 255 && (isLilac || isBlack), `the background of the icon has the color ${[red, green, blue, alpha]}`);
  };

  test('the archive contains the signed app with the version of the release', () => {
    assert.deepEqual(files.toSorted(), [image, archive]);
    read('/usr/bin/ditto', '-x', '-k', join(FOLDER, archive), dir);
    checkApp(join(dir, `${NAME}.app`));
  });

  test('the disk image is mounted with the signed app, a link to Applications, and the places of both', () => {
    const volume = join(dir, 'volume');
    mkdirSync(volume);
    read('/usr/bin/hdiutil', 'attach', join(FOLDER, image), '-readonly', '-nobrowse', '-mountpoint', volume);
    try {
      const shown = readdirSync(volume).filter((file) => !/^\.(fseventsd|Trashes)$/.test(file));
      assert.deepEqual(shown.toSorted(), ['.DS_Store', '.background.tiff', 'Applications', `${NAME}.app`]);
      assert.equal(readlinkSync(join(volume, 'Applications')), '/Applications');
      const layout = readFileSync(join(volume, '.DS_Store'));
      for (const file of ['Applications', `${NAME}.app`]) assert.ok(layout.includes(Buffer.concat([Buffer.from(file, 'utf16le').swap16(), Buffer.from('Iloc')])), file);
      assert.equal(backgroundIn(layout), join(realpathSync.native(volume), '.background.tiff'));
      checkApp(join(volume, `${NAME}.app`));
    } finally {
      read('/usr/bin/hdiutil', 'detach', volume, '-force');
    }
  });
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
    const sizes = imagesIn(join(ICON, `${NAME}.ico`));
    assert.equal(sizes.length, 9);
    for (const file of [join(installed, program), join(FOLDER, setup)])
      assert.ok(
        sizes.every((image) => readFileSync(file).includes(image)),
        `the icon of ${file}`,
      );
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
