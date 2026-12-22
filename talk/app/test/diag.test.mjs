import { execFileSync, spawn } from 'node:child_process'; import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { chromeArgs, findChrome, launch } from '../../scripts/chrome.mjs';
for (const f of ['/proc/sys/kernel/core_pattern', '/proc/self/limits']) console.log('# DIAG', readFileSync(f, 'utf8').split('\n').filter((l) => !l.includes('Max') || l.includes('core')).join(' '));
console.log('# DIAG', execFileSync(findChrome(), ['--version'], { encoding: 'utf8' }));
const renderers = () => readdirSync('/proc').filter((x) => /^\d+$/.test(x)).flatMap((p) => { try { const c = readFileSync(`/proc/${p}/cmdline`, 'utf8'); const w = readFileSync(`/proc/${p}/wchan`, 'utf8'); const st = readFileSync(`/proc/${p}/stat`, 'utf8').split(') ')[1][0]; return /--type=renderer/.test(c) || st === 'Z' ? [`${p}${st}:${w}`] : []; } catch { return []; } });
for (const kind of ['Page.crash', 'chrome://crash', 'kill']) {
  const c = spawn(findChrome(), chromeArgs({ profile: mkdtempSync('/tmp/diag-'), sandbox: true }), { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });
  const t0 = Date.now(), log = (...a) => console.log(`# DIAG ${kind} ${((Date.now() - t0) / 1000).toFixed(2)}`, ...a);
  c.stderr.on('data', (d) => { const s = String(d); if (!/dbus|bus\.cc/.test(s)) log('stderr', s.slice(0, 200).replace(/\n/g, ' ')); });
  let buf = '', id = 0; const wait = new Map();
  c.stdio[4].setEncoding('utf8').on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\0')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); if (m.id) wait.get(m.id)?.(m); if (/rash|detach|destroy/i.test(m.method ?? '')) log('event', JSON.stringify(m).slice(0, 300)); } });
  const send = (method, params = {}, sessionId) => new Promise((done) => { wait.set(++id, done); c.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0'); });
  const { result: { targetId } } = await send('Target.createTarget', { url: 'about:blank' });
  const { result: { sessionId } } = await send('Target.attachToTarget', { targetId, flatten: true });
  await Promise.all([send('Page.enable', {}, sessionId), send('Runtime.enable', {}, sessionId)]);
  send('Runtime.evaluate', { expression: 'new Promise(() => {})', awaitPromise: true }, sessionId).then((m) => log('evaluate', JSON.stringify(m).slice(0, 200)));
  const info = await send('SystemInfo.getProcessInfo'); log('ready', JSON.stringify(info.result?.processInfo.map((p) => [p.type, p.id])), renderers().join(' '));
  if (kind === 'Page.crash') send('Page.crash', {}, sessionId).then((m) => log('answer', JSON.stringify(m)));
  if (kind === 'chrome://crash') send('Page.navigate', { url: kind }, sessionId).then((m) => log('answer', JSON.stringify(m)));
  if (kind === 'kill') for (const p of info.result.processInfo) if (p.type === 'renderer') { try { process.kill(p.id, 'SIGKILL'); log('killed', p.id); } catch (e) { log('kill', e.message); } }
  const poll = setInterval(() => log('alive', renderers().join(' ')), 5000);
  await new Promise((d) => setTimeout(d, 45000)); clearInterval(poll);
  send('Browser.close'); await new Promise((d) => c.once('exit', d)); log('closed');
}
{
  const t0 = Date.now(), log = (...a) => console.log(`# DIAG launch ${((Date.now() - t0) / 1000).toFixed(2)}`, ...a);
  const browser = await launch();
  const page = await browser.newPage();
  log('page');
  const end = (name) => [(v) => log(name, 'answered', String(v)), (e) => log(name, 'failed', e.message.slice(0, 160))];
  const all = [page.evaluate('new Promise(() => {})').then(...end('evaluate')), page.next('Page.loadEventFired').then(...end('next'))];
  page.send('Page.crash').then(...end('crash'));
  await Promise.race([Promise.all(all), new Promise((d) => setTimeout(d, 45000))]);
  log('calls over', renderers().join(' '));
  await page.screenshot().then(...end('screenshot'));
  await Promise.race([browser.newPage().then((p) => p.evaluate('1 + 1')).then(...end('other page')), new Promise((d) => setTimeout(d, 45000))]);
  await browser.close();
  log('closed');
}
