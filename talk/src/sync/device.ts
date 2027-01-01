import { apply, conflict, diff, invert, shift, unsliced, type Patch } from '../session/patch.ts';
import { CLIENTS, type Change, type Order } from './order.ts';
import { compose, composed, parted, PatchedText } from './patches.ts';

export type Aside = { base: string; mine: string };
export type Flight = { seq: number; base: number; patches: Patch[]; now: Patch[]; isStored: boolean };

const isInside = (a: Patch, b: Patch): boolean => b.start <= a.start && a.end <= b.end;
const isDone = (edit: Patch, by: Patch): boolean => isInside(edit, by) && edit.text === by.text && (!edit.text || isInside(by, edit));

export class Device {
  readonly client: string;
  order: Order;
  flight: Flight | null = null;
  asides: Aside[] = [];
  private buffer: Patch[] = [];
  private seq = 0;
  private readonly page: PatchedText;
  private received: Patch[][] = [];
  private isAside = false;

  constructor(client: string, order: Order) {
    this.client = client;
    this.order = order;
    this.page = new PatchedText(order.text);
  }

  get text(): string {
    return this.page.now;
  }

  get isUnsent(): boolean {
    return this.flight !== null || this.buffer.length > 0;
  }

  edit(text: string, from = this.text): void {
    const edits = diff(from, text);
    if (from === this.text) return this.change(edits);
    const later = diff(from, this.text);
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
    if (patches.length) this.flight = { seq: ++this.seq, base: this.order.n, patches, now: patches, isStored: false };
    return this.flight;
  }

  recall(): void {
    if (this.flight) this.buffer = compose(this.flight.now, this.buffer);
    this.flight = null;
  }

  follow(changes: Change[], to: number): Patch[] {
    this.order.follow(changes, to, ({ client, seq }, patches) => {
      if (client === this.client && seq === this.flight?.seq) {
        if (patches) this.flight = null;
        else this.order.isDoubted = true;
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
      const isUnknown = !known && order.applied.size >= CLIENTS;
      const now = !known && isOpen ? order.place({ base: flight.base, client: this.client, content: flight }) : null;
      if (now || isUnknown || (known?.seq === flight.seq && !known.isVoid)) {
        base = apply(base, flight.now);
        text = now ? apply(text, now) : text;
        isLost ||= isUnknown;
        this.flight = now && { ...flight, now, isStored: false };
      } else this.recall();
    }
    const over = diff(base, text);
    if (isLost && over.length) this.setAside({ base: this.order.text, mine: this.text });
    this.rebase(over, true, () => base);
    this.order = order;
    return this.takeReceived();
  }

  private receive(patches: Patch[], isFirst: boolean): void {
    const { flight } = this;
    const now = flight && shift(flight.now, patches, isFirst);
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
    const hit = edits.filter((edit) => over.some((patch) => conflict(edit, patch)));
    if (!hit.length) return edits;
    const text = base();
    const wordsOf = ({ start, end, text: added }: Patch) => (added || text.slice(start, end)).trim();
    const isMoved = (from: Patch, to: Patch) => !from.text !== !to.text && wordsOf(from) !== '' && wordsOf(from) === wordsOf(to);
    const out = new Set(hit);
    for (const edit of edits) if (hit.some((one) => isMoved(one, edit))) out.add(edit);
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
