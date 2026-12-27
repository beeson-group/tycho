import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { deckUrl, launch, printView } from './chrome.mjs';
import { serveTalk } from './folder.mjs';

const USAGE = 'Usage: node scripts/export-pdf.mjs [--mode dark|light] [deck] [output]';
let values, positionals;
try {
  ({ values, positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      mode: { type: 'string' },
    },
  }));
} catch (error) {
  console.error(`${error.message}. ${USAGE}`);
  process.exit(1);
}
const { mode } = values;
if (mode !== undefined && mode !== 'dark' && mode !== 'light') {
  console.error(`unknown mode ${mode}. ${USAGE}`);
  process.exit(1);
}
const [deck = 'index.html', output = 'slides.pdf'] = positionals;

function countPdfPages(pdf) {
  const text = pdf.toString('latin1');
  const counts = [...text.matchAll(/\/Type\s*\/Pages\b[^>]*?\/Count\s+(\d+)|\/Count\s+(\d+)[^>]*?\/Type\s*\/Pages\b/g)]
    .map((m) => Number(m[1] ?? m[2]));
  if (counts.length) return Math.max(...counts);
  return text.match(/\/Type\s*\/Page\b(?!s)/g)?.length ?? 0;
}

const talk = await serveTalk(deck);
const browser = await launch({ proxy: talk.proxy });
let failed = false;
try {
  const page = await browser.newPage();
  await printView(page, deckUrl(talk.url, `print-pdf&still${mode ? `&theme=${mode}` : ''}`));
  const steps = await page.evaluate(`document.querySelectorAll('.pdf-page').length`);
  const pdf = Buffer.from(
    (await page.pdf()).toString('latin1').replace(/\/URI \((?:\\.|[^\\)])*\)/g, (uri) => talk.named(uri).padEnd(uri.length)),
    'latin1',
  );
  writeFileSync(output, pdf);
  const pages = countPdfPages(readFileSync(output));
  console.log(`${output}: ${pages} pages for ${steps} steps of ${deck}`);
  if (pages !== steps) {
    console.error(`page count ${pages} is not equal to step count ${steps}, look for a page break inside a slide`);
    failed = true;
  }
  for (const error of new Set(page.errors.map(talk.named))) console.error(`page error: ${error}`);
  if (page.errors.length) failed = true;
} catch (error) {
  console.error(talk.named(error.stack));
  failed = true;
} finally {
  await browser.close();
}
process.exit(failed ? 1 : 0);
