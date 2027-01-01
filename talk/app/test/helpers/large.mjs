import { createServer, connect } from 'node:net';
import { SyncAccount } from '../../../src/sync/talk.ts';
import { edit, registrationOf } from './sync.mjs';

export const CHANGES = 300;
const SLIDES = 100;
const PICTURE_BYTES = 37_500;

const picture = (slide) => {
  const ends = ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360"><path fill="none" stroke="#7c3aed" d="M0 180', '"/></svg>'];
  const points = [];
  for (let i = 0, bytes = 0; bytes < PICTURE_BYTES; i++)
    bytes += points.push(`L${(i * 7919 * (slide + 1)) % 640} ${(i * 104729) % 360}`) && points.at(-1).length;
  return `data:image/svg+xml;base64,${Buffer.from(ends.join(points.join(''))).toString('base64')}`;
};
const slides = () =>
  Array.from(
    { length: SLIDES },
    (_, i) => `<section>\n  <h2>Slide ${i}</h2>\n  <p>Words of slide ${i}.</p>\n  <img src="${picture(i)}" width="320" height="180" alt="">\n</section>\n`,
  ).join('');

export function largeDeck(deck) {
  const at = deck.lastIndexOf('</section>') + '</section>'.length;
  return `${deck.slice(0, at)}\n${slides()}${deck.slice(at)}`;
}

export const wordsIn = (text) => new Set(text.match(/ word\d+/g)).size;

export async function changing({ url, session, key }) {
  const account = new SyncAccount({ url, session, key });
  const [{ id }] = await account.talks();
  const talk = await account.open(id);
  await talk.sync();
  let word = 0;
  return async (count) => {
    for (let i = 0; i < count; i++) {
      const { text } = talk;
      const at = text.indexOf('.</p>', text.indexOf(`<h2>Slide ${1 + (word % (SLIDES - 1))}</h2>`));
      edit(talk, `${text.slice(0, at)} word${word++}${text.slice(at)}`);
      while (talk.unsent) await talk.sync();
    }
    return word;
  };
}

export async function gateTo(t, server) {
  const { port } = new URL(server.url);
  const sockets = new Set();
  let shut = false;
  const gate = createServer((from) => {
    if (shut) return from.destroy();
    const to = connect(port, '127.0.0.1');
    for (const [one, other] of [
      [from, to],
      [to, from],
    ]) {
      sockets.add(one);
      one.on('error', () => other.destroy());
      one.on('close', () => (sockets.delete(one), other.destroy()));
      one.pipe(other);
    }
  });
  await new Promise((done) => gate.listen(0, '127.0.0.1', done));
  const close = () => {
    shut = true;
    for (const socket of sockets) socket.destroy();
  };
  t.after(() => (close(), gate.close()));
  return { registration: { ...registrationOf(server), server: `http://127.0.0.1:${gate.address().port}` }, close, open: () => void (shut = false) };
}
