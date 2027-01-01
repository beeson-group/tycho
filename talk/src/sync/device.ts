import { apply, shift, unsliced, wellFormed, type Patch } from '../session/patch.ts';
import { CLIENTS, type Change, type Order } from './order.ts';
import { compose, composed, moveSteps, PatchedText, shiftWhole, wordDiff } from './patches.ts';
import { randomBytes, toBase64Url } from './seal.ts';

export type Aside = { base: string; mine: string };
export type Flight = { seq: number; base: number; steps: Patch[][]; patches: Patch[]; now: Patch[]; answer: number | 'late' | 'refused' | null };
export type Unsent = { flight: Flight | null; buffer: Patch[][] };

const SEQS = 1e15;

export const newClient = (): string => toBase64Url(randomBytes(12));

const isCut = (text: string, i: number) => text.codePointAt(i - 1)! > 0xffff;
function withWholeCharacters({ start, end, text }: Patch, page: string): Patch {
  const [from, to] = [isCut(page, start) ? start - 1 : start, isCut(page, end) ? end + 1 : end];
  return { start: from, end: to, text: unsliced(wellFormed(page.slice(from, start) + text + page.slice(end, to))) };
}

const editsIn = (patches: Patch[], base: () => string): Patch[] =>
  patches.filter(({ start, end, text }) => end - start !== text.length || base().slice(start, end) !== text);

function isGoingOn(step: Patch[], last: Patch[]): boolean {
  let moved = 0;
  return (
    step.length === 1 &&
    last.some(({ start, end, text }) => {
      const from = start + moved;
      moved += text.length - (end - start);
      return step[0].start <= from + text.length && from <= step[0].end;
    })
  );
}

export function joined(steps: Patch[][]): Patch[][] {
  const all: Patch[][] = [];
  for (const step of steps) all.push(all.length && isGoingOn(step, all.at(-1)!) ? compose(all.pop()!, step) : step);
  return all;
}

export class Device {
  client: string;
  order: Order;
  flight: Flight | null;
  asides: Aside[] = [];
  private buffer: Patch[][];
  private readonly page: PatchedText;
  private received: Patch[][] = [];
  private isAside = false;

  constructor(client: string, order: Order, { flight, buffer }: Unsent = { flight: null, buffer: [] }) {
    this.client = client;
    this.order = order;
    this.flight = flight;
    this.buffer = buffer;
    this.page = new PatchedText(order.text);
    for (const patches of [flight?.now ?? [], ...buffer]) this.page.change(patches);
  }

  get text(): string {
    return this.page.now;
  }

  get isUnsent(): boolean {
    return this.flight !== null || this.buffer.length > 0;
  }

  get unsent(): Unsent {
    return { flight: this.flight, buffer: this.buffer };
  }

  change(patches: Patch[]): void {
    const { text } = this;
    const step = editsIn(
      patches.map((patch) => withWholeCharacters(patch, text)),
      () => text,
    );
    const last = this.buffer.at(-1);
    if (last && isGoingOn(step, last)) {
      this.buffer.pop();
      const before = () => apply(this.order.text, composed([this.flight?.now ?? [], ...this.buffer]));
      this.keep(editsIn(compose(last, step), before));
    } else this.keep(step);
    this.page.change(step);
  }

  takeOff(): Flight | null {
    if (this.flight) return this.flight;
    const patches = editsIn(composed(this.buffer), () => this.order.text);
    if (patches.length) this.flight = { seq: Math.floor(Math.random() * SEQS), base: this.order.n, steps: this.buffer, patches, now: patches, answer: null };
    this.buffer = [];
    return this.flight;
  }

  sendAgain(): void {
    if (this.flight!.answer === 'late') this.recall();
    else this.flight!.answer = null;
  }

  recall(): void {
    if (this.flight) this.buffer = [...this.flight.steps, ...this.buffer];
    this.flight = null;
  }

  follow(changes: Change[], to: number): Patch[] {
    this.order.follow(changes, to, ({ client, seq }, patches) => {
      if (client === this.client && seq === this.flight?.seq) {
        if (patches) this.flight = null;
        else if (this.order.isDoubted) this.recall();
        else this.giveUp();
      } else {
        if (client === this.client) this.startAnew();
        if (patches?.length) this.receive(patches, client < this.client);
      }
    });
    const answer = this.flight?.answer;
    if (answer === 'refused' || (typeof answer === 'number' && answer <= this.order.n)) this.giveUp();
    return this.takeReceived();
  }

  moveTo(order: Order, isLost: boolean, isOpen: boolean): Patch[] {
    const known = order.applied.get(this.client);
    if (!isLost && known && ![this.order.applied.get(this.client)?.seq, this.flight?.seq].includes(known.seq)) this.startAnew();
    let base = this.order.text;
    const { flight } = this;
    if (flight) {
      const isApplied = known?.seq === flight.seq;
      const isUnknown = !known && !isOpen && !isLost && order.applied.size >= CLIENTS;
      if (isUnknown || (isApplied && !known.isVoid)) {
        base = apply(base, flight.now);
        isLost ||= isUnknown;
        this.flight = null;
      } else if (!isOpen) this.recall();
    }
    const over = wordDiff(base, order.text);
    if (isLost && over.length) this.setAside();
    this.rebase(over, true, () => base);
    this.order = order;
    return this.takeReceived();
  }

  private keep(step: Patch[]): void {
    if (step.length) this.buffer.push(step);
  }

  private receive(patches: Patch[], isFirst: boolean): void {
    const { flight, order } = this;
    const now = flight && shiftWhole(flight.now, patches, isFirst);
    if (!now) {
      this.recall();
      this.flight = flight && Object.assign(flight, { steps: [], now: [] });
      return this.rebase(patches, isFirst, () => order.text);
    }
    const over = shift(patches, flight.now, !isFirst)!;
    const sent = moveSteps(flight.steps, patches, isFirst, () => order.text);
    const isSame = !sent.undo.length && sent.over.every(({ start }, i) => start === over[i].start);
    const before = flight.now;
    this.rebase(over, isFirst, () => apply(order.text, before));
    Object.assign(flight, { now, steps: isSame ? sent.steps : [now] });
  }

  private startAnew(): void {
    this.giveUp(Infinity);
    this.client = newClient();
  }

  private giveUp(steps = this.flight!.steps.length): void {
    this.recall();
    this.rebase([], true, () => this.order.text, steps);
  }

  private rebase(patches: Patch[], isFirst: boolean, base: () => string, out?: number): void {
    const { steps, undo, over, isLost } = moveSteps(this.buffer, patches, isFirst, base, out);
    if (isLost) this.setAside();
    this.show(undo);
    this.show(over);
    this.buffer = steps;
  }

  private setAside(): void {
    if (!this.isAside) this.asides.push({ base: this.order.text, mine: this.text });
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
