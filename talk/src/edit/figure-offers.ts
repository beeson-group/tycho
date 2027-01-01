import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { FAILED, sizeOfSvg } from '../figure-passes.mjs';
import { ENGINE_FOLDER } from '../layout.mjs';
import type { FigureAnswer, FigureError, FigureJob } from '../session/protocol.ts';

const UNTAKEN = 10_000;
const UNANSWERED = 180_000;
const LOOK = 250;
const MOST_ERRORS = 50;
const LONGEST_MESSAGE = 2000;

type Offer = { id: string; client: string; job: FigureJob; until: number; done: (answer: FigureAnswer | null) => void };
export type OffersOptions = { present: (client: string) => boolean; trusted: (client: string) => boolean; changed: () => void };

const isText = (value: unknown, longest = Infinity): value is string => typeof value === 'string' && value.length <= longest;
const plain = (text: string) => text.replace(/\p{Cc}/gu, ' ');

function errorOf(value: unknown): FigureError | null {
  const { file, line, message } = (value ?? {}) as Record<string, unknown>;
  if (!isText(message) || !(file === null || isText(file, LONGEST_MESSAGE)) || !(line === null || (Number.isSafeInteger(line) && (line as number) > 0))) return null;
  return { file: file === null ? null : plain(file), line: line as number | null, message: plain(message).slice(0, LONGEST_MESSAGE) };
}

export function engineIn(root: string): string | null {
  const folder = join(root, ENGINE_FOLDER);
  return (existsSync(folder) && readdirSync(folder).find((name) => /^index\.[0-9a-f]{16}\.gz$/.test(name))) || null;
}

export function answerOf(value: unknown, job: FigureJob): FigureAnswer | null {
  if (!value || typeof value !== 'object') return null;
  const { light, dark, factor, errors, inputs, incomplete } = value as Record<string, unknown>;
  if (!Array.isArray(inputs) || !inputs.every((path) => typeof path === 'string' && Object.hasOwn(job.files, path))) return null;
  const rest = { inputs: [...new Set(inputs as string[])].sort(), ...(incomplete === true ? { incomplete: true as const } : {}) };
  if (errors !== undefined) {
    if (!Array.isArray(errors) || !errors.length || errors.length > MOST_ERRORS) return null;
    const read = errors.map(errorOf);
    return read.every((error) => error !== null) ? { errors: read, ...rest } : null;
  }
  if (typeof factor !== 'number' || !(factor > 0 && factor <= 1)) return null;
  const whole = [light, dark].every((svg) => {
    if (!isText(svg) || !/^\s*(?:<\?xml[^>]*>\s*)?(?:<!--[^>]*-->\s*)?<svg\b/.test(svg) || !/<\/svg>\s*$/.test(svg)) return false;
    const { width, height } = sizeOfSvg(svg);
    return Number.isFinite(width) && Number.isFinite(height);
  });
  return whole ? { light: light as string, dark: dark as string, factor, ...rest } : null;
}

export class FigureOffers {
  private able = new Set<string>();
  private offer: Offer | null = null;
  private options: OffersOptions;

  constructor(options: OffersOptions) {
    this.options = options;
  }

  get current(): { id: string; client: string } | null {
    return this.offer && { id: this.offer.id, client: this.offer.client };
  }

  get ready(): boolean {
    return this.clients(null).length > 0;
  }

  polled(client: string, able: boolean): void {
    if (able === this.able.has(client)) return;
    if (able) this.able.add(client);
    else this.able.delete(client);
    this.options.changed();
  }

  async run(job: FigureJob, asker: string | null, signal: AbortSignal): Promise<FigureAnswer | null> {
    for (const client of this.clients(asker)) {
      const answer = signal.aborted ? null : await this.ask(client, job, signal);
      if (answer) return answer;
    }
    return null;
  }

  take(client: string, id: unknown): FigureJob | null {
    if (this.offer?.client !== client || this.offer.id !== id) return null;
    this.offer.until = Date.now() + UNANSWERED;
    return this.offer.job;
  }

  answer(client: string, id: unknown, value: unknown): boolean {
    if (this.offer?.client !== client || this.offer.id !== id) return false;
    const { job, done } = this.offer;
    const answer = value === null ? null : answerOf(value, job);
    done(answer ?? (value === null ? null : { errors: [{ file: `tikz/${job.name}.tex`, line: null, message: FAILED }], inputs: [], incomplete: true }));
    return value === null || answer !== null;
  }

  private clients(asker: string | null): string[] {
    for (const client of this.able) if (!this.options.present(client)) this.able.delete(client);
    const trusted = [...this.able].filter((client) => client !== asker && this.options.trusted(client));
    return asker !== null && this.able.has(asker) ? [asker, ...trusted] : trusted;
  }

  private ask(client: string, job: FigureJob, signal: AbortSignal): Promise<FigureAnswer | null> {
    return new Promise((answered) => {
      const done = (answer: FigureAnswer | null) => {
        if (this.offer !== offer) return;
        clearInterval(watch);
        signal.removeEventListener('abort', stop);
        this.offer = null;
        this.options.changed();
        answered(answer);
      };
      const stop = () => done(null);
      const offer: Offer = { id: randomBytes(12).toString('base64url'), client, job, until: Date.now() + UNTAKEN, done };
      const watch = setInterval(() => (Date.now() > offer.until || !this.options.present(client)) && stop(), LOOK);
      signal.addEventListener('abort', stop, { once: true });
      this.offer = offer;
      this.options.changed();
    });
  }
}
