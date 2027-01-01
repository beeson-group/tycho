export type Offer = { version: string; date: string; titles: string[] };
export type Update =
  { status: 'none' } | ({ status: 'newer' | 'ready' | 'failed' | 'installFailed' } & Offer) | ({ status: 'downloading'; fraction: number } & Offer);
export type DesktopCommand = { name: 'settings' } | { name: 'clone' } | { name: 'open'; folder: string } | { name: 'home' } | { name: 'history' } | { name: 'signInFailed' } | { name: 'checked'; update: Update | null };
export type DesktopEntry = 'settings' | 'openFolder' | 'cloneRepository' | 'checkForUpdates' | 'quit';

export type TalkPart = 'update-theme' | 'history';

export type Desktop = {
  platform: string;
  chooseFolder: (from: string) => Promise<string | null>;
  chooseFile: (name: string, from: string | null) => Promise<string | null>;
  showInFinder: (folder: string) => Promise<void>;
  openAtLogin: () => Promise<boolean>;
  setOpenAtLogin: (on: boolean) => Promise<boolean>;
  cacheTalk: (id: string | null) => void;
  openTalk: (id: string, part?: TalkPart) => void;
  talkDrawn: (id: string) => void;
  showHome: () => void;
  run: (entry: DesktopEntry) => void;
  onUpdate: (run: (update: Update) => void) => () => void;
  downloadUpdate: () => void;
  installUpdate: () => void;
  onCommand: (run: (command: DesktopCommand) => void) => () => void;
};

declare global {
  var tychoDesktop: Desktop | undefined;
}

export const desktop: Desktop | null = globalThis.tychoDesktop ?? null;

const LAST_TALK = 'tycho-talk-last-talk';

export function openTalk(on: Desktop, id: string, part?: TalkPart): void {
  localStorage.setItem(LAST_TALK, id);
  on.openTalk(id, part);
}

export function cacheTalk(on: Desktop, talks: { id: string; updatedAt: number }[]): void {
  const last = localStorage.getItem(LAST_TALK);
  const talk = talks.find((t) => t.id === last) ?? [...talks].sort((a, b) => b.updatedAt - a.updatedAt)[0];
  on.cacheTalk(talk?.id ?? null);
}

const LAST_EXPORT = 'tycho-talk-last-export';

export async function chooseExport(on: Desktop, name: string): Promise<string | null> {
  const file = await on.chooseFile(name, localStorage.getItem(LAST_EXPORT));
  if (file) localStorage.setItem(LAST_EXPORT, file);
  return file;
}
