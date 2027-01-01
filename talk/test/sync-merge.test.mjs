import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { Order } from '../src/sync/order.ts';
import { FORMAT } from '../src/sync/protocol.ts';
import { random } from './helpers/devices.mjs';

const MERGE_OF_FORMAT = { 1: 'hVxyb622twR6rtWDWj62Y6OcmmO3mrDdxB_P0OuD7qU' };

const DECK = `<!doctype html>\n<body>\n${Array.from({ length: 6 }, (_, i) => `<section>\n  <h2 title="A title">Slide ${i}</h2>\n  <p>Words of <b>slide ${i}</b> &amp; more 😀.</p>\n</section>\n`).join('')}</body>\n`;

function merged(seed) {
  const r = random(seed);
  const order = new Order(DECK, 0);
  const texts = [DECK];
  const hash = createHash('sha256');
  let voided = 0;
  const patchesIn = (text) => {
    const at = Array.from({ length: 1 + r.int(3) }, () => text.indexOf(' ', r.int(text.length - 80))).sort((a, b) => a - b);
    return at.flatMap((start, i) => {
      if (start < 0 || start === at[i - 1]) return [];
      const most = Math.min(text.length, at[i + 1] ?? text.length);
      const end = r.chance(0.6) ? start : Math.min(most, text.indexOf(' ', start + 1) + 1 || most);
      return [{ start, end, text: r.chance(0.2) && end > start ? '' : r.chance(0.3) ? 'w' : ` w${r.int(1000)}` }];
    });
  };
  for (let n = 1; n <= 300; n++) {
    const base = Math.max(0, n - 1 - r.int(8));
    const content = { sum: r.chance(0.05) ? '3-00000000' : order.sumFor(base), patches: patchesIn(texts[base]) };
    order.follow([{ n, client: `client-${r.int(5)}`, seq: n, base, content: r.chance(0.03) ? null : content }], n, (_, patches) => (voided += !patches));
    texts[n] = order.text;
    hash.update(`${order.text}\n${JSON.stringify(order.table())}\n${order.sumFor(n)}\n`);
  }
  assert.ok(voided > 20 && voided < 150, `${voided} changes are void`);
  return hash.digest('base64url');
}

test('a merge that gives another text has another format', () => {
  const found = createHash('sha256')
    .update(Array.from({ length: 10 }, (_, seed) => merged(seed)).join())
    .digest('base64url');
  assert.equal(
    found,
    MERGE_OF_FORMAT[FORMAT],
    'the text that a device makes of the same changes is another one than before, hence raise FORMAT in src/sync/protocol.ts, and add its value to MERGE_OF_FORMAT',
  );
});
