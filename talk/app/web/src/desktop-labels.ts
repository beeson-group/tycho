export const LABELS = {
  location: 'New talk folder location',
  name: 'New talk folder name',
  openAtLogin: 'Open at Login',
  showInFinder: 'Show in Finder',
  copyPath: 'Copy Path',
  moveTo: 'Move To…',
  openFolder: 'Open Folder…',
  signIn: 'Sign In…',
  signInFailed: 'Sign in failed',
} as const;

export const MARKS = { device: 'Saved to device', full: 'Storage Full', update: 'Update Required' } as const;
export type Mark = keyof typeof MARKS;

export const SHOW_PLACE = 'window';

export const SYSTEM_LABELS = { settings: 'Settings…', settingsWindow: 'Settings', file: 'File' } as const;
