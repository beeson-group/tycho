import { changes } from '../../editor/merge.ts';
import { mergeTexts } from '../patch.ts';
import { cleanPersonName, NAME_MAX, nameKey, type HelloAnswer, type HelloRequest, type Taken } from '../protocol.ts';
import type { Client } from './client.ts';
import { accept, beforeJoin, joined, retiring, type Copy } from './copy.ts';
import { bdi, fitClass, make, style } from './dom.ts';
import { Failure } from './transport.ts';

export const NAME = 'beeson-session-name';
const PERSON = 'beeson-session-person';
const CLAIM = 'beeson-session-claim';

const CSS = `
.beeson-session-name label { display: flex; align-items: center; gap: 10px; margin: 0 0 16px; }
.beeson-session-name label > span:first-child { flex: none; }
.beeson-session-name input { flex: 1; min-width: 0; height: 32px; box-sizing: border-box; padding: 0 8px; font: inherit; border: 1px solid var(--ed-control-line); border-radius: 6px; background: var(--ed-control); color: var(--ed-text); }
.beeson-session-name .swatch { flex: none; display: inline-grid; place-items: center; width: 32px; height: 32px; border-radius: 50%; background: var(--tone, var(--ed-pressed)); color: var(--ink, var(--ed-text)); font: 600 12px/1 system-ui, -apple-system, "Segoe UI", sans-serif; }
.beeson-session-name .error { margin: -8px 0 12px; color: var(--ed-text); }
.beeson-session-name .error:empty { display: none; }
`;

export function stored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function store(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {}
}

type Segmenter = { segment(s: string): Iterable<{ segment: string }> };
let segmenter: Segmenter | null | undefined;

export function initials(name: string): string {
  const graphemes = (s: string): string[] => {
    if (segmenter === undefined) {
      const Made = (Intl as { Segmenter?: new (l?: string, o?: { granularity: 'grapheme' }) => Segmenter }).Segmenter;
      segmenter = Made ? new Made(undefined, { granularity: 'grapheme' }) : null;
    }
    return segmenter ? Array.from(segmenter.segment(s), (x) => x.segment) : Array.from(s);
  };
  const words = name.trim().split(/[\s._-]+/).filter(Boolean);
  if (!words.length) return '';
  if (words.length === 1) return graphemes(words[0]).slice(0, 2).join('').toUpperCase();
  return (graphemes(words[0])[0] + graphemes(words[words.length - 1])[0]).toUpperCase();
}

export function nameField(value: string, error = ''): { body: HTMLElement; input: HTMLInputElement; swatch: HTMLElement; note: HTMLElement } {
  style('join', CSS);
  const body = make('div', 'beeson-session-name');
  const label = make('label');
  const input = make('input');
  input.type = 'text';
  input.autocomplete = 'name';
  input.spellcheck = false;
  input.value = value;
  const swatch = make('span', 'swatch');
  swatch.setAttribute('aria-hidden', 'true');
  const show = () => (swatch.textContent = initials(input.value));
  const cut = (e?: Event) => {
    const chars = Array.from(input.value);
    if (!(e as InputEvent | undefined)?.isComposing && chars.length > NAME_MAX) input.value = chars.slice(0, NAME_MAX).join('');
  };
  input.addEventListener('input', cut);
  input.addEventListener('compositionend', () => (cut(), show()));
  input.addEventListener('input', show);
  show();
  label.append(make('span', '', 'Your name'), input, swatch);
  const note = make('p', 'error', error);
  note.setAttribute('role', 'alert');
  body.append(label, note);
  return { body, input, swatch, note };
}

function askName(client: Client, error = ''): Promise<string> {
  const { body, input, note } = nameField(stored(NAME) ?? '', error);
  return new Promise((done) => {
    const dialog = client.shell.dialog({
      title: 'Join the session',
      text: 'Type the name that the others will see on your edits and comments.',
      body,
      className: `beeson-session-join ${fitClass()}`,
      dismissable: false,
      stay: ['join'],
      buttons: [{ label: 'Join', value: 'join', primary: true }],
      onButton: () => {
        const name = cleanPersonName(input.value);
        if (!name) {
          note.textContent = 'Type a name first.';
          input.focus();
          return;
        }
        dialog.close('join');
        dialog.el.remove();
        done(name);
      },
    });
    void dialog.open();
    input.focus();
    input.select();
  });
}

export async function askTaken(client: Client, name: string): Promise<boolean> {
  const dialog = client.shell.dialog({
    title: `${name} has joined this talk before. Is this you?`,
    text: 'If you are not this person, choose “Use another name”. If you continue, you join as this person, and you can edit and delete the comments of this person.',
    buttons: [
      { label: 'Use another name', value: 'other' },
      { label: 'Yes, continue', value: 'claim', primary: true },
    ],
    dismissable: false,
  });
  dialog.heading.replaceChildren(bdi(name), ' has joined this talk before. Is this you?');
  try {
    return (await dialog.open('claim')) === 'claim';
  } finally {
    dialog.el.remove();
  }
}

export async function join(client: Client, text: string, v: string, copy: Copy | null = null, bootHello: HelloAnswer | null = null): Promise<void> {
  if (copy) copy = await accept(client, copy, text, v);
  if (bootHello && !copy) {
    store(NAME, bootHello.name);
    store(PERSON, bootHello.person);
    client.begin(bootHello, text, v);
    joined(client);
    beforeJoin(client, null);
    return;
  }
  const onto = (deck: string): string => {
    if (!copy || deck === copy.base) return copy?.mine ?? deck;
    const own = changes(text, deck);
    if (own === null) return deck;
    if (!own.length) return copy.mine;
    return mergeTexts(text, copy.mine, deck, true);
  };
  let early: Copy | null | undefined;
  client.port.onChange(() => {
    early = undefined;
    if (!client.snapshot()) client.refresh();
  });
  beforeJoin(client, () => {
    if (early !== undefined) return early;
    let deck: string;
    try {
      deck = client.port.text();
    } catch {
      return null;
    }
    early = copy ? { ...copy, mine: onto(deck) } : deck === text ? null : { base: text, v, mine: deck };
    return early;
  });
  let name = client.managed ? '' : cleanPersonName(stored(NAME) ?? '');
  let error = '';
  let claim = false;
  if (!client.managed) {
    try {
      claim = !!name && sessionStorage.getItem(CLAIM) === nameKey(name);
      sessionStorage.removeItem(CLAIM);
    } catch {}
  }
  for (;;) {
    if (!client.managed && !name) name = await askName(client, error);
    const request: HelloRequest = { name, v: copy?.v ?? v, retire: retiring(client), ...(copy?.sent ? { was: copy.sent.client } : {}), ...(claim ? { claim } : {}) };
    const person = client.managed ? null : stored(PERSON);
    if (person) request.person = person;
    let answer: HelloAnswer | Taken;
    try {
      answer = await client.hello(request);
    } catch (e) {
      if (!(e instanceof Failure) || client.managed) throw e;
      error = e.message;
      name = '';
      continue;
    }
    if ('taken' in answer) {
      claim = await askTaken(client, answer.taken.name);
      if (!claim) {
        error = '';
        name = '';
      }
      continue;
    }
    store(NAME, answer.name);
    store(PERSON, answer.person);
    if (copy) client.rewrite(onto);
    client.begin(answer, copy?.base ?? text, copy?.v ?? v, copy?.sent);
    joined(client);
    beforeJoin(client, null);
    return;
  }
}

export function claimOnReload(name: string): void {
  store(NAME, name);
  try {
    sessionStorage.setItem(CLAIM, nameKey(name));
  } catch {}
}

export async function rename(client: Client, name: string): Promise<'renamed' | 'taken'> {
  const answer = await client.transport.name(client.token, cleanPersonName(name));
  if ('taken' in answer) return 'taken';
  store(NAME, answer.name);
  client.setName(answer.name);
  return 'renamed';
}
