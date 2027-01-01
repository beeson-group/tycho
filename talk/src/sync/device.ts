import { apply, diff, invert, shift, unsliced, type Patch } from '../session/patch.ts';
import { CLIENTS, type Change, type Order } from './order.ts';
import { compose, composed, isConflict, parted, PatchedText, shiftWhole, wordDiff } from './patches.ts';

export type Aside = { base: string; mine: string };
export type Flight = { seq: number; base: number; patches: Patch[]; now: Patch[]; answer: 'stored' | 'late' | null };
export type Unsent = { seq: number; flight: Flight | null; buffer: Patch[] };

const isInside = (a: Patch, b: Patch): boolean => b.start <= a.start && a.end <= b.end;
const isDone = (edit: Patch, by: Patch): boolean => isInside(edit, by) && edit.text === by.text && (!edit.text || isInside(by, edit));

const linesOf = (text: string): string[] =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !/^<\/?\w+>$/.test(line));
const isMostlyIn = (lines: string[], others: Set<string>): boolean => lines.length > 0 && 2 * lines.filter((line) => others.has(line)).length >= lines.length;

export class Device {
  readonly client: string;
  order: Order;
  flight: Flight | null;
  asides: Aside[] = [];
  private buffer: Patch[];
  private seq: number;
  private readonly page: PatchedText;
  private received: Patch[][] = [];
  private isAside = false;

  constructor(client: string, order: Order, { seq, flight, buffer }: Unsent = { seq: 0, flight: null, buffer: [] }) {
    this.client = client;
    this.order = order;
    this.seq = seq;
    this.flight = flight;
    this.buffer = buffer;
    this.page = new PatchedText(order.text);
    for (const patches of [flight?.now ?? [], buffer]) this.page.change(patches);
  }

  get text(): string {
    return this.page.now;
  }

  get isUnsent(): boolean {
    return this.flight !== null || this.buffer.length > 0;
  }

  get unsent(): Unsent {
    return { seq: this.seq, flight: this.flight, buffer: this.buffer };
  }

  edit(text: string, from = this.text): void {
    const edits = diff(from, text);
    if (from === this.text) return this.change(edits);
    const later = wordDiff(from, this.text);
    const free = this.freeOf(
      edits,
      later,
      () => from,
      () => ({ base: from, mine: text }),
    );
    this.isAside = false;
    this.change(shift(free, later)!);
  }

  change(patches: Patch[]): void {
    this.buffer = compose(
      this.buffer,
      patches.map((patch) => ({ ...patch, text: unsliced(patch.text) })),
    );
    this.page.change(patches);
  }

  takeOff(letters?: number): Flight | null {
    if (this.flight) return this.flight;
    const isEdit = ({ start, end, text }: Patch) => end - start !== text.length || this.order.text.slice(start, end) !== text;
    const [patches, rest] = parted(this.buffer.filter(isEdit), letters);
    this.buffer = rest;
    if (patches.length) this.flight = { seq: ++this.seq, base: this.order.n, patches, now: patches, answer: null };
    return this.flight;
  }

  sendAgain(): void {
    if (this.flight!.answer === 'late') this.recall();
    else this.flight!.answer = null;
  }

  recall(): void {
    if (this.flight) this.buffer = compose(this.flight.now, this.buffer);
    this.flight = null;
  }

  follow(changes: Change[], to: number): Patch[] {
    this.order.follow(changes, to, ({ client, seq }, patches) => {
      if (client === this.client && seq === this.flight?.seq) {
        if (patches) this.flight = null;
        else this.recall();
      } else if (patches?.length) this.receive(patches, client < this.client);
    });
    return this.takeReceived();
  }

  moveTo(order: Order, isLost: boolean, isOpen: boolean): Patch[] {
    let base = this.order.text;
    let text = order.text;
    const { flight } = this;
    if (flight) {
      const known = order.applied.get(this.client);
      const isApplied = known?.seq === flight.seq;
      const isUnknown = !known && order.applied.size >= CLIENTS;
      const now = !isApplied && isOpen ? order.place({ base: flight.base, client: this.client, content: flight }) : null;
      if (now || isUnknown || (isApplied && !known.isVoid)) {
        base = apply(base, flight.now);
        text = now ? apply(text, now) : text;
        isLost ||= isUnknown;
        this.flight = now && { ...flight, now, answer: null };
      } else this.recall();
    }
    const over = wordDiff(base, text);
    if (isLost && over.length) this.setAside({ base: this.order.text, mine: this.text });
    this.rebase(over, true, () => base);
    this.order = order;
    return this.takeReceived();
  }

  private receive(patches: Patch[], isFirst: boolean): void {
    const { flight } = this;
    const now = flight && shiftWhole(flight.now, patches, isFirst);
    if (!now) this.recall();
    const before = now ? flight.now : [];
    this.rebase(shift(patches, before, !isFirst)!, isFirst, () => apply(this.order.text, before));
    if (now) flight.now = now;
  }

  private rebase(over: Patch[], isFirst: boolean, base: () => string): void {
    const free = this.freeOf(this.buffer, over, base, () => ({ base: this.order.text, mine: this.text }));
    if (free !== this.buffer) this.show(invert(base(), this.buffer).filter((_, i) => !free.includes(this.buffer[i])));
    this.show(shift(over, free, !isFirst)!);
    this.buffer = shift(free, over, isFirst)!;
  }

  private freeOf(edits: Patch[], over: Patch[], base: () => string, aside: () => Aside): Patch[] {
    let read: string | undefined;
    const hit = edits.filter((edit) => over.some((patch) => isConflict(edit, patch) && isConflict(edit, patch, (read ??= base()))));
    if (!hit.length) return edits;
    const text = read!;
    const removed = ({ start, end }: Patch) => linesOf(text.slice(start, end));
    const added = (edit: Patch) => linesOf(edit.text);
    const [gone, come] = [removed, added].map((of) => new Set(hit.flatMap(of)));
    const out = new Set([...hit, ...edits.filter((edit) => isMostlyIn(added(edit), gone) || isMostlyIn(removed(edit), come))]);
    if (out.size > hit.length || hit.some((edit) => !over.some((patch) => isDone(edit, patch)))) this.setAside(aside());
    return edits.filter((edit) => !out.has(edit));
  }

  private setAside(aside: Aside): void {
    if (!this.isAside) this.asides.push(aside);
    this.isAside = true;
  }

  private show(patches: Patch[]): void {
    this.page.change(patches);
    this.received.push(patches);
  }

  private takeReceived(): Patch[] {
    const patches = composed(this.received);
    this.received = [];
    this.isAside = false;
    return patches;
  }
}
