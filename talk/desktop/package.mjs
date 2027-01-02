import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { engineIn } from '../src/edit/figure-offers.ts';

const IDENTIFIER = 'talk.tycho.desktop';
const NAME = 'tycho.talk';
const HERE = import.meta.dirname;
const TALK = resolve(HERE, '..');
const ELECTRON = join(HERE, 'node_modules', 'electron', 'dist');
const FILES = [
  ...['brand', 'figures', 'scripts', 'src', 'styles', 'theme', 'tikz', 'vendor', 'videos'],
  ...['index.html', 'preamble.tex', 'references.bib', 'tex.js', 'LICENSE', 'NOTICE', 'AUTHORS'],
  ...['app/server', 'app/convex/lib.ts', 'app/web/dist', 'app/web/src/desktop-labels.ts', 'app/node_modules/convex', 'desktop/preload.cjs'],
  ...globSync('desktop/*.ts', { cwd: TALK }),
];
const LANDING = join(TALK, 'app', 'web', 'dist', 'landing');
const NOT_USED = ['ElectronAsarIntegrity', 'NSAudioCaptureUsageDescription', 'NSBluetoothAlwaysUsageDescription', 'NSBluetoothPeripheralUsageDescription', 'NSCameraUsageDescription', 'NSMicrophoneUsageDescription'];
const ICON_SIZES = [16, 32, 128];

const run = (command, ...args) => execFileSync(command, args, { stdio: ['ignore', 'ignore', 'inherit'] });
const plist = (file, values, removed = []) => {
  for (const [key, value] of Object.entries(values)) run('/usr/bin/plutil', '-replace', key, '-string', value, file);
  for (const key of removed) run('/usr/bin/plutil', '-remove', key, file);
};

function writeIcon(to) {
  const dir = mkdtempSync(join(tmpdir(), 'tycho-icon-'));
  const set = join(dir, 'icon.iconset');
  mkdirSync(set);
  for (const size of ICON_SIZES)
    for (const scale of [1, 2])
      run('/usr/bin/sips', '-z', String(size * scale), String(size * scale), join(TALK, 'brand', 'logo.png'), '--out', join(set, `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`));
  run('/usr/bin/iconutil', '-c', 'icns', set, '-o', to);
  rmSync(dir, { recursive: true });
}

export function packageApp(folder, { main = 'desktop/main.ts', more = [] } = {}) {
  for (const built of ['theme/editor.js', 'theme/vendor/tycho/tycho.js', 'app/web/dist/index.html'])
    if (!existsSync(join(TALK, built))) throw new Error(`${built} is missing, hence run the builds of talk/ and talk/app first`);
  if (process.env.TYCHO_TALK_ENGINE !== 'false' && !engineIn(TALK)) throw new Error('the engine of the TikZ figures is missing, hence run npm run vendor in talk/ first');
  const bundle = join(folder, `${NAME}.app`);
  const contents = join(bundle, 'Contents');
  const resources = join(contents, 'Resources');
  rmSync(bundle, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  run('/bin/cp', '-cR', join(ELECTRON, 'Electron.app'), bundle);
  rmSync(join(resources, 'default_app.asar'));
  rmSync(join(resources, 'electron.icns'));
  for (const file of [...FILES, ...more]) cpSync(join(TALK, file), join(resources, 'app', file), { recursive: true, filter: (from) => from !== LANDING });
  for (const file of ['LICENSE', 'LICENSES.chromium.html']) cpSync(join(ELECTRON, file), join(resources, 'electron', file));
  const { version } = JSON.parse(readFileSync(join(HERE, 'package.json'), 'utf8'));
  const { name, version: theme, license } = JSON.parse(readFileSync(join(TALK, 'package.json'), 'utf8'));
  writeFileSync(join(resources, 'app', 'package.json'), JSON.stringify({ name, productName: NAME, version: theme, license, type: 'module', main }, null, 2));
  writeIcon(join(resources, 'icon.icns'));
  plist(
    join(contents, 'Info.plist'),
    {
      CFBundleIdentifier: IDENTIFIER,
      CFBundleName: NAME,
      CFBundleDisplayName: NAME,
      CFBundleIconFile: 'icon.icns',
      CFBundleShortVersionString: version,
      CFBundleVersion: version,
      LSApplicationCategoryType: 'public.app-category.productivity',
    },
    NOT_USED,
  );
  for (const helper of globSync('Frameworks/*.app', { cwd: contents })) {
    const kind = /\((\w+)\)/.exec(basename(helper))?.[1];
    plist(join(contents, helper, 'Contents', 'Info.plist'), { CFBundleIdentifier: [IDENTIFIER, 'helper', kind].filter(Boolean).join('.') });
  }
  run('/usr/bin/codesign', '--force', '--deep', '--sign', '-', bundle);
  return bundle;
}

if (import.meta.main) process.stdout.write(`${packageApp(join(HERE, 'dist'))}\n`);
