import { loadConfig } from './config.ts';
import { startAppServer } from './http.ts';

async function main(): Promise<void> {
  const config = loadConfig();
  const running = await startAppServer(config);
  process.stderr.write(`beeson-slides web server listening on ${running.url} (public: ${config.publicUrl}${running.deckOrigin ? `, decks: ${running.deckOrigin}` : ''}${running.showOrigin ? `, show links: ${running.showOrigin}` : ''})\n`);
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
