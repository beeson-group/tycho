import type { IncomingMessage, ServerResponse } from 'node:http';

export const MAX_TITLE = 200;
export const MAX_NAME = 100;
export const MAX_NOTE = 1000;

export function capped(text: string, max: number, what: string): string {
  if (text.length > max) throw new Error(`${what} is longer than ${max} characters`);
  return text;
}

export const DELETED_KEPT_DAYS = 30;

type Deletable = { archived: boolean; deletedAt?: number };

export const restorable = (project: Deletable, now: number): boolean =>
  project.archived && project.deletedAt !== undefined && now - project.deletedAt < DELETED_KEPT_DAYS * 86_400_000;

export const expired = (project: Deletable, now: number): boolean => project.archived && project.deletedAt !== undefined && !restorable(project, now);

export const onDisk = (project: Deletable): boolean => !project.archived || project.deletedAt !== undefined;

export const MAX_TALKS = 200;
export const MAX_OPEN_INVITES = 100;
export const STORAGE_FULL = 'Storage Full';

export const MAX_CLI_TOKENS = 10;
export const CLI_TOKEN_IDLE_DAYS = 90;
export const CLI_TOKEN_EXPIRED = `This CLI token expired after ${CLI_TOKEN_IDLE_DAYS} days without use. Sign in to the dashboard and create a new one under CLI tokens in the account menu.`;
export const CLI_TOKEN_LIMIT = `You have ${MAX_CLI_TOKENS} CLI tokens, which is the limit. Delete one to create a new one.`;
export const CLI_TOKEN_TAKEN = 'One of your CLI tokens already has this name. Choose another name.';

type CliTokenUse = { name: string; createdAt: number; lastUsedAt?: number };

export const cliTokenExpired = (token: Omit<CliTokenUse, 'name'>, now: number): boolean =>
  now - (token.lastUsedAt ?? token.createdAt) >= CLI_TOKEN_IDLE_DAYS * 86_400_000;

const tokenNameKey = (name: string) => name.trim().toLowerCase();

export function freeCliTokenName(names: string[]): string {
  const taken = new Set(names.map(tokenNameKey));
  let n = 1;
  while (taken.has(tokenNameKey(n === 1 ? 'Laptop' : `Laptop ${n}`))) n++;
  return n === 1 ? 'Laptop' : `Laptop ${n}`;
}

export function newCliTokenName(name: string, listed: CliTokenUse[], now: number): string {
  if (listed.length >= MAX_CLI_TOKENS) throw new Error(CLI_TOKEN_LIMIT);
  const label = capped(name.trim() || freeCliTokenName(listed.map((t) => t.name)), MAX_NAME, 'the name of a token');
  if (listed.some((t) => !cliTokenExpired(t, now) && tokenNameKey(t.name) === tokenNameKey(label))) throw new Error(CLI_TOKEN_TAKEN);
  return label;
}

export class Busy extends Error {
  readonly status = 429;
  constructor() {
    super('try again');
  }
}

type Waiting = { person: string; start: () => void };

export class Turns {
  private readonly atOnce: number;
  private readonly perPerson: number;
  private readonly waitingEach: number;
  private readonly running = new Map<string, number>();
  private readonly served = new Map<string, number>();
  private waiting: Waiting[] = [];
  private taken = 0;
  private turn = 0;

  constructor(atOnce: number, perPerson = 1, waitingEach = Infinity) {
    this.atOnce = atOnce;
    this.perPerson = perPerson;
    this.waitingEach = waitingEach;
  }

  get busy(): boolean {
    return this.taken > 0;
  }

  full(person: string): boolean {
    return (this.running.get(person) ?? 0) + this.waiting.filter((w) => w.person === person).length >= this.perPerson + this.waitingEach;
  }

  async run<T>(person: string, work: () => Promise<T>): Promise<T> {
    if (this.full(person)) throw new Busy();
    await new Promise<void>((start) => {
      this.waiting.push({ person, start });
      this.next();
    });
    try {
      return await work();
    } finally {
      const left = this.running.get(person)! - 1;
      if (left) this.running.set(person, left);
      else this.running.delete(person);
      this.taken--;
      if (!this.taken && !this.waiting.length) this.served.clear();
      this.next();
    }
  }

  hold(person: string, until: () => Promise<void>): Promise<void> {
    return new Promise((started, refused) => {
      const held = () => (started(), until());
      this.run(person, held).catch(refused);
    });
  }

  private next(): void {
    while (this.taken < this.atOnce) {
      const ready = this.waiting.filter((w) => (this.running.get(w.person) ?? 0) < this.perPerson);
      if (!ready.length) return;
      const first = ready.reduce((a, b) => ((this.served.get(b.person) ?? 0) < (this.served.get(a.person) ?? 0) ? b : a));
      this.waiting.splice(this.waiting.indexOf(first), 1);
      this.running.set(first.person, (this.running.get(first.person) ?? 0) + 1);
      this.served.set(first.person, ++this.turn);
      this.taken++;
      first.start();
    }
  }
}

export class SharedTurns {
  private readonly all: Turns;
  private readonly guests: Turns;

  constructor(atOnce: number, waitingEach = Infinity) {
    this.all = new Turns(atOnce, 1, waitingEach);
    this.guests = new Turns(Math.max(1, atOnce - 1), 1, waitingEach);
  }

  get busy(): boolean {
    return this.all.busy;
  }

  full(person: string): boolean {
    return this.all.full(person) || this.guests.full(person);
  }

  run<T>(person: string, ofLab: boolean, work: () => Promise<T>): Promise<T> {
    return ofLab ? this.all.run(person, work) : this.guests.run(person, () => this.all.run(person, work));
  }
}

const KEPT = 10_000;

export class Pace {
  private readonly most: number;
  private readonly perSecond: number;
  private readonly left = new Map<string, { tokens: number; at: number }>();

  constructor(most: number, perSecond: number) {
    this.most = most;
    this.perSecond = perSecond;
  }

  allows(key: string, now = performance.now()): boolean {
    const { tokens, at } = this.left.get(key) ?? { tokens: this.most, at: now };
    const filled = Math.min(this.most, tokens + ((now - at) / 1000) * this.perSecond);
    this.left.delete(key);
    this.left.set(key, { tokens: Math.max(0, filled - 1), at: now });
    if (this.left.size > KEPT) this.left.delete(this.left.keys().next().value!);
    return filled >= 1;
  }
}

export class Gate {
  private readonly pace: Pace;
  private readonly openEach: number;
  private readonly open = new Map<string, number>();

  constructor(pace: Pace, openEach: number) {
    this.pace = pace;
    this.openEach = openEach;
  }

  enter(person: string, res: ServerResponse): void {
    const open = (this.open.get(person) ?? 0) + 1;
    if (open > this.openEach || !this.pace.allows(person)) throw new Busy();
    this.open.set(person, open);
    void closed(res).then(() => {
      const left = this.open.get(person)! - 1;
      if (left) this.open.set(person, left);
      else this.open.delete(person);
    });
  }
}

export const closed = (res: ServerResponse): Promise<void> =>
  new Promise((done) => {
    if (res.destroyed) done();
    else res.once('close', done);
  });

export function addressOf(req: IncomingMessage): string | null {
  const peer = req.socket.remoteAddress ?? '';
  if (!/^(::1|(::ffff:)?127\.)/.test(peer)) return peer;
  const sent = req.headers['cf-connecting-ip'];
  return typeof sent === 'string' ? sent : null;
}
