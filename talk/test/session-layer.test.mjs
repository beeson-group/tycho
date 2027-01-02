import assert from 'node:assert/strict';
import { test } from 'node:test';
import { caretAtEnd, frame, front } from './helpers/apply.mjs';
import { C, clean, converge, show } from './helpers/client.mjs';
import { el, session, untilDrawn } from './helpers/presence.mjs';
import { until } from './helpers/session.mjs';


test('two carets in one paragraph are displayed as two bars with the name flags of their people, and a selection of one of them as a highlight outside the text', { timeout: 120_000 }, async (t) => {
  const { server, pages: [ana, ben, cy] } = await session(t, ['Ana', 'Ben', 'Cy']);
  for (const page of [ana, ben, cy]) await show(page, 'Two');
  const p = el(1, 'p');
  await caretAtEnd(ana, p);
  await front(ben);
  await ben.evaluate(`(() => { const p = ${p}; p.focus(); const t = p.firstChild; getSelection().setBaseAndExtent(t, 0, t, 'Second'.length); })()`);
  await until(() => cy.evaluate(`${C}.resolved().filter((r) => r.caret).length === 2`), 'the carets of Ana and Ben on the page of Cy');
  const d = await untilDrawn(cy, (d) => d.carets.length === 2, 'the two caret bars on the page of Cy');
  assert.deepEqual([...new Set(d.flags.map((f) => f.text))].sort(), ['Ana', 'Ben'], 'a name flag of each person');
  assert.ok(Math.abs(d.carets[0].x - d.carets[1].x) > 20, `the bars are apart, at ${JSON.stringify(d.carets)}`);
  const name = `beeson-c${await cy.evaluate(`${C}.resolved().find((r) => r.name === 'Ben').color % 4`)}`;
  await until(async () => {
    await front(cy);
    await frame(cy);
    return cy.evaluate(`[...(CSS.highlights.get(${JSON.stringify(name)}) ?? [])].map((r) => r.toString()).join() === 'Second'`);
  }, 'the highlight of the selection of Ben on the page of Cy');
  assert.equal(await cy.evaluate(`${p}.innerHTML`), 'Second slide');
  const saved = await converge(server, [ana, ben, cy]);
  assert.ok(saved.includes('  <p>Second slide</p>') && !saved.includes('beeson-c') && !saved.includes('highlight'), 'the file keeps the paragraph without the highlight');
  clean(ana);
  clean(ben);
  clean(cy);
});


