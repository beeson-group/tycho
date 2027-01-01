export async function traced(page, run, includedCategories = ['devtools.timeline']) {
  await page.send('Tracing.start', { transferMode: 'ReturnAsStream', traceConfig: { includedCategories } });
  await run();
  await page.evaluate('true');
  const ended = page.next('Tracing.tracingComplete');
  await page.send('Tracing.end');
  const { stream } = await ended;
  let text = '';
  for (let eof = false; !eof;) {
    const part = await page.send('IO.read', { handle: stream, size: 1 << 20 });
    text += part.base64Encoded ? Buffer.from(part.data, 'base64').toString('utf8') : part.data;
    eof = part.eof;
  }
  return JSON.parse(text).traceEvents;
}

export const styledIn = async (page, run) => (await traced(page, run)).filter((e) => e.name === 'UpdateLayoutTree' && 'elementCount' in e.args).reduce((n, e) => n + e.args.elementCount, 0);
