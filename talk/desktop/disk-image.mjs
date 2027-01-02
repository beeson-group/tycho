import { execFile, execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';

const WINDOW = { ShowSidebar: false, ShowStatusBar: false, ShowToolbar: false, ShowTabView: false, ShowPathbar: false, WindowBounds: '{{200, 160}, {540, 360}}' };
const ICONS = { viewOptionsVersion: 1, arrangeBy: 'none', iconSize: 128, textSize: 13, gridSpacing: 100, labelOnBottom: true, showIconPreview: true, showItemInfo: false, backgroundType: 2, backgroundImageAlias: 'ALIAS' };
const BACKGROUND = '.background.tiff';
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
const counted = (text, length) => Buffer.concat([Buffer.from([text.length]), Buffer.from(text)], length);
const part = (kind, value) => Buffer.concat([u16(kind), u16(value.length), value], 4 + value.length + (value.length % 2));

function aliasOf(file, volume) {
  const names = [counted(volume, 28), u32(0), Buffer.from('H+'), u16(5), u32(0), counted(file, 64)];
  const unknown = [u32(0, 0, 0, 0, 0xffffffff), Buffer.alloc(16)];
  const paths = [part(18, Buffer.from(`/${file}`)), part(19, Buffer.from(`/Volumes/${volume}`)), part(0xffff, Buffer.alloc(0))];
  const record = Buffer.concat([u16(2), u16(0), ...names, ...unknown, ...paths]);
  return Buffer.concat([u32(0), u16(record.length + 6), record]);
}

const plutil = (format, input) => execFileSync('/usr/bin/plutil', ['-convert', format, '-o', '-', '-'], { input });
const iconsOf = (volume) => {
  const xml = plutil('xml1', JSON.stringify(ICONS)).toString();
  return plutil('binary1', xml.replace('<string>ALIAS</string>', `<data>${aliasOf(BACKGROUND, volume).toString('base64')}</data>`));
};
const blob = (bytes) => ['blob', u32(bytes.length), bytes];
const place = ([x, y]) => blob(u32(x, y, 0xffffffff, 0xffff0000));
const record = (file, kind, [type, ...value]) => Buffer.concat([u32(file.length), Buffer.from(file, 'utf16le').swap16(), Buffer.from(kind + type), ...value]);

function folderView(app, volume) {
  const records = [
    record('.', 'bwsp', blob(plutil('binary1', JSON.stringify(WINDOW)))),
    record('.', 'icvl', ['type', Buffer.from('icnv')]),
    record('.', 'icvp', blob(iconsOf(volume))),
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
  try {
    execFileSync('/bin/cp', ['-cR', app, folder]);
    symlinkSync('/Applications', join(folder, 'Applications'));
    copyFileSync(join(import.meta.dirname, 'disk-image.tiff'), join(folder, BACKGROUND));
    writeFileSync(join(folder, '.DS_Store'), folderView(basename(app), name));
    await promisify(execFile)('/usr/bin/hdiutil', ['create', '-volname', name, '-srcfolder', folder, '-fs', 'HFS+', '-format', 'ULFO', '-quiet', to]);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
