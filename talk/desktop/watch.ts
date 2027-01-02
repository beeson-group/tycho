export type WatchedPage = { ask: () => Promise<unknown>; end: () => void };

const EVERY_MS = 1000;
const TRIES = 10;

export class Watch {
  private readonly page: WatchedPage;
  private timer: NodeJS.Timeout | undefined;
  private silent = 0;

  constructor(page: WatchedPage) {
    this.page = page;
  }

  start(): void {
    if (this.timer) return;
    this.silent = 0;
    this.ask();
    this.timer = setInterval(() => {
      if (++this.silent < TRIES) return this.ask();
      this.stop();
      this.page.end();
    }, EVERY_MS);
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  private ask(): void {
    const answered = () => void (this.silent = 0);
    this.page.ask().then(answered, answered);
  }
}
