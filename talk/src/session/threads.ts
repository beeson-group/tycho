import type { Comment, CommentReply } from './protocol.ts';

const sorted = (fields: object) => Object.entries(fields).sort();

const replyWords = ({ edited, ...rest }: CommentReply) => sorted({ ...rest, edited: edited ?? 0 });

const threadWords = ({ anchor: _, slide: __, removed: ___, mentions: ____, edited, replies, ...rest }: Comment) => [
  sorted({ ...rest, edited: edited ?? 0 }),
  replies.map(replyWords),
];

const byId = <T extends { id: string }>(list: T[]): T[] => [...list].sort((a, b) => (a.id < b.id ? -1 : 1));

export const wordsOf = (threads: Comment[], others: { id: string }[]): string => JSON.stringify([byId(threads).map(threadWords), byId(others)]);

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function mergeEach<T extends { id: string }>(
  base: T[],
  ours: T[],
  theirs: T[],
  words: (one: T) => unknown,
  both: (was: T | undefined, our: T, their: T) => T,
): T[] {
  const [was, there] = [base, theirs].map((list) => new Map(list.map((one) => [one.id, one])));
  const here = new Set(ours.map(({ id }) => id));
  const changed = (one: T) => !was.has(one.id) || !same(words(was.get(one.id)!), words(one));
  return [
    ...ours
      .filter((one) => there.has(one.id) || changed(one))
      .map((one) => {
        const their = there.get(one.id);
        return !their || same(words(one), words(their)) ? one : both(was.get(one.id), one, their);
      }),
    ...theirs.filter((one) => !here.has(one.id) && changed(one)),
  ];
}

function mergeFields<T extends { text: string; edited?: number }>(was: T | undefined, our: T, their: T, own: (keyof T)[] = []): T {
  const out = { ...our };
  for (const name of Object.keys({ ...our, ...their }) as (keyof T)[]) {
    if (own.includes(name) || !same(was?.[name], our[name])) continue;
    if (their[name] === undefined) delete out[name];
    else out[name] = their[name];
  }
  const { text, edited } = (their.edited ?? 0) > (our.edited ?? 0) ? their : our;
  const { edited: _, ...rest } = out;
  return { ...rest, text, ...(edited === undefined ? {} : { edited }) } as T;
}

const mergeReply = (was: CommentReply | undefined, our: CommentReply, their: CommentReply): CommentReply => mergeFields(was, our, their);

const mergeThread = (was: Comment | undefined, our: Comment, their: Comment): Comment => ({
  ...mergeFields(was, our, their, ['anchor', 'slide', 'removed', 'mentions']),
  replies: mergeEach(was?.replies ?? [], our.replies, their.replies, replyWords, mergeReply).sort((a, b) => a.time - b.time || (a.id < b.id ? -1 : 1)),
});

export const mergeThreads = (base: Comment[], ours: Comment[], theirs: Comment[]): Comment[] => mergeEach(base, ours, theirs, threadWords, mergeThread);

export const mergeOthers = <T extends { id: string }>(base: T[], ours: T[], theirs: T[]): T[] =>
  mergeEach(
    base,
    ours,
    theirs,
    (one) => one,
    (_, __, their) => their,
  );
