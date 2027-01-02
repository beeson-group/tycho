export const LABELS = {
  location: 'New talk folder location',
  name: 'New talk folder name',
  autoBackup: 'Auto-Backup',
  openAtLogin: 'Open at Login',
  showInFinder: 'Show in Finder',
  copyPath: 'Copy Path',
  moveTo: 'Move To…',
  openFolder: 'Open Folder…',
  signIn: 'Sign In…',
  signInFailed: 'Sign in failed',
  cloneRepository: 'Clone Repository…',
  cloneWindow: 'Clone Repository',
  clone: 'Clone…',
  choose: 'Choose…',
  browse: 'Browse…',
  gitHub: 'GitHub',
  saved: 'Saved to GitHub',
  saving: 'Saving…',
  unsaved: 'Not saved to GitHub',
  notSaved: 'Could not save to GitHub',
} as const;

export const MARKS = { device: 'Saved to device', full: 'Storage Full', update: 'Update Required' } as const;
export type Mark = keyof typeof MARKS;

export const SHOW_PLACE = 'window';

export const MISSING = {
  text: 'The folder of this talk was not found.',
  find: 'Find Folder…',
  remove: 'Delete',
  isOther: (found: string, wanted: string) => `This folder contains “${found}”. Use it for “${wanted}”?`,
  notFound: 'The folder could not be used',
  notRemoved: 'The talk could not be deleted',
} as const;

export const SYSTEM_LABELS = {
  settings: 'Settings…',
  settingsWindow: 'Settings',
  checkForUpdates: 'Check for Updates…',
  file: 'File',
  edit: 'Edit',
  help: 'Help',
  reload: 'Reload',
  quit: 'Quit tycho.talk',
} as const;

export const TRUST_LABELS = {
  title: 'Do you trust the authors of the files in this folder?',
  cancel: 'Cancel',
  trust: 'Trust Folder',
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
