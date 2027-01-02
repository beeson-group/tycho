export class Run {
  done: boolean;
  private release: (() => void) | null = null;

  constructor(done: boolean) {
    this.done = done;
  }

  finish() {
    this.done = true;
    this.release?.();
  }

  async until(promise: Promise<unknown>) {
    if (!this.done) await Promise.race([promise, new Promise<void>((yes) => (this.release = yes))]);
  }

  wait(ms: number) {
    return this.until(new Promise((yes) => setTimeout(yes, ms)));
  }

  async tween(ms: number, paint: (t: number) => void) {
    if (!this.done) {
      let start = 0,
        frame = 0;
      await this.until(
        new Promise<void>((yes) => {
          const step = (now: number) => {
            start ||= now;
            const t = (now - start) / ms;
            if (t >= 1 || this.done) return yes();
            paint(t);
            frame = requestAnimationFrame(step);
          };
          frame = requestAnimationFrame(step);
        }),
      );
      cancelAnimationFrame(frame);
    }
    paint(1);
  }
}

export type Step = (run: Run, show: (...parts: Element[]) => void) => Promise<void>;

export class Steps {
  private readonly el: HTMLElement;
  private readonly steps: Step[];
  private at = 0;
  private run: Run | null = null;
  private rush = false;

  constructor(el: HTMLElement, steps: Step[]) {
    this.el = el;
    this.steps = steps;
  }

  get complete() {
    return this.at === this.steps.length;
  }

  async start() {
    if (this.run) return;
    while (!this.complete) {
      this.run = new Run(this.rush);
      await this.steps[this.at](this.run, (...parts) => {
        for (const part of this.el.querySelectorAll('.current')) part.classList.remove('current');
        for (const part of parts) part.classList.add('on', 'current');
      });
      this.at++;
    }
    this.run = null;
    this.el.dataset.complete = '';
  }

  press() {
    if (this.complete) return false;
    if (this.run) this.run.finish();
    else void this.start();
    return true;
  }

  settle() {
    this.rush = true;
    this.run?.finish();
    void this.start();
  }
}

export function rhythm(text: string): (t: number) => number {
  let sum = 0;
  const marks = [...text].map((c, i) => (sum += (/[\s,.]/.test(c) ? 1.5 : 1) * (0.7 + 0.6 * Math.abs(Math.sin(12.9898 * (i + 1))))));
  return (t) => {
    const reached = marks.findIndex((mark) => mark > t * sum);
    return t >= 1 || reached < 0 ? text.length : reached;
  };
}
