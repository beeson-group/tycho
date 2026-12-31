export const REPOSITORY = 'beeson-group/tycho-talk';
export const RELEASES = `https://github.com/${REPOSITORY}/releases`;
export const VERSION_FILE = 'tycho-talk.json';
export const WINDOWS_SETUP = 'tycho-talk-windows-x64.exe';
export const macApp = (arch: string): string => `tycho-talk-mac-${arch}.zip`;
export const windowsPackage = (version: string): string => `tycho-talk-${version}-full.nupkg`;

export const filesOf = (version: string): string[] => [macApp('arm64'), macApp('x64'), WINDOWS_SETUP, windowsPackage(version)];
export const updateFileOf = (version: string): string => (process.platform === 'darwin' ? macApp(process.arch) : windowsPackage(version));

export type Version = {
  version: string;
  titles: string[];
  files: Record<string, { size: number; sha256: string }>;
};
export const FULL_VERSION = /^\d+\.\d+\.\d+$/;
