import { execFile, execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';

const WINDOW = {
  ShowSidebar: false,
  ShowStatusBar: false,
  ShowToolbar: false,
  ShowTabView: false,
  ShowPathbar: false,
  WindowBounds: '{{200, 160}, {540, 360}}',
};
const ICONS = {
  viewOptionsVersion: 1,
  arrangeBy: 'none',
  iconSize: 128,
  textSize: 13,
  gridSpacing: 100,
  labelOnBottom: true,
  showIconPreview: true,
  showItemInfo: false,
  backgroundType: 2,
};
const BACKGROUND = '.background.tiff';
const SECONDS_FROM_1904_TO_1970 = 2_082_844_800;
const APP_PLACE = [140, 150];
const APPLICATIONS_PLACE = [400, 150];
const ROOT = { at: 2048, log: 11 };
const TREE = { at: 32, log: 5 };
const LEAF = { at: 4096, log: 12 };
const BLOCKS = [ROOT, TREE, LEAF];
const PLACES_OF_BLOCKS = 256;
const SPACE = 31;
const LENGTH = LEAF.at + 2 ** LEAF.log;

const u32 = (...numbers) => {
  const bytes = Buffer.alloc(4 * numbers.length);
  numbers.forEach((n, i) => bytes.writeUInt32BE(n, 4 * i));
  return bytes;
};
const u16 = (n) => Buffer.from([n >> 8, n & 0xff]);
const padded = (text, length) => Buffer.concat([Buffer.from([text.length]), Buffer.from(text)], length);
const wide = (text) => Buffer.concat([u16(text.length), Buffer.from(text, 'utf16le').swap16()]);
const tag = (kind, value) => Buffer.concat([u16(kind), u16(value.length), value], 4 + value.length + (value.length % 2));
const dateOf = ({ birthtimeMs }) => u32(Math.floor(birthtimeMs / 1000) + SECONDS_FROM_1904_TO_1970);

function aliasOf(file, name, volume) {
  const [root, { ino, ...times }] = [statSync(volume), statSync(join(volume, file))];
  const record = Buffer.concat([
    u16(2),
    u16(0),
    padded(name, 28),
    dateOf(root),
    Buffer.from('H+'),
    u16(5),
    u32(root.ino),
    padded(file, 64),
    u32(ino),
    dateOf(times),
    Buffer.alloc(8),
    u32(0xffffffff),
    Buffer.alloc(16),
    tag(14, wide(file)),
    tag(15, wide(name)),
    tag(18, Buffer.from(`/${file}`)),
    tag(19, Buffer.from(`/Volumes/${name}`)),
    tag(0xffff, Buffer.alloc(0)),
  ]);
  return Buffer.concat([Buffer.alloc(4), u16(record.length + 6), record]);
}

const DATA = '<string>background</string>';
function iconsWith(alias) {
  const xml = execFileSync('/usr/bin/plutil', ['-convert', 'xml1', '-o', '-', '-'], {
    input: JSON.stringify({ ...ICONS, backgroundImageAlias: 'background' }),
    encoding: 'utf8',
  });
  return execFileSync('/usr/bin/plutil', ['-convert', 'binary1', '-o', '-', '-'], { input: xml.replace(DATA, `<data>${alias.toString('base64')}</data>`) });
}
const binary = (values) => execFileSync('/usr/bin/plutil', ['-convert', 'binary1', '-o', '-', '-'], { input: JSON.stringify(values) });
const blob = (bytes) => ['blob', u32(bytes.length), bytes];
const place = ([x, y]) => blob(u32(x, y, 0xffffffff, 0xffff0000));
const record = (file, kind, [type, ...value]) => Buffer.concat([u32(file.length), Buffer.from(file, 'utf16le').swap16(), Buffer.from(kind + type), ...value]);

function folderView(app, alias) {
  const records = [
    record('.', 'bwsp', blob(binary(WINDOW))),
    record('.', 'icvl', ['type', Buffer.from('icnv')]),
    record('.', 'icvp', blob(iconsWith(alias))),
    record('.', 'vSrn', ['long', u32(1)]),
    record('Applications', 'Iloc', place(APPLICATIONS_PLACE)),
    record(app, 'Iloc', place(APP_PLACE)),
  ];
  const addresses = Array.from({ length: PLACES_OF_BLOCKS }, (_, i) => (BLOCKS[i] ? BLOCKS[i].at + BLOCKS[i].log : 0));
  const isFree = (log) => log > TREE.log && log < SPACE && log !== ROOT.log && log !== LEAF.log;
  const free = Array.from({ length: SPACE + 1 }, (_, log) => (isFree(log) ? [1, 2 ** log] : [0])).flat();
  const file = Buffer.alloc(4 + LENGTH);
  const write = (at, ...parts) => Buffer.concat(parts).copy(file, 4 + at);
  u32(1).copy(file);
  write(0, Buffer.from('Bud1'), u32(ROOT.at, 2 ** ROOT.log, ROOT.at));
  write(ROOT.at, u32(BLOCKS.length, 0, ...addresses, 1), Buffer.from('\x04DSDB'), u32(BLOCKS.indexOf(TREE), ...free));
  write(TREE.at, u32(BLOCKS.indexOf(LEAF), 0, records.length, 1, 2 ** LEAF.log));
  write(LEAF.at, u32(0, records.length), ...records);
  return file;
}

export async function makeDiskImage(app, name, to) {
  const folder = mkdtempSync(join(tmpdir(), 'tycho-disk-image-'));
  const [content, volume, writable] = ['content', 'volume', 'writable.dmg'].map((part) => join(folder, part));
  const hdiutil = (verb, ...args) => promisify(execFile)('/usr/bin/hdiutil', [verb, '-quiet', ...args]);
  try {
    for (const dir of [content, volume]) mkdirSync(dir);
    execFileSync('/bin/cp', ['-cR', app, content]);
    symlinkSync('/Applications', join(content, 'Applications'));
    copyFileSync(join(import.meta.dirname, 'disk-image.tiff'), join(content, BACKGROUND));
    await hdiutil('create', '-volname', name, '-srcfolder', content, '-fs', 'HFS+', '-format', 'UDRW', writable);
    await hdiutil('attach', writable, '-nobrowse', '-mountpoint', volume);
    try {
      writeFileSync(join(volume, '.DS_Store'), folderView(basename(app), aliasOf(BACKGROUND, name, volume)));
    } finally {
      await hdiutil('detach', volume);
    }
    await hdiutil('convert', writable, '-format', 'ULFO', '-o', to);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
