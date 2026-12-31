import { app } from 'electron';
import { downloadUpdate } from '../../update.ts';

app.dock?.hide();
app
  .whenReady()
  .then(() => downloadUpdate(process.env.TYCHO_DESKTOP_TEST_ADDRESS))
  .then(
    (version) => ({ version }),
    (e: Error) => ({ error: e.message }),
  )
  .then((answer) => process.stdout.write(`${JSON.stringify(answer)}\n`, () => app.exit(0)));
