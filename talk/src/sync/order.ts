import { apply, checksum, type Patch } from '../session/patch.ts';
import { areValid, composed, PatchedText, shiftWhole } from './patches.ts';
import { WINDOW } from './protocol.ts';

const CHECK_EVERY = 64;
export const CLIENTS = 1000;

export type Applied = [client: string, seq: number, isVoid: boolean][];
export type Content = { patches: Patch[]; sum?: string };
export type Folded = { applied: Applied; kept?: [n: number, unknown: object][] };
export type Change = { n: number; base: number; client: string; seq: number; content: Content | null };
type Placed = { n: number; client: string; patches: Patch[]; lengthBefore: number };

const checkOf = (n: number): number => n - (n % CHECK_EVERY);

export class Order {
  n: number;
  isDoubted = false;
  readonly applied: Map<string, { seq: number; isVoid: boolean }>;
  private readonly before: Folded;
  private readonly kept: [number, object][];
  private oldest: number;
  private readonly all: PatchedText;
  private placed: Placed[] = [];
  private readonly sums = new Map<number, string>();
  private check: { n: number; text: string } | null = null;

  constructor(text: string, n: number, folded: Folded = { applied: [] }) {
    this.n = this.oldest = n;
    this.all = new PatchedText(text);
    this.before = folded;
    this.kept = [...(folded.kept ?? [])];
    this.applied = new Map(folded.applied.map(([client, seq, isVoid]) => [client, { seq, isVoid }]));
    this.reach(n);
  }

  get text(): string {
    return this.all.now;
  }

  table(): Applied {
    return [...this.applied].map(([client, { seq, isVoid }]) => [client, seq, isVoid]);
  }

  folded(): Folded {
    return { ...this.before, applied: this.table(), ...(this.kept.length ? { kept: [...this.kept] } : {}) };
  }

  sumFor(base: number): string | undefined {
    return this.sums.get(checkOf(base));
  }

  sumAt(n: number): string | null {
    if (n === this.n) return checksum(this.text);
    if (!this.check || n < this.check.n || n > this.n) return null;
    const { n: from, text } = this.check;
    return checksum(apply(text, composed(this.placed.filter((one) => one.n > from && one.n <= n).map(({ patches }) => patches))));
  }

  private place({ base, client, content }: Pick<Change, 'base' | 'client' | 'content'>): Patch[] | null {
    if (!content || base < this.oldest) return null;
    const sum = this.sumFor(base);
    if (content.sum && sum && content.sum !== sum) {
      this.isDoubted = true;
      return null;
    }
    let first = this.placed.length;
    while (first > 0 && this.placed[first - 1].n > base) first--;
    const over = this.placed.slice(first);
    if (!areValid(content.patches, over[0]?.lengthBefore ?? this.all.length)) return null;
    let patches: Patch[] | null = content.patches;
    for (const one of over) if (!(patches = shiftWhole(patches, one.patches, one.client < client))) return null;
    return patches;
  }

  follow(changes: Change[], to: number, arrives: (change: Change, patches: Patch[] | null) => void = () => {}): void {
    for (const change of changes) {
      const { n, client, seq } = change;
      this.reach(n - 1);
      const patches = this.place(change);
      const { patches: _, sum: __, ...unknown }: Partial<Content> = change.content ?? {};
      if (Object.keys(unknown).length) this.kept.push([n, unknown]);
      arrives(change, patches);
      if (patches?.length) {
        this.placed.push({ n, client, patches, lengthBefore: this.all.length });
        this.all.change(patches);
      }
      this.applied.delete(client);
      this.applied.set(client, { seq, isVoid: !patches });
      if (this.applied.size > CLIENTS) this.applied.delete(this.applied.keys().next().value!);
      this.n = n;
    }
    this.reach(to);
    this.oldest = Math.max(this.oldest, to - WINDOW);
    const left = this.placed.findIndex(({ n }) => n > this.oldest);
    this.placed.splice(0, left < 0 ? this.placed.length : left);
    for (const n of this.sums.keys()) if (n < checkOf(this.oldest)) this.sums.delete(n);
  }

  private reach(to: number): void {
    const n = checkOf(to);
    if (n >= this.n && !this.sums.has(n)) {
      this.check = { n, text: this.text };
      this.sums.set(n, checksum(this.text));
    }
    this.n = to;
  }
}
