const SWEEP_MS = 900;
export const FLIP = '400ms ease-out 50ms both';
const MOON_ANGLE = 2 * Math.PI - Math.acos(5.5 / 9);

function moonPath(angle: number): string {
  const width = Number((9 * Math.cos(angle)).toFixed(3));
  const right = Math.sin(angle) > 0;
  return `M12 3a9 9 0 0 ${right ? 1 : 0} 0 18 ${Math.abs(width)} 9 0 0 ${right === width > 0 ? 0 : 1} 0-18z`;
}

export class Moon {
  private left = 0;
  private sweep = 0;
  private readonly paint: (now: string, old: string) => void;

  constructor(paint: (now: string, old: string) => void) {
    this.paint = paint;
  }

  turn(): void {
    const sweep = ++this.sweep;
    const from = (this.left += Math.PI);
    let start: number | undefined;
    const step = (time: number) => {
      if (sweep !== this.sweep) return;
      start ??= time;
      const t = Math.min((time - start) / SWEEP_MS, 1);
      this.show(from * (1 - t * t * (3 - 2 * t)));
      if (t < 1) requestAnimationFrame(step);
    };
    this.show(from);
    requestAnimationFrame(step);
  }

  rest(): void {
    this.sweep++;
    this.show(0);
  }

  private show(left: number): void {
    this.left = left;
    const angle = MOON_ANGLE - left;
    this.paint(moonPath(angle), moonPath(angle + Math.PI));
  }
}
