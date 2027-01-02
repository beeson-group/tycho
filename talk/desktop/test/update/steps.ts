import { app } from 'electron';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';

const log = join(process.resourcesPath, '..', '..', 'start.log');
const note = (...step: unknown[]) => {
  const text = step.map((part) => (typeof part === 'string' ? part : JSON.stringify(part))).join(' ');
  appendFileSync(log, `${new Date().toISOString()} ${process.pid} ${text.trim()}\n`);
};

note('started', process.argv.slice(1));
for (const stream of [process.stdout, process.stderr]) {
  const write = stream.write.bind(stream) as (...given: unknown[]) => boolean;
  stream.write = (...given: unknown[]) => {
    note('output', String(given[0]));
    return write(...given);
  };
}
process.on('uncaughtExceptionMonitor', (e) => note('error', e.stack ?? e.message));
process.on('exit', (code) => note('ended', code));
app.on('ready', () => note('ready'));
app.on('before-quit', () => note('before-quit'));
app.on('child-process-gone', (_event, details) => note('child-process-gone', details));
app.on('browser-window-created', (_event, window) => {
  note('window created');
  window.on('show', () => note('window shown', window.getTitle()));
  window.on('closed', () => note('window closed'));
});
app.on('web-contents-created', (_event, contents) => {
  contents.on('did-finish-load', () => note('loaded', contents.getURL()));
  contents.on('did-fail-load', (_failed, code, text, url) => note('not loaded', code, text, url));
  contents.on('render-process-gone', (_gone, details) => note('render-process-gone', details));
});

await import('../../main.ts');
note('main.ts has run');
