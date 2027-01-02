import { readFileSync } from 'node:fs';

async function main(): Promise<void> {
  const { engines } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { engines: { node: string } };
  const lowest = engines.node.replace('>=', '');
  if (process.versions.node.localeCompare(lowest, 'en', { numeric: true }) < 0) {
    process.stderr.write(
      `The server of tycho.talk needs Node.js ${lowest} or later, and this is Node.js ${process.versions.node}. Install a newer one from https://nodejs.org\n`,
    );
    process.exitCode = 1;
    return;
  }
  const [{ loadConfig }, { startAppServer }] = await Promise.all([import('./config.ts'), import('./http.ts')]);
  const config = loadConfig();
  const running = await startAppServer(config);
  process.stderr.write(`tycho-talk web server listening on ${running.url} (public: ${config.publicUrl}${running.deckOrigin ? `, decks: ${running.deckOrigin}` : ''}${running.showOrigin ? `, show links: ${running.showOrigin}` : ''})\n`);
  const stop = () => {
    void running.close().finally(() => process.exit(0));
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    try {
      process.on(signal, stop);
    } catch {}
  }
}

void main();
