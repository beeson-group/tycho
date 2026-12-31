import { app } from 'electron';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Update } from '../../../app/web/src/desktop.ts';
import { isSquirrelEvent } from '../../squirrel.ts';

const releases = process.env.TYCHO_DESKTOP_TEST_RELEASES;
app.setActivationPolicy?.('accessory');

async function updateItself() {
  const [{ startDesktop }, { system, trustReleaseServer }, { createUpdate }] = await Promise.all([
    import('../../app.ts'),
    import('../stand-in.ts'),
    import('../../update.ts'),
  ]);
  await startDesktop(system);
  trustReleaseServer();
  const changed = (state: Update) => {
    process.stdout.write(`${JSON.stringify(state)}\n`);
    if (state.status === 'failed') app.quit();
  };
  const { check, download, install } = createUpdate(changed, { releases });
  if ((await check()).status === 'none') return app.quit();
  await download();
  await install();
}

if (isSquirrelEvent(process.argv[1])) app.exit(0);
else if (releases)
  updateItself().catch((e: Error) => {
    process.stderr.write(`${e.stack}\n`);
    app.exit(1);
  });
else {
  writeFileSync(join(process.resourcesPath, '..', '..', '..', 'started'), app.getVersion());
  app.exit(0);
}
