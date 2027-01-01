type Part = 'update-theme' | 'history';

export type TalkPage = {
  load: (path: string | null) => void;
  reveal: () => void;
  cover: () => void;
  showHistory: () => void;
};

export class CachedTalk {
  private readonly page: TalkPage;
  private id: string | null = null;
  private wanted: string | null = null;
  private drawn = false;
  private opening = false;
  private front = false;
  private short = false;

  constructor(page: TalkPage) {
    this.page = page;
  }

  get inFront(): boolean {
    return this.front;
  }

  cache(id: string | null): void {
    if (this.front || this.opening) return;
    this.wanted = id;
    if (id !== this.id && !this.short) this.load(id);
  }

  open(id: string, part?: Part): void {
    this.wanted = id;
    this.opening = true;
    if (id !== this.id || part === 'update-theme') return this.load(id, part);
    if (part === 'history') this.page.showHistory();
    if (this.drawn) this.reveal();
  }

  drew(id: string): void {
    if (id !== this.id) return;
    this.drawn = true;
    if (this.opening) this.reveal();
  }

  failed(): void {
    this.id = null;
    this.opening = false;
  }

  home(): void {
    this.front = false;
    this.opening = false;
    this.page.cover();
    if (this.short) this.load(null);
  }

  reload(): void {
    this.load(this.id);
  }

  shortOfMemory(short: boolean): void {
    this.short = short;
    if (this.front || this.opening) return;
    const id = short ? null : this.wanted;
    if (id !== this.id) this.load(id);
  }

  private reveal(): void {
    this.opening = false;
    this.front = true;
    this.page.reveal();
  }

  private load(id: string | null, part?: Part): void {
    this.id = id;
    this.drawn = false;
    this.page.load(id === null ? null : `/project/${encodeURIComponent(id)}${part ? `?${part}` : ''}`);
  }
}
