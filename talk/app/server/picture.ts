import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { meterOf } from '../../src/edit/disk.ts';
import { applyTextEdits, classesOf, tokenize } from '../../src/editor/tokens.ts';
import { OUTLINE, runningHeads } from '../../src/heads.ts';
import { THEOREM } from '../../src/kinds.ts';
import { MEDIA, referenceKind } from '../../src/layout.mjs';
import { paperIn } from '../../src/paper.ts';
import type { DeckCheck } from '../../src/session/authority.ts';
import { attrOf, coverIn, coverMarks, deckSlides, hashOf, inputsOf, PICTURE } from './verify.ts';

export type Deck = { cover: number; paper: boolean; shared: string; media: string[]; slides: { own: string; place: string; media: string[] }[] };
export type CodeMedia = Map<string, { stamp: string; media: string[] }>;

const APPLIED = new Set(['style', 'link', 'base', 'meta']);
const RUN = /^$|^(text|application)\/(x-)?(java|ecma)script$|^(module|importmap)$/;
const DEFINES = /\\(?:(?:re)?new(?:command|environment)|providecommand|DeclareRobustCommand|DeclareMathOperator|[gex]?def|let|label|definecolor|require)(?![A-Za-z])/;
const MEDIA_END = new RegExp(`\\.(?:${MEDIA.join('|')})(?![\\w.])`, 'gi');
const LONGEST_NAME = 255;
const MOST_FOUND = 20_000;
const SAME_ID = 8;
const OF_THEME = /(?:^|[^\w.-])(?:theme|brand)\/[^\s"'`]*$/;
const [THEOREM_TAG, THEOREM_CLASS] = THEOREM.split('.');

const nameOf = (path: string): string => {
  let name = path;
  try {
    name = decodeURIComponent(path);
  } catch {}
  return name.normalize('NFC').match(/[^\s"'`()<>{}|,;:=\\/?#]*$/)![0];
};

const mediaIn = (text: string): string[] => {
  const found = new Set<string>();
  let n = 0;
  for (const { index, 0: end } of text.matchAll(MEDIA_END)) {
    if (++n > MOST_FOUND) break;
    const path = text.slice(Math.max(0, index - LONGEST_NAME), index) + end;
    if (!OF_THEME.test(path)) found.add(nameOf(/[^\s"'`()]*$/.exec(path)![0]));
  }
  return [...found];
};

export function pictured(html: string): Deck {
  const tokens = tokenize(html);
  const { leaves, tags, ranges, frame } = deckSlides(html, tokens);
  const none = () => ({ refers: new Set<string>(), lettered: false, outlined: false, reaches: false, theorems: '' });
  const found = leaves.map(none);
  const outside = none();
  let theorems = '';
  let references = 0;
  const defined = new Map<string, number[]>();
  let slide = 0;
  for (const token of tokens) {
    while (slide < ranges.length && token.start >= ranges[slide].end) slide++;
    const at = token.start >= (ranges[slide]?.start ?? Infinity) ? found[slide] : outside;
    if (token.type === 'text' && !token.raw && DEFINES.test(html.slice(token.start, token.end))) at.reaches = true;
    if (token.type !== 'start') continue;
    const { name, attrs } = token;
    for (const attr of attrs) {
      const value = attr.value ?? '';
      if (value.includes('#')) {
        for (const [, id] of value.matchAll(/#([^\s"')]+)/g)) {
          if (++references > MOST_FOUND) break;
          at.refers.add(id);
        }
      }
      if (attr.name.startsWith('data-')) at.refers.add(value);
      if (attr.name === 'id' && at !== outside) {
        const slides = defined.get(value) ?? [];
        if (slides.at(-1) !== slide && slides.length < SAME_ID) defined.set(value, [...slides, slide]);
      }
    }
    if (name === 'h1' || name === 'h2') at.lettered = true;
    if ((name === 'ol' || name === 'ul') && classesOf(token).includes(OUTLINE)) at.outlined = true;
    if (name === THEOREM_TAG && classesOf(token).includes(THEOREM_CLASS)) at.theorems = theorems = hashOf(theorems + html.slice(token.start, token.end));
    if (APPLIED.has(name) || (name === 'script' && RUN.test(attrOf(token, 'type')?.value?.trim().toLowerCase() ?? ''))) at.reaches = true;
  }
  const equal = new Map<string, number>();
  const own = leaves.map((leaf, i) => {
    const shift = ranges[i].end - leaf.length;
    const hash = hashOf(applyTextEdits(leaf, coverMarks(html, [tags[i]]).map((e) => ({ ...e, start: e.start - shift, end: e.end - shift }))));
    const before = equal.get(hash) ?? 0;
    equal.set(hash, before + 1);
    return before ? hashOf(`${hash} ${before}`) : hash;
  });
  const heads = runningHeads(found.map(({ lettered }, i) => ({ has: (name) => classesOf(tags[i]).includes(name), lettered, heading: () => own[i] }))).map(({ text }) => text);
  const outline = hashOf(JSON.stringify([...new Set(heads)]));
  const defining = ({ refers }: (typeof found)[number], i: number) => {
    const from = new Set<number>();
    for (const id of refers) for (const k of defined.get(id) ?? []) from.add(k);
    return [...from].flatMap((k) => (k === i ? [] : [[own[k], k - i]]));
  };
  const reaching = found.flatMap(({ reaches }, i) => (reaches ? [i] : []));
  return {
    cover: coverIn(tags),
    paper: !!paperIn(html),
    shared: hashOf(JSON.stringify([frame.replace(/\s+/g, ' '), ...reaching.map((i) => own[i])])),
    media: [frame, ...reaching.map((i) => leaves[i])].flatMap(mediaIn),
    slides: found.map((slide, i) => ({
      own: own[i],
      place: JSON.stringify([heads[i], slide.outlined && outline, slide.theorems || [], defining(slide, i)]),
      media: mediaIn(leaves[i]),
    })),
  };
}

export function pictureKeys(deck: Deck, talk: { root: string; theme: string; poster: boolean; checkDeck?: DeckCheck }, known: CodeMedia = new Map()): string[] {
  const files = inputsOf(talk.root).map((file) => ({ ...file, media: MEDIA.includes(file.path.split('.').pop()!.toLowerCase()) ? nameOf(file.path) : null }));
  const meter = meterOf(talk.checkDeck);
  const byCode = files.flatMap(({ path, size, stamp }) => {
    if (!['html', 'css', 'script'].includes(referenceKind(path) ?? '') && !path.endsWith('.json')) return [];
    try {
      meter(size);
      if (known.get(path)?.stamp !== stamp) known.set(path, { stamp, media: mediaIn(readFileSync(join(talk.root, path), 'utf8')) });
    } catch {}
    return known.get(path)?.media ?? [];
  });
  const byAll = new Set([...deck.media, ...byCode]);
  const there = new Set(files.map(({ media }) => media));
  const users = new Map<string, number[]>();
  deck.slides.forEach(({ media }, i) =>
    media.forEach((name) => {
      const slides = users.get(name);
      if (slides) slides.push(i);
      else users.set(name, [i]);
    }),
  );
  const built = [...byAll, ...users.keys()].some((name) => !there.has(name));
  const named: string[][] = deck.slides.map(() => []);
  const everywhere: string[] = [];
  for (const { media, stamp } of files) {
    if (media === null || byAll.has(media)) everywhere.push(stamp);
    else if (users.has(media)) for (const i of users.get(media)!) named[i].push(stamp);
    else if (built) everywhere.push(stamp);
  }
  const shared = hashOf(JSON.stringify([PICTURE, talk.poster, talk.theme, deck.shared, everywhere]));
  return deck.slides.map(({ own, place }, i) => `${own}.${hashOf(JSON.stringify([shared, place, named[i]]))}`);
}
