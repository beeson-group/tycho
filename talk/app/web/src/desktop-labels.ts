export const LABELS = {
  location: 'New talk folder location',
  name: 'New talk folder name',
  openAtLogin: 'Open at Login',
  showInFinder: 'Show in Finder',
  copyPath: 'Copy Path',
  moveTo: 'Move To…',
  openFolder: 'Open Folder…',
  choose: 'Choose…',
  browse: 'Browse…',
} as const;

export const SHOW_PLACE = 'window';

export const WITHOUT_RECORDINGS = '';

export const SYSTEM_LABELS = {
  settings: 'Settings…',
  settingsWindow: 'Settings',
  checkForUpdates: 'Check for Updates…',
  file: 'File',
  view: 'View',
  reload: 'Reload',
  quit: 'Quit tycho.talk',
} as const;

export const UPDATE_LABELS = {
  none: 'No update',
  offline: 'Offline',
  newer: 'Update ready to download',
  downloading: (percent: number) => `Downloading update (${percent}%)`,
  ready: 'Update ready to install',
  failed: (version: string) => `Download failed for ${version}. Click to retry.`,
  installFailed: (version: string) => `Install failed for ${version}. Click to retry.`,
  install: (version: string) => `Install update ${version} and restart tycho.talk?`,
  changes: 'What’s changed',
  moreOnGitHub: (count: number) => (count > 0 ? `${count} more change${count === 1 ? '' : 's'} on GitHub` : 'GitHub'),
  cancel: 'Cancel',
  confirm: 'Confirm',
} as const;
