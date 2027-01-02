import type { AppliedOp, Newer, OpAnswer, OpPost, Patch, Token, Version } from '../protocol.ts';
import { apply } from '../patch.ts';
import { Replica, type Sent, type Side } from '../replica.ts';

export type Whole = { text: string; v: Version; past?: Version[]; apart?: true };

export class Sync {
  private replica: Replica;
  private lost = false;
  private applied: number | undefined;

  constructor(client: string, text: string, v: Version, accepted?: Sent) {
    this.replica = new Replica(client, text, v);
    if (!accepted) return;
    this.replica.resume(accepted);
    this.applied = accepted.seq;
  }

  get sent(): Sent | undefined {
    return this.replica.sent;
  }

  get agreed(): string {
    const { base, sent } = this.replica;
    return sent && this.applied !== undefined && sent.seq <= this.applied ? apply(base, sent.patches) : base;
  }

  get lineage(): Version[] {
    return this.replica.lineage;
  }

  newerThan(fork: Whole, applied?: number): Newer {
    return this.replica.newerThan(fork.v, fork.text, applied);
  }

  follow(past: Version[] = []): void {
    this.replica.past = past;
  }

  get client(): string {
    return this.replica.client;
  }

  get sender(): string {
    return this.replica.sender;
  }

  get version(): Version {
    return this.replica.version;
  }

  get base(): string {
    return this.replica.base;
  }

  get sum(): string {
    return this.replica.sum;
  }

  get mine(): string {
    return this.replica.mine;
  }

  get acked(): boolean {
    return !this.replica.inFlight && this.replica.mine === this.replica.base;
  }

  get needsResync(): boolean {
    return this.lost || this.replica.needsResync;
  }

  get blocked(): boolean {
    return this.replica.blocked;
  }

  edit(text: string, places?: readonly number[]): string | null {
    return this.replica.edit(text, places);
  }

  takeOthers(): number[] {
    return this.replica.takeOthers();
  }

  outgoing(token: Token, held?: (text: string) => string[]): OpPost | null {
    const op = this.replica.outgoing(held);
    if (op) this.applied = undefined;
    return op && { ...op, token };
  }

  answer(post: OpPost, answer: OpAnswer): void {
    this.replica.answer(post, answer);
  }

  receive(ops: AppliedOp[], dropped?: Patch[], check = true): string | null {
    return this.replica.receiveAll(ops, dropped, check);
  }

  distrust(): void {
    this.replica.needsResync = true;
  }

  resync({ text, v, past }: Whole, wins?: Side): string | null {
    this.lost = false;
    this.follow(past);
    const applied = this.applied;
    this.applied = undefined;
    return this.replica.resync(text, v, applied, wins);
  }

  conflicts(whole: Whole | null, ops: AppliedOp[]): { conflicts: Patch[]; theirs: string } {
    const r = this.replica.clone();
    const conflicts: Patch[] = [];
    if (whole) r.resync(whole.text, whole.v, this.applied, 'ours', conflicts);
    if (ops.length) conflicts.push(...r.catchUp(ops, 'ours').conflicts);
    return { conflicts, theirs: r.base };
  }

  settle(whole: Whole | null, ops: AppliedOp[], wins: Side): string | null {
    const before = this.replica.mine;
    if (whole) this.resync(whole, wins);
    if (ops.length) this.replica.catchUp(ops, wins);
    return this.replica.mine === before ? null : this.replica.mine;
  }

  lose(): void {
    this.lost = true;
  }

  move(client: string, applied?: number): void {
    this.applied = applied;
    if (client === this.replica.client) return;
    this.replica.rebind(client);
    this.lost = true;
  }
}
