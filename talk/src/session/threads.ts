import type { Comment, CommentReply } from './protocol.ts';

const replyWords = ({ id, author, time, text, edited }: CommentReply) => [id, author, time, text, edited ?? 0];

const threadWords = ({ id, author, time, text, edited, resolved, replies }: Comment) => [
  ...[id, author, time, text, edited ?? 0],
  resolved ? [resolved.by, resolved.time] : 0,
  replies.map(replyWords),
];

export const wordsOf = (threads: Comment[]): string => JSON.stringify(threads.map(threadWords).sort((a, b) => (a[0]! < b[0]! ? -1 : 1)));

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

const later = <T extends { edited?: number }>(our: T, their: T): T => ((their.edited ?? 0) > (our.edited ?? 0) ? their : our);

function mergeThread(was: Comment | undefined, our: Comment, their: Comment): Comment {
  const { text, edited } = later(our, their);
  const resolved = same(was?.resolved, our.resolved) ? their.resolved : our.resolved;
  const replies = mergeEach(was?.replies ?? [], our.replies, their.replies, replyWords, (_, a, b) => later(a, b)).sort(
    (a, b) => a.time - b.time || (a.id < b.id ? -1 : 1),
  );
  const { edited: _, resolved: __, ...rest } = our;
  return { ...rest, text, replies, ...(edited === undefined ? {} : { edited }), ...(resolved ? { resolved } : {}) };
}

export const mergeThreads = (base: Comment[], ours: Comment[], theirs: Comment[]): Comment[] => mergeEach(base, ours, theirs, threadWords, mergeThread);
