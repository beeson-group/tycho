export const REPOSITORY = 'beeson-group/tycho-talk';
export const RELEASES = `https://github.com/${REPOSITORY}/releases`;
export const TEAM_ID = '';
export const VERSION_FILE = 'tycho-talk.json';
export const WINDOWS_SETUP = 'tycho-talk-windows-x64.exe';
export const macApp = (arch: string): string => `tycho-talk-mac-${arch}.zip`;
export const diskImage = (kind: string): string => `tycho-talk-mac-${kind}.dmg`;
export const windowsPackage = (version: string): string => `tycho-talk-${version}-full.nupkg`;

export const filesOf = (version: string): string[] => [
  ...['arm64', 'x64', 'universal'].map(diskImage),
  ...['arm64', 'x64'].map(macApp),
  WINDOWS_SETUP,
  windowsPackage(version),
];
export const updateFileOf = (version: string, arch: string = process.arch): string => (process.platform === 'darwin' ? macApp(arch) : windowsPackage(version));

type File = { size: number; sha256: string };
export type Version = {
  version: string;
  date: string;
  titles: string[];
  files: Record<string, File>;
};
export const FULL_VERSION = /^\d{1,5}(\.\d{1,5}){2}$/;
export const VERSION_FILE_BYTES = 64_000;
export const MAX_TITLES = 100;
export const TITLE_LENGTH = 150;
export const NOT_PLAIN = /[\p{Cc}\p{Bidi_Control}]/gu;
const MAX_FILE_BYTES = 500_000_000;
const DATE = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{3})?Z$/;
const SHA256 = /^[0-9a-f]{64}$/;

const isTitle = (title: unknown) => typeof title === 'string' && title !== '' && [...title].length <= TITLE_LENGTH && title.search(NOT_PLAIN) < 0;
export function fileIn(files: Version['files'], name: string): File {
  const { size, sha256 } = files?.[name] ?? {};
  if (!Number.isInteger(size) || size! <= 0 || size! > MAX_FILE_BYTES || typeof sha256 !== 'string' || !SHA256.test(sha256))
    throw new Error(`${name} is not valid in ${VERSION_FILE}`);
  return { size: size!, sha256 };
}

export function readVersion(text: string): Version {
  const { version, date, titles, files } = JSON.parse(text) as Version;
  const isVersion = typeof version === 'string' && FULL_VERSION.test(version);
  const isDate = typeof date === 'string' && DATE.test(date) && !Number.isNaN(Date.parse(date));
  if (!isVersion || !isDate || !Array.isArray(titles) || titles.length > MAX_TITLES || !titles.every(isTitle)) throw new Error(`${VERSION_FILE} is not valid`);
  return { version, date, titles, files };
}

export function isNewer(offered: string, installed: string): boolean {
  const [numbers, suffix] = installed.split('-');
  const [a, b] = [offered, numbers!].map((version) => version.split('.').map(Number)) as [number[], number[]];
  const k = a.findIndex((number, i) => number !== b[i]);
  return k < 0 ? suffix !== undefined : a[k]! > b[k]!;
}
