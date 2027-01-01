import { existsSync } from 'node:fs';

const CANDIDATES = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
];

export function findChrome() {
  return CANDIDATES.find((p) => p !== undefined && p !== '' && existsSync(p)) ?? null;
}

export function chromeArgs(profile, port, platform = process.platform) {
  return [
    '--headless=new',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    ...(platform === 'darwin' ? ['--disable-features=MacAppCodeSignClone', '--use-mock-keychain'] : []),
  ];
}

export async function closeChrome(child, port) {
  const wait = 5000;
  const running = () => child.exitCode === null && child.signalCode === null;
  const exited = new Promise((done) => (running() ? child.once('exit', done) : done(null)));
  void exited.then(() => child.stderr?.destroy());
  const exitedWithin = async (ms) => {
    let timer;
    await Promise.race([exited, new Promise((done) => (timer = setTimeout(done, ms)))]);
    clearTimeout(timer);
  };
  const start = performance.now();
  let ws;
  try {
    const version = await (await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(wait) })).json();
    ws = new WebSocket(version.webSocketDebuggerUrl);
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Browser.close' }));
    await exitedWithin(wait - (performance.now() - start));
  } catch {}
  ws?.close();
  if (!running()) return;
  child.kill('SIGTERM');
  await exitedWithin(wait);
  if (running()) child.kill('SIGKILL');
  await exitedWithin(wait);
}
