export type DesktopCommand = { name: 'settings' } | { name: 'open'; folder: string };

export type Desktop = {
  chooseFolder: (from: string) => Promise<string | null>;
  showInFinder: (folder: string) => Promise<void>;
  openAtLogin: () => Promise<boolean>;
  setOpenAtLogin: (on: boolean) => Promise<boolean>;
  onCommand: (run: (command: DesktopCommand) => void) => () => void;
};

declare global {
  var tychoDesktop: Desktop | undefined;
}

export const desktop: Desktop | null = globalThis.tychoDesktop ?? null;
