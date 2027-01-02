import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, globSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import 'electron';
import { engineIn } from '../src/edit/figure-offers.ts';
import { REGISTRATION, registrationIn } from './registration.ts';

const IDENTIFIER = 'talk.tycho.desktop';
export const NAME = 'tycho.talk';
const HERE = import.meta.dirname;
const TALK = resolve(HERE, '..');
export const ICON = join(HERE, 'icon');
const ELECTRON = join(HERE, 'node_modules', 'electron', 'dist');
const DUGITE = join(HERE, 'node_modules', 'dugite');
const RCEDIT = join(HERE, 'node_modules', 'electron-winstaller', 'vendor', 'rcedit.exe');
export const TALK_PACKAGE = JSON.parse(readFileSync(join(TALK, 'package.json'), 'utf8'));
export const DIST = join(HERE, 'dist');
const FILES = [
  ...['brand', 'figures', 'scripts', 'src', 'styles', 'theme', 'tikz', 'vendor', 'videos'],
  ...['index.html', 'preamble.tex', 'references.bib', 'tex.js', 'LICENSE', 'NOTICE', 'AUTHORS'],
  ...['app/server', 'app/web/dist', 'app/web/src/desktop-labels.ts', 'desktop/preload.cjs'],
  ...globSync('desktop/*.ts', { cwd: TALK }),
];
const LANDING = join(TALK, 'app', 'web', 'dist', 'landing');
const NOT_USED = ['ElectronAsarIntegrity', 'NSAudioCaptureUsageDescription', 'NSBluetoothAlwaysUsageDescription', 'NSBluetoothPeripheralUsageDescription', 'NSCameraUsageDescription', 'NSMicrophoneUsageDescription'];
const FOLDERS = [{ CFBundleTypeRole: 'Editor', LSHandlerRank: 'Alternate', LSItemContentTypes: ['public.folder'] }];

const GIT_PROGRAMS = ['git', 'git-remote-https'];
const GIT_LIBRARIES = [
  ...['libbrotlicommon', 'libbrotlidec', 'libcurl-4', 'libiconv-2', 'libidn2-0', 'libintl-8'],
  ...['libpcre2-8-0', 'libpsl-5', 'libssh2-1', 'libunistring-5', 'libzstd', 'zlib1'],
];

const IS_MAC = process.platform === 'darwin';
const OTHER_PROCESSOR = process.arch === 'arm64' ? 'x64' : 'arm64';

const run = (command, ...args) => execFileSync(command, args, { stdio: ['ignore', 'ignore', 'inherit'] });
export const filesIn = (app) => execFileSync('/usr/bin/find', [app, '-type', 'f'], { encoding: 'utf8' }).trim().split('\n');
const plist = (file, values, removed = []) => {
  for (const [key, value] of Object.entries(values)) {
    const kind = typeof value === 'object' ? '-json' : value === true ? '-bool' : '-string';
    run('/usr/bin/plutil', '-replace', key, kind, kind === '-json' ? JSON.stringify(value) : String(value), file);
  }
  for (const key of removed) run('/usr/bin/plutil', '-remove', key, file);
};

function compileMacIcon(contents) {
  const [info, partial] = ['Info.plist', 'icon.plist'].map((file) => join(contents, file));
  const oldest = execFileSync('/usr/bin/plutil', ['-extract', 'LSMinimumSystemVersion', 'raw', info], { encoding: 'utf8' }).trim();
  const options = {
    compile: join(contents, 'Resources'),
    'app-icon': NAME,
    platform: 'macosx',
    'minimum-deployment-target': oldest,
    'output-partial-info-plist': partial,
  };
  const args = Object.entries(options).flatMap(([name, value]) => [`--${name}`, value]);
  execFileSync('/usr/bin/xcrun', ['actool', join(ICON, `${NAME}.icon`), ...args, '--output-format', 'human-readable-text', '--errors', '--warnings'], {
    stdio: ['ignore', 2, 2],
  });
  rmSync(partial);
}

const signMacApp = (app) => run('/usr/bin/codesign', '--force', '--deep', '--sign', '-', app);

function finishMacApp(app, version) {
  const contents = join(app, 'Contents');
  rmSync(join(contents, 'Resources', 'electron.icns'));
  renameSync(join(contents, 'MacOS', 'Electron'), programOf(app));
  compileMacIcon(contents);
  plist(
    join(contents, 'Info.plist'),
    {
      CFBundleExecutable: NAME,
      CFBundleIdentifier: IDENTIFIER,
      CFBundleName: NAME,
      CFBundleDisplayName: NAME,
      CFBundleIconFile: `${NAME}.icns`,
      CFBundleIconName: NAME,
      CFBundleShortVersionString: version.split('-')[0],
      CFBundleVersion: version,
      CFBundleDocumentTypes: FOLDERS,
      LSApplicationCategoryType: 'public.app-category.productivity',
      ElectronSquirrelPreventDowngrades: true,
    },
    NOT_USED,
  );
  for (const helper of globSync('Frameworks/*.app', { cwd: contents })) {
    const kind = /\((\w+)\)/.exec(basename(helper))?.[1];
    plist(join(contents, helper, 'Contents', 'Info.plist'), { CFBundleIdentifier: [IDENTIFIER, 'helper', kind].filter(Boolean).join('.') });
  }
  signMacApp(app);
}

function finishWindowsApp(app, version) {
  const program = join(app, `${NAME}.exe`);
  renameSync(join(app, 'electron.exe'), program);
  renameSync(join(app, 'electron_wer.dll'), join(app, `${NAME}_wer.dll`));
  const { author } = TALK_PACKAGE;
  const texts = { ProductName: NAME, FileDescription: NAME, CompanyName: author, LegalCopyright: author, InternalName: NAME, OriginalFilename: `${NAME}.exe` };
  run(
    RCEDIT,
    program,
    ...['--set-icon', join(ICON, `${NAME}.ico`), '--set-file-version', version, '--set-product-version', version],
    ...Object.entries(texts).flatMap(([key, value]) => ['--set-version-string', key, value]),
  );
}

function gitFor(processor) {
  if (processor === process.arch) return join(DUGITE, 'git');
  const other = join(DIST, `dugite-${processor}`);
  for (const file of ['package.json', 'script']) cpSync(join(DUGITE, file), join(other, file), { recursive: true });
  execFileSync(process.execPath, [join(other, 'script', 'download-git.js')], { env: { ...process.env, npm_config_arch: processor }, stdio: 'inherit' });
  return join(other, 'git');
}

function addMacGit(app, processor = process.arch) {
  const from = join(gitFor(processor), 'libexec', 'git-core');
  for (const name of GIT_PROGRAMS) cpSync(realpathSync(join(from, name)), join(app, 'Contents', 'Helpers', name));
}

function addWindowsGit(app) {
  const from = join(gitFor(process.arch), 'ucrt64');
  const to = join(app, 'resources', 'git');
  for (const file of [...GIT_PROGRAMS.map((name) => `${name}.exe`), ...GIT_LIBRARIES.map((name) => `${name}.dll`)]) cpSync(join(from, 'bin', file), join(to, file));
  const licenses = join(from, 'share', 'licenses');
  cpSync(licenses, join(to, 'licenses'), { recursive: true });
  cpSync(join(licenses, 'libunistring'), join(to, 'licenses', 'libidn2'), { recursive: true });
  cpSync(join(HERE, 'libidn2-notice.txt'), join(to, 'licenses', 'libidn2', 'NOTICE'));
}

function universalElectron() {
  const download = join(DIST, `electron-${OTHER_PROCESSOR}`);
  mkdirSync(download, { recursive: true });
  for (const file of ['install.js', 'package.json', 'checksums.json']) cpSync(join(ELECTRON, '..', file), join(download, file));
  execFileSync(process.execPath, [join(download, 'install.js')], { env: { ...process.env, ELECTRON_INSTALL_ARCH: OTHER_PROCESSOR }, stdio: 'inherit' });
  const from = join(download, 'dist', 'Electron.app');
  const both = join(DIST, 'electron-universal', 'Electron.app');
  rmSync(both, { recursive: true, force: true });
  mkdirSync(join(both, '..'), { recursive: true });
  run('/bin/cp', '-cR', join(ELECTRON, 'Electron.app'), both);
  addMacGit(both);
  addMacGit(from, OTHER_PROCESSOR);
  for (const file of filesIn(from)) {
    const to = join(both, relative(from, file));
    if (!existsSync(to)) cpSync(file, to);
    else if (!readFileSync(file).equals(readFileSync(to))) run('/usr/bin/lipo', '-create', to, file, '-output', to);
  }
  return both;
}

const SYSTEMS = {
  darwin: { folder: `${NAME}.app`, from: 'Electron.app', resources: 'Contents/Resources', program: `Contents/MacOS/${NAME}`, addGit: addMacGit, finish: finishMacApp },
  win32: { folder: NAME, from: '.', resources: 'resources', program: `${NAME}.exe`, addGit: addWindowsGit, finish: finishWindowsApp },
};
const SYSTEM = SYSTEMS[process.platform];
export const APPS = { [process.arch]: join(DIST, SYSTEM.folder) };
if (IS_MAC && process.arch === 'arm64') APPS.universal = join(DIST, 'universal', SYSTEM.folder);
export const programOf = (app) => join(app, SYSTEM.program);

export function packageApp(folder, { main = 'desktop/main.ts', more = [], universal = false } = {}) {
  for (const built of ['theme/editor.js', 'theme/vendor/tycho/tycho.js', 'app/web/dist/index.html'])
    if (!existsSync(join(TALK, built))) throw new Error(`${built} is missing, hence run the builds of talk/ and talk/app first`);
  if (process.env.TYCHO_TALK_ENGINE !== 'false' && !engineIn(TALK)) throw new Error('the engine of the TikZ figures is missing, hence run npm run vendor in talk/ first');
  const app = join(folder, SYSTEM.folder);
  const resources = join(app, SYSTEM.resources);
  rmSync(app, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  if (IS_MAC) run('/bin/cp', '-cR', universal ? universalElectron() : join(ELECTRON, SYSTEM.from), app);
  else cpSync(join(ELECTRON, SYSTEM.from), app, { recursive: true });
  if (!universal) SYSTEM.addGit(app);
  rmSync(join(resources, 'default_app.asar'));
  for (const file of [...FILES, ...more]) cpSync(join(TALK, file), join(resources, 'app', file), { recursive: true, filter: (from) => from !== LANDING });
  for (const file of ['LICENSE', 'LICENSES.chromium.html']) cpSync(join(ELECTRON, file), join(resources, 'electron', file));
  cpSync(join(HERE, 'git-license'), join(resources, 'git'), { recursive: true });
  const { name, version, description, author, license } = TALK_PACKAGE;
  writeFileSync(join(resources, 'app', 'package.json'), JSON.stringify({ name, productName: NAME, version, description, author, license, type: 'module', main }, null, 2));
  const registration = registrationIn(process.env);
  if (registration) {
    const { clientId, clientSecret, server } = registration;
    writeFileSync(join(resources, 'app', 'desktop', REGISTRATION), JSON.stringify({ clientId, clientSecret, server }));
  }
  SYSTEM.finish(app, version);
  return app;
}

if (import.meta.main)
  for (const [kind, app] of Object.entries(APPS)) process.stdout.write(`${packageApp(dirname(app), { universal: kind === 'universal' })}\n`);
