import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';
import { deckUrl, launch } from '../scripts/chrome.mjs';
import { launch as launchDriver, serve } from '../scripts/webdriver.mjs';
import * as Seal from '../src/sync/seal.ts';

const geckodriver = !!process.env.GECKOWEBDRIVER || !spawnSync('geckodriver', ['--version']).error;
const SKIP = {
  chrome: false,
  firefox: !geckodriver && 'geckodriver is not installed',
  safari: (process.platform !== 'darwin' || !existsSync('/usr/bin/safaridriver')) && 'Safari runs on macOS only',
};
const TEXT = 'Halo orbits, 😀, and a line\nwith "quotes"';

async function exchange(Seal, { publicKey, text, box }) {
  const { fromBase64Url, NewerFormat, PersonKey, sumOf, TalkKey, textOf, toBase64Url, utf8 } = Seal;
  const person = await PersonKey.make();
  const again = await PersonKey.from(person.text);
  const key = await TalkKey.make('a-talk');
  const own = await again.unwrap('a-talk', await key.wrapFor(person.publicKey));
  const large = new Uint8Array(1_000_000).fill(7);
  const opened = await own.open('large', await key.seal('large', large));
  const refused = async (label, change) => {
    const sealed = await key.seal('a label', utf8(text));
    change(sealed);
    return key.open(label, sealed).then(
      () => 'opened',
      (e) => (e instanceof NewerFormat ? 'newer' : 'refused'),
    );
  };
  const given = await TalkKey.from('b-talk', fromBase64Url(box.key));
  return {
    same: again.publicKey === person.publicKey && toBase64Url(own.raw) === toBase64Url(key.raw),
    large: opened.length === large.length && opened.every((byte) => byte === 7),
    refused: [
      await refused('another label', () => {}),
      await refused('a label', (sealed) => (sealed[20] ^= 1)),
      await refused('a label', (sealed) => (sealed[0] = 0)),
      await refused('a label', (sealed) => (sealed[0] = 2)),
    ],
    text: textOf(await given.open('a label', fromBase64Url(box.sealed))),
    names: [await given.partId('notes.txt'), await given.fileIdOf('a-part', await sumOf(utf8(text)))],
    wrapped: toBase64Url(await key.wrapFor(publicKey)),
    sealed: toBase64Url(await key.seal('a label', utf8(text))),
  };
}

for (const name of Object.keys(SKIP)) {
  test(`a text sealed in ${name} is opened in Node.js, and the other way around`, { skip: SKIP[name], timeout: 120_000 }, async (t) => {
    const { PersonKey, TalkKey, textOf, toBase64Url, fromBase64Url, utf8 } = Seal;
    const folder = mkdtempSync(join(tmpdir(), 'tycho-talk-seal-'));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    await build({ entryPoints: ['src/sync/seal.ts'], bundle: true, format: 'iife', globalName: 'Seal', outfile: join(folder, 'seal.js') });
    writeFileSync(join(folder, 'index.html'), '<!doctype html><title>Seal</title><script src="seal.js"></script>');
    const site = name === 'safari' ? await serve(folder) : null;
    t.after(() => site?.close());
    const browser = await (name === 'chrome' ? launch() : launchDriver(name));
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.goto(deckUrl(site ? `${site.origin}/index.html` : join(folder, 'index.html')));

    const person = await PersonKey.make();
    const key = await TalkKey.make('b-talk');
    const given = { publicKey: person.publicKey, text: TEXT, box: { key: toBase64Url(key.raw), sealed: toBase64Url(await key.seal('a label', utf8(TEXT))) } };
    const found = await page.evaluate(`(${exchange})(Seal, ${JSON.stringify(given)})`);
    assert.deepEqual([found.same, found.large, found.refused], [true, true, ['refused', 'refused', 'refused', 'newer']]);
    assert.equal(found.text, TEXT);
    assert.deepEqual(found.names, [await key.partId('notes.txt'), await key.fileIdOf('a-part', await Seal.sumOf(utf8(TEXT)))]);
    const theirs = await person.unwrap('a-talk', fromBase64Url(found.wrapped));
    assert.equal(textOf(await theirs.open('a label', fromBase64Url(found.sealed))), TEXT);
  });
}
