import { createHash, randomBytes } from 'node:crypto';
import { unlinkSync, writeFileSync } from 'node:fs';
import { unlink, writeFile } from 'node:fs/promises';
import type { Authority } from '../session/authority.ts';
import { cleanPersonName, COLORS, isPersonId, isToken, nameKey, type AgentInfo, type AgentVendor, type Ended, type EventsAnswer, type KnownPerson, type Person, type Presence, type Role, type WriteError } from '../session/protocol.ts';
import { readOwnFile, renameRetried, renameRetriedSync } from './disk.ts';

const HOLD = Number(process.env.TYCHO_TALK_POLL_HOLD_MS) || 25_000;
const GAP = 100;
const GONE = Number(process.env.TYCHO_TALK_GONE_MS) || 40_000;
const FIRST_POLL = 5000;
const MAX_PEOPLE = 64;
const MAX_GUESTS = 48;
const MAX_PAGES = 8;
const MAX_CLIENTS = 1024;
const MAX_KNOWN = 1024;
const SAVE_GAP = 1000;
const AGENT_AWAY = 60_000;
export const AGENT_GONE = 10 * 60_000;
export const MAX_STATE = 8 * 1024;
export const AGENTS_PER_OWNER = 4;
export const AGENTS_PER_PROJECT = 16;

type AgentMember = {
  client: string;
  person: string;
  ownerPerson: string;
  name: string;
  color: number;
  agent: AgentInfo;
  state: Record<string, unknown> | null;
  lastSeen: number;
  wasAway: boolean;
};

export type AgentUpdate = {
  key: string;
  ownerUserId: string;
  ownerName: string;
  vendor: AgentVendor;
  model: string;
  harness: string;
  phase: string;
  state?: Record<string, unknown> | null;
  done?: boolean;
};

export type AuthIdentity = { userId: string; name: string; role: Role; host?: boolean; avatarUrl?: string };

export function personIdOf(userId: string): string {
  if (isPersonId(userId)) return userId;
  return createHash('sha256').update(`slides-user:${userId}`).digest('base64url').slice(0, 32);
}

export type PersonRecord = KnownPerson & { first: number; last: number };

type Member = Person & { state: unknown; lastSeen: number; joined: number; polled: boolean; seen: number; knownSeen: number; writeSeen: number; feeds: number[]; lastAnswer: number; polls: number };

export type Feed = { rev: () => number; of?: (person: string) => number; write: (answer: EventsAnswer, seen: number, since: string, person: string) => void };
const revOf = (f: Feed, person: string) => (f.of ? f.of(person) : f.rev());

type Poll = {
  client: string;
  since: string;
  done: (answer: EventsAnswer) => void;
  hold: ReturnType<typeof setTimeout>;
  gap: ReturnType<typeof setTimeout> | null;
};

export type Joined = { member: Member; token: string } | { taken: { name: string } } | { full: true } | { empty: true };

const newId = () => randomBytes(16).toString('base64url');

const isRecord = (r: PersonRecord | null): boolean =>
  !!r && isPersonId(r.person) && !!cleanPersonName(r.name) && Number.isInteger(r.color) && r.color >= 0 && Number.isFinite(r.first) && Number.isFinite(r.last);

function readPeople(file: string): PersonRecord[] {
  try {
    const value = JSON.parse(readOwnFile(file));
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

export class People {
  private authority: Authority;
  private file: string | null;
  private members = new Map<string, Member>();
  private agents = new Map<string, AgentMember>();
  private clients = new Map<string, { person: string; host: boolean; role?: Role; token: string; left?: true }>();
  private tokens = new Map<string, string>();
  private records = new Map<string, PersonRecord>();
  private others: unknown[] = [];
  private ends = new Map<string, Ended>();
  private untold = new Set<string>();
  private toldWaiters: (() => void)[] = [];
  private hostPerson: string | null = null;
  private polls = new Set<Poll>();
  private feedList: Feed[] = [];
  private rev = 0;
  private knownRev = 0;
  private writeError: WriteError | null = null;
  private writeRev = 0;
  private texError: string | null = null;
  private texRev = Date.now();
  private lastTouch = Date.now();
  private sweeper: ReturnType<typeof setInterval>;
  private ended: Ended | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private savedAt = 0;
  private dirty = false;
  private saving: Promise<void> | null = null;
  private log: (message: string) => void;

  constructor(authority: Authority, file: string | null = null, log: (message: string) => void = () => {}) {
    this.authority = authority;
    this.file = file;
    this.log = log;
    if (file)
      for (const r of readPeople(file)) {
        if (isRecord(r)) this.records.set(r.person, r);
        else this.others.push(r);
      }
    authority.observe(() => this.wake());
    this.sweeper = setInterval(() => this.sweep(), 1000);
    this.sweeper.unref?.();
  }

  hello(rawName: unknown, rawPerson: unknown, rawToken: unknown, host: boolean, claim = false, auth?: AuthIdentity): Joined {
    let person = auth ? personIdOf(auth.userId) : isPersonId(rawPerson) ? rawPerson : newId();
    const role = auth?.role;
    const isHost = auth ? (auth.host ?? host) : host;
    const name = auth ? cleanPersonName(auth.name) || this.records.get(person)?.name || 'Member' : cleanPersonName(rawName) || this.records.get(person)?.name || '';
    if (!name) return { empty: true };
    if (!auth) {
      const holder = this.holderOf(name);
      if (holder && holder.person !== person) {
        if (!claim) return { taken: { name: holder.name } };
        person = holder.person;
      }
    }
    const candidate = isToken(rawToken) ? this.tokens.get(rawToken) : undefined;
    const earlier = candidate && (!auth || this.clients.get(candidate)?.person === person) ? candidate : undefined;
    const id = earlier ?? randomBytes(12).toString('base64url');
    const token = earlier ? (rawToken as string) : newId();
    if (!this.members.has(id)) {
      const pages = [...this.members.values()].filter((m) => m.person === person);
      const dropped = pages.length < MAX_PAGES ? undefined : (pages.find((m) => m.host === isHost) ?? (isHost ? pages[0] : undefined));
      if (pages.length >= MAX_PAGES && !dropped) return { full: true };
      if (!this.hasPlace(isHost, dropped)) return { full: true };
      if (dropped) this.members.delete(dropped.client);
    }
    const now = Date.now();
    this.lastTouch = now;
    let record = this.records.get(person);
    if (!record) {
      record = { person, name, color: this.freeColor(), first: now, last: now };
      this.records.set(person, record);
      this.trimRecords();
      this.knownRev++;
    } else {
      const own = !!auth || isHost || (earlier !== undefined && this.clients.get(earlier)?.person === person);
      if (record.name !== name && !claim && own) {
        record.name = name;
        this.knownRev++;
      }
      record.last = now;
    }
    if (auth?.avatarUrl && record.avatarUrl !== auth.avatarUrl) {
      record.avatarUrl = auth.avatarUrl;
      this.knownRev++;
    }
    this.save();
    if (isHost) this.hostPerson = person;
    this.ends.delete(id);
    this.clients.delete(id);
    this.clients.set(id, { person, host: isHost, ...(role ? { role } : {}), token });
    this.tokens.set(token, id);
    if (this.clients.size > MAX_CLIENTS) {
      for (const [client, { token: old }] of this.clients) {
        if (this.members.has(client)) continue;
        this.clients.delete(client);
        this.tokens.delete(old);
        break;
      }
    }
    let member = this.members.get(id);
    const fields = { person, name: record.name, color: record.color, host: isHost, ...(role ? { role } : {}), lastSeen: now, joined: now, seen: -1, knownSeen: this.knownRev, writeSeen: 0, feeds: this.feedList.map((f) => revOf(f, person)) };
    if (member) Object.assign(member, fields);
    else this.members.set(id, (member = { client: id, ...fields, polled: false, state: null, lastAnswer: 0, polls: 0 }));
    this.renamed(person);
    this.changed();
    return { member, token };
  }

  rename(client: string, rawName: unknown): { name: string } | { taken: { name: string } } | { empty: true } | null {
    const member = this.revive(client);
    if (!member) return null;
    const name = cleanPersonName(rawName);
    if (!name) return { empty: true };
    const holder = this.holderOf(name);
    if (holder && holder.person !== member.person) return { taken: { name: holder.name } };
    const record = this.records.get(member.person)!;
    if (record.name !== name) {
      record.name = name;
      this.knownRev++;
      this.save();
      this.renamed(member.person);
      this.changed();
    }
    return { name };
  }

  present(client: string): boolean {
    return this.members.has(client);
  }

  isHost(client: string): boolean {
    return this.members.get(client)?.host === true;
  }

  clientOf(token: unknown): string | null {
    return isToken(token) ? (this.tokens.get(token) ?? null) : null;
  }

  personOf(client: unknown): string | null {
    return typeof client === 'string' ? (this.clients.get(client)?.person ?? null) : null;
  }

  roleOf(client: unknown): Role | undefined {
    return typeof client === 'string' ? this.clients.get(client)?.role : undefined;
  }

  activeCount(): number {
    return this.members.size;
  }

  lastActivity(): number {
    return this.lastTouch;
  }

  list(): Person[] {
    const humans: Person[] = [...this.members.values()].map(({ client, person, name, color, host, role }) => ({ client, person, name, color, host, ...(role ? { role } : {}) }));
    const bots: Person[] = [...this.agents.values()].map(({ client, person, name, color, agent }) => ({ client, person, name, color, host: false, agent }));
    return [...humans, ...bots];
  }

  updateAgent(input: AgentUpdate): Person | null | 'full' {
    const key = input.key;
    if (input.done) {
      if (this.agents.delete(key)) this.changed();
      return null;
    }
    const client = `agent_${createHash('sha256').update(key).digest('base64url').slice(0, 24)}`;
    const ownerPerson = personIdOf(input.ownerUserId);
    if (!this.agents.has(key)) {
      const own = [...this.agents].filter(([, a]) => a.ownerPerson === ownerPerson).sort(([, a], [, b]) => a.lastSeen - b.lastSeen);
      while (own.length >= AGENTS_PER_OWNER) this.agents.delete(own.shift()![0]);
      if (this.agents.size >= AGENTS_PER_PROJECT) return 'full';
    }
    const now = Date.now();
    this.lastTouch = now;
    let ownerRecord = this.records.get(ownerPerson);
    if (!ownerRecord) {
      const ownerName = cleanPersonName(input.ownerName) || 'Member';
      ownerRecord = { person: ownerPerson, name: ownerName, color: this.freeColor(), first: now, last: now };
      this.records.set(ownerPerson, ownerRecord);
      this.knownRev++;
      this.save();
    }
    const model = input.model.trim().slice(0, 40) || 'Agent';
    const harness = input.harness.trim().slice(0, 32) || 'CLI';
    const phase = input.phase.trim().slice(0, 32) || 'editing';
    const agent: AgentInfo = {
      vendor: input.vendor,
      model,
      harness,
      owner: ownerRecord.name,
      ownerColor: ownerRecord.color,
      phase,
    };
    const name = `${model} · ${harness}`;
    const entry: AgentMember = {
      client,
      person: client,
      ownerPerson,
      name,
      color: ownerRecord.color,
      agent,
      state: input.state ?? null,
      lastSeen: now,
      wasAway: false,
    };
    this.agents.set(key, entry);
    this.changed();
    return { client, person: client, name, color: entry.color, host: false, agent };
  }

  known(): KnownPerson[] {
    return [...this.records.values()].map(({ person, name, color, avatarUrl }) => ({ person, name, color, ...(avatarUrl ? { avatarUrl } : {}) }));
  }

  presence(client: string, state: unknown): boolean {
    const member = this.revive(client);
    if (!member) return false;
    member.state = state;
    this.changed();
    return true;
  }

  retire(token: string): void {
    this.tokens.delete(token);
  }

  bye(client: string): void {
    const known = this.clients.get(client);
    if (known) known.left = true;
    if (this.members.delete(client)) this.changed();
  }

  feed(f: Feed): void {
    this.feedList.push(f);
    for (const m of this.members.values()) m.feeds.push(revOf(f, m.person));
  }

  news(): void {
    this.wake();
  }

  events(client: string, since: string, hold = HOLD): Promise<EventsAnswer> | null {
    const end = this.ends.get(client);
    if (end) {
      this.told(client);
      return Promise.resolve({ ...this.state(since, null), ended: end });
    }
    const member = this.revive(client);
    if (!member) return null;
    return new Promise((done) => {
      const poll: Poll = { client, since, done, hold: setTimeout(() => this.answer(poll), Math.min(HOLD, hold)), gap: null };
      this.polls.add(poll);
      member.polls++;
      member.polled = true;
      if (this.ended || this.hasNews(poll)) this.soon(poll);
    });
  }

  writeFailed(error: WriteError | null): void {
    if (JSON.stringify(error) === JSON.stringify(this.writeError)) return;
    this.writeError = error && { message: error.message, unwritten: error.unwritten, isSentence: error.isSentence };
    this.writeRev++;
    this.changed();
  }

  texFailed(message: string | null): void {
    if (message === this.texError) return;
    this.texError = message;
    this.writeRev++;
    this.changed();
  }

  texChanged(): void {
    this.texRev++;
    this.changed();
  }

  tex(): number {
    return this.texRev;
  }

  end(): Promise<void> {
    this.ended = this.endedBy();
    clearInterval(this.sweeper);
    for (const m of this.members.values()) if (m.host) this.untold.add(m.client);
    const told = new Promise<void>((done) => this.toldWaiters.push(done));
    for (const poll of [...this.polls]) this.answer(poll);
    this.told(null);
    this.saveSync();
    return told;
  }

  disconnectPerson(userIdOrPerson: string, by: string | null = null): Promise<void> {
    const target = personIdOf(userIdOrPerson);
    const match = (person: string) => person === target || person === userIdOrPerson;
    const end: Ended = { by, removed: true };
    const matched = new Set<string>();
    for (const [client, info] of this.clients) {
      if (!match(info.person)) continue;
      matched.add(client);
      info.left = true;
      this.tokens.delete(info.token);
      this.ends.delete(client);
      this.ends.set(client, end);
    }
    for (const client of [...this.ends.keys()]) {
      if (this.ends.size <= MAX_CLIENTS) break;
      if (!matched.has(client)) this.ends.delete(client);
    }
    for (const poll of [...this.polls]) if (matched.has(poll.client)) this.answer(poll);
    let gone = false;
    for (const client of matched) if (this.members.delete(client)) gone = true;
    for (const [client, agent] of [...this.agents]) {
      if (match(agent.ownerPerson)) {
        this.agents.delete(client);
        gone = true;
      }
    }
    if (gone) this.changed();
    return Promise.resolve();
  }

  endGuests(): Promise<void> {
    const end = this.endedBy();
    this.untold = new Set([...this.members.values()].filter((m) => !m.host).map((m) => m.client));
    const told = new Promise<void>((done) => this.toldWaiters.push(done));
    for (const [client, { host }] of this.clients) if (!host) this.ends.set(client, end);
    for (const client of this.ends.keys()) if (this.ends.size > MAX_CLIENTS) this.ends.delete(client);
    for (const poll of [...this.polls]) if (this.ends.has(poll.client)) this.answer(poll);
    let gone = false;
    for (const [client, member] of this.members) {
      if (!member.host) {
        this.members.delete(client);
        gone = true;
      }
    }
    if (gone) this.changed();
    this.told(null);
    return told;
  }

  private told(client: string | null): void {
    if (client !== null) this.untold.delete(client);
    if (!this.untold.size) for (const done of this.toldWaiters.splice(0)) done();
  }

  endedBy(): Ended {
    return { by: (this.hostPerson && this.records.get(this.hostPerson)?.name) || null };
  }

  private holderOf(name: string): PersonRecord | null {
    const key = nameKey(name);
    for (const r of this.records.values()) if (nameKey(r.name) === key) return r;
    return null;
  }

  private freeColor(): number {
    const count = COLORS.map(() => 0);
    const present = new Set([...this.members.values()].map((m) => m.person));
    for (const person of present) {
      const color = this.records.get(person)?.color;
      if (color !== undefined && color < count.length) count[color]++;
    }
    return count.indexOf(Math.min(...count));
  }

  private trimRecords(): void {
    if (this.records.size <= MAX_KNOWN) return;
    const present = new Set([...this.members.values()].map((m) => m.person));
    const absent = [...this.records.values()].filter((r) => !present.has(r.person)).sort((a, b) => a.last - b.last);
    for (const r of absent.slice(0, this.records.size - MAX_KNOWN)) this.records.delete(r.person);
  }

  private renamed(person: string): void {
    const record = this.records.get(person);
    if (record) for (const m of this.members.values()) if (m.person === person) m.name = record.name;
  }

  private revive(client: string): Member | null {
    let member = this.members.get(client);
    const known = this.clients.get(client);
    const record = known && this.records.get(known.person);
    const pages = known ? [...this.members.values()].filter((m) => m.person === known.person).length : 0;
    if (known) {
      this.clients.delete(client);
      this.clients.set(client, known);
    }
    if (!member && known && !known.left && record && this.hasPlace(known.host) && pages < MAX_PAGES) {
      const { person, name, color } = record;
      const now = Date.now();
      member = { client, person, name, color, host: known.host, ...(known.role ? { role: known.role } : {}), state: null, lastSeen: now, joined: now, polled: false, seen: -1, knownSeen: -1, writeSeen: 0, feeds: this.feedList.map(() => -1), lastAnswer: 0, polls: 0 };
      this.members.set(client, member);
      this.changed();
    }
    if (member) {
      const now = Date.now();
      member.lastSeen = now;
      this.lastTouch = now;
    }
    return member ?? null;
  }

  private hasPlace(host: boolean, leaving?: Member): boolean {
    if (this.members.size - (leaving ? 1 : 0) >= MAX_PEOPLE) return false;
    return host || [...this.members.values()].filter((m) => !m.host && m !== leaving).length < MAX_GUESTS;
  }

  private changed(): void {
    this.rev++;
    this.wake();
  }

  private hasNews(poll: Poll): boolean {
    const member = this.members.get(poll.client);
    const at = this.authority.reach(poll.since);
    return at === null || at < this.authority.n || !member || member.seen < this.rev || this.feedList.some((f, i) => member.feeds[i] < revOf(f, member.person));
  }

  private wake(): void {
    for (const poll of this.polls) if (this.hasNews(poll)) this.soon(poll);
  }

  private soon(poll: Poll): void {
    if (poll.gap) return;
    const member = this.members.get(poll.client);
    const wait = this.ended || !member ? 0 : Math.max(0, member.lastAnswer + GAP - Date.now());
    poll.gap = setTimeout(() => this.answer(poll), wait);
  }

  private state(since: string, member: Member | null): EventsAnswer {
    const now = Date.now();
    const humanPresence: Presence[] = [...this.members.values()].map(({ client, name, color, state }) => ({ client, name, color, state }));
    const agentPresence: Presence[] = [...this.agents.values()].map((a) => ({
      client: a.client,
      name: a.name,
      color: a.color,
      agent: a.agent,
      state: a.state ? { ...a.state, away: now - a.lastSeen > AGENT_AWAY, typing: false } : null,
    }));
    const presence: Presence[] = [...humanPresence, ...agentPresence];
    const answer: EventsAnswer = { v: this.authority.version, ops: this.authority.since(since), presence, people: this.list(), tex: this.texRev };
    if (!member || member.knownSeen < this.knownRev) answer.known = this.known();
    if (this.writeRev && (!member || member.writeSeen < this.writeRev)) answer.writeError = this.writeError ?? (this.texError === null ? null : { message: this.texError, unwritten: 0, file: 'tex.js' });
    if (member) this.feedList.forEach((f, i) => member.feeds[i] < revOf(f, member.person) && f.write(answer, member.feeds[i], since, member.person));
    return answer;
  }

  private answer(poll: Poll): void {
    if (!this.polls.delete(poll)) return;
    clearTimeout(poll.hold);
    if (poll.gap) clearTimeout(poll.gap);
    const member = this.members.get(poll.client) ?? null;
    const answer = this.state(poll.since, member);
    if (member) {
      member.seen = this.rev;
      member.knownSeen = this.knownRev;
      member.writeSeen = this.writeRev;
      member.feeds = this.feedList.map((f) => revOf(f, member.person));
      member.lastAnswer = Date.now();
      member.polls--;
    }
    const end = this.ended ?? this.ends.get(poll.client);
    if (end) {
      answer.ended = end;
      this.told(poll.client);
    }
    poll.done(answer);
  }

  private sweep(): void {
    const now = Date.now();
    let gone = false;
    for (const [client, member] of this.members) {
      if (member.polls === 0 && (now - member.lastSeen > GONE || (!member.polled && now - member.joined > FIRST_POLL))) {
        this.members.delete(client);
        gone = true;
      }
    }
    for (const [client, agent] of this.agents) {
      if (now - agent.lastSeen > AGENT_GONE) {
        this.agents.delete(client);
        gone = true;
      } else {
        const away = now - agent.lastSeen > AGENT_AWAY;
        if (away !== agent.wasAway) {
          agent.wasAway = away;
          gone = true;
        }
      }
    }
    if (gone) this.changed();
  }

  private json(): string {
    return `${JSON.stringify([...this.others, ...this.records.values()], null, 1)}\n`;
  }

  private save(): void {
    if (!this.file) return;
    this.dirty = true;
    if (this.saveTimer || this.saving) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void this.flush();
    }, Math.max(0, this.savedAt + SAVE_GAP - Date.now()));
    this.saveTimer.unref?.();
  }

  private async flush(): Promise<void> {
    if (!this.file || !this.dirty) return;
    this.dirty = false;
    this.savedAt = Date.now();
    const tmp = `${this.file}.${randomBytes(6).toString('hex')}.tmp`;
    this.saving = (async () => {
      try {
        await writeFile(tmp, this.json());
        await renameRetried(tmp, this.file!);
      } catch (e) {
        await unlink(tmp).catch(() => {});
        this.log(`could not write ${this.file}: ${(e as Error).message}`);
        this.dirty = true;
      }
    })();
    await this.saving;
    this.saving = null;
    if (this.dirty) this.save();
  }

  private saveSync(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    if (!this.file || (!this.dirty && !this.saving)) return;
    this.dirty = false;
    const tmp = `${this.file}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      writeFileSync(tmp, this.json());
      renameRetriedSync(tmp, this.file);
    } catch (e) {
      this.log(`could not write ${this.file}: ${(e as Error).message}`);
      try {
        unlinkSync(tmp);
      } catch {}
    }
  }
}
