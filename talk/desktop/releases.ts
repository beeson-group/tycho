export const REPOSITORY = 'beeson-group/tycho-talk';
const RELEASES = `https://github.com/${REPOSITORY}/releases`;

export const NEWEST = `${RELEASES}/latest/download`;
export const addressOf = (version: string): string => `${RELEASES}/download/v${version}`;

export const WINDOWS_SETUP = 'tycho-talk-windows-x64.exe';
export const macApp = (arch: string): string => `tycho-talk-mac-${arch}.zip`;
export const macVersion = (arch: string): string => `tycho-talk-mac-${arch}.json`;
export const windowsPackage = (version: string): string => `tycho-talk-${version}-full.nupkg`;

export const filesOf = (version: string): string[] => [
  ...['arm64', 'x64'].flatMap((arch) => [macApp(arch), macVersion(arch)]),
  ...[WINDOWS_SETUP, 'RELEASES', windowsPackage(version)],
];

export const macVersionFile = (version: string, arch: string, address = addressOf(version)): string =>
  JSON.stringify({ currentRelease: version, releases: [{ version, updateTo: { version, name: version, url: `${address}/${macApp(arch)}` } }] });
