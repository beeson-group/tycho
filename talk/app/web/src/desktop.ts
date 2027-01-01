export type DesktopCommand = { name: 'settings' } | { name: 'open'; folder: string } | { name: 'home' } | { name: 'signInFailed' };

export type Desktop = {
  chooseFolder: (from: string) => Promise<string | null>;
  showInFinder: (folder: string) => Promise<void>;
  openAtLogin: () => Promise<boolean>;
  setOpenAtLogin: (on: boolean) => Promise<boolean>;
  cacheTalk: (id: string | null) => void;
  openTalk: (id: string, updateTheme: boolean) => void;
  talkDrawn: (id: string) => void;
  showHome: () => void;
  onCommand: (run: (command: DesktopCommand) => void) => () => void;
};

declare global {
  var tychoDesktop: Desktop | undefined;
}

export const desktop: Desktop | null = globalThis.tychoDesktop ?? null;

const LAST_TALK = 'tycho-talk-last-talk';

export function openTalk(on: Desktop, id: string, updateTheme = false): void {
  localStorage.setItem(LAST_TALK, id);
  on.openTalk(id, updateTheme);
}

export function cacheTalk(on: Desktop, talks: { id: string; updatedAt: number }[]): void {
  const last = localStorage.getItem(LAST_TALK);
  const talk = talks.find((t) => t.id === last) ?? [...talks].sort((a, b) => b.updatedAt - a.updatedAt)[0];
  on.cacheTalk(talk?.id ?? null);
}
