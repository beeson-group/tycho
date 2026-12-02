export interface ContextHolder {
  readonly live: boolean;
  release(): void;
  onChange(): void;
}

export class ContextPool {
  private readonly leastRecentFirst: { holder: ContextHolder; shown: boolean }[] = [];

  readonly budget: number;

  constructor(budget: number) {
    this.budget = budget;
  }

  use(holder: ContextHolder, shown: boolean): void {
    this.forget(holder);
    this.leastRecentFirst.push({ holder, shown });
    this.settle();
  }

  settle(): void {
    let live = this.leastRecentFirst.filter((e) => e.holder.live).length;
    for (const e of [...this.leastRecentFirst]) {
      if (live <= this.budget) break;
      if (e.shown || !e.holder.live) continue;
      e.holder.release();
      live--;
    }
    this.wake();
  }

  room(holder: ContextHolder): boolean {
    return this.leastRecentFirst.filter((e) => e.holder !== holder && e.shown && e.holder.live).length < this.budget;
  }

  drop(holder: ContextHolder): void {
    this.forget(holder);
    this.wake();
  }

  private forget(holder: ContextHolder): void {
    const i = this.leastRecentFirst.findIndex((e) => e.holder === holder);
    if (i >= 0) this.leastRecentFirst.splice(i, 1);
  }

  private wake(): void {
    for (const e of this.leastRecentFirst) if (e.shown && !e.holder.live && this.room(e.holder)) e.holder.onChange();
  }
}

const CHROME_CONTEXTS_PER_PAGE = 16;

export const viewerContexts = new ContextPool(CHROME_CONTEXTS_PER_PAGE / 2);
