import { app, screen } from 'electron';
import { execFile, execFileSync } from 'node:child_process';
import { cpSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { startDesktop, type Desktop } from '../../app.ts';
import { call, deckFrame, editorOf, inDeck, inFront, inPage, place, press, sleep, system, until, type Page } from '../stand-in.ts';

const REVEALS = 20;
const SETTLED_MS = 11_500;
const WINDOW_US = 400_000;
const TYPED_MS = 15_000;
const LETTER_MS = 100;
const WORD = 'letter ';
const WRITTEN_MS = 4000;
const LOGICAL_WRITES = 16 + 27 * 8;
type Event = { name: string; ph: string; ts: number; dur?: number; id?: unknown; id2?: unknown; args: Record<string, unknown> };

const median = (all: number[]) => [...all].sort((a, b) => a - b)[Math.floor(all.length / 2)] ?? NaN;
const spread = (all: number[]) => `${median(all).toFixed(1)} (${Math.min(...all).toFixed(1)} to ${Math.max(...all).toFixed(1)})`;
const footprint = (pid: number) => {
  const [, size, unit] =
    /Footprint:\s*([\d.]+)\s*(KB|MB|GB)/.exec(
      execFileSync('/usr/bin/footprint', ['-p', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }),
    ) ?? [];
  return Math.round(Number(size) * { KB: 1 / 1024, MB: 1, GB: 1024 }[unit as 'KB' | 'MB' | 'GB']);
};
const memory = ({ window, home }: Desktop) => ({
  talk: footprint(deckFrame(window)!.osProcessId),
  home: footprint(home.webContents.getOSProcessId()),
  others: Object.fromEntries(
    app
      .getAppMetrics()
      .filter((m) => m.type !== 'Tab')
      .map((m) => [m.name ?? m.type, footprint(m.pid)]),
  ),
});
const busy = async () => {
  const used = () => new Map(app.getAppMetrics().map((m) => [m.pid, { name: m.name ?? m.type, seconds: m.cpu.cumulativeCPUUsage ?? 0 }]));
  const before = used();
  await sleep(3000);
  return [...used()].map(([pid, { name, seconds }]) => `${name} ${(((seconds - (before.get(pid)?.seconds ?? 0)) / 3) * 100).toFixed(1)} %`).join(', ');
};

const FRAMES = `(() => { const at = []; let on = true; const next = (t) => { at.push(t); if (on) requestAnimationFrame(next); }; requestAnimationFrame(next); window.stopFrames = () => ((on = false), at); })()`;
async function frames(run: () => Promise<unknown>, on: (code: string) => Promise<unknown>, interval: number): Promise<string> {
  await on(FRAMES);
  await sleep(200);
  await run();
  await sleep(200);
  const at = (await on(`window.stopFrames()`)) as number[];
  const gaps = at.slice(1).map((t, i) => t - at[i]!);
  return `${gaps.filter((gap) => gap > 1.5 * interval).length} late of ${gaps.length}, longest ${Math.max(...gaps).toFixed(1)} ms`;
}

const slow = async (page: Page, rate: number) => {
  const { debugger: tools } = page.webContents;
  if (!tools.isAttached()) tools.attach('1.3');
  await tools.sendCommand('Emulation.setCPUThrottlingRate', { rate });
};
const center = (page: Page, selector: string) =>
  inPage<{ x: number; y: number }>(
    page,
    `(() => { const r = document.querySelector('${selector}').getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()`,
  );
const mouse = (page: Page, type: string, at: { x: number; y: number }) =>
  page.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {
    type,
    ...at,
    button: type === 'mouseMoved' ? 'none' : 'left',
    clickCount: type === 'mouseMoved' ? 0 : 1,
  });

async function reveals(desktop: Desktop): Promise<Event[]> {
  const { home, cached } = desktop;
  const at = await center(home, '.tile .thumb');
  const tools = home.webContents.debugger;
  await tools.sendCommand('Tracing.start', {
    transferMode: 'ReturnAsStream',
    traceConfig: { includedCategories: ['blink.user_timing', 'viz', 'gpu', 'graphics.pipeline', 'benchmark'] },
  });
  for (let n = 0; n < REVEALS; n++) {
    await mouse(home, 'mouseMoved', at);
    await sleep(60 + Math.random() * 20);
    await mouse(home, 'mousePressed', at);
    await sleep(80);
    await mouse(home, 'mouseReleased', at);
    await sleep(300);
    if (inFront(desktop) !== 'talk') throw new Error('the talk is not in front');
    cached.home();
    await sleep(300);
  }
  const ended = new Promise<string>((done) =>
    tools.on('message', (_event, method, { stream }: { stream: string }) => method === 'Tracing.tracingComplete' && done(stream)),
  );
  await tools.sendCommand('Tracing.end');
  const handle = await ended;
  let text = '';
  for (let end = false; !end;) {
    const { data, eof, base64Encoded } = (await tools.sendCommand('IO.read', { handle, size: 4 << 20 })) as {
      data: string;
      eof: boolean;
      base64Encoded?: boolean;
    };
    text += base64Encoded ? Buffer.from(data, 'base64').toString('utf8') : data;
    end = eof;
  }
  return (JSON.parse(text) as { traceEvents: Event[] }).traceEvents;
}

function shownAfterClicks(events: Event[]) {
  const all = events.filter((e) => e.ph !== 'M').sort((a, b) => a.ts - b.ts);
  const key = (e: Event) => JSON.stringify([e.id, e.id2]);
  const steps = all.filter((e) => e.name === 'Graphics.Pipeline.DrawAndSwap');
  const layers = all.filter((e) => e.name === 'DirectRenderer::DrawFrame ProcessForOverlays');
  const draws = all
    .filter((e) => e.name === 'Display::DrawAndSwap' && e.ph === 'X')
    .map((e) => {
      const end = e.ts + e.dur!;
      const begin = steps.find((s) => s.ph === 'b' && s.ts >= e.ts && s.ts <= end);
      const shown = begin && steps.find((s) => s.ph === 'e' && s.ts >= end && key(s) === key(begin));
      return { at: e.ts, shown: shown?.ts ?? NaN, layers: Number(layers.find((l) => l.ts >= e.ts && l.ts <= end)?.args['num candidates'] ?? 0) };
    });
  return all
    .filter((e) => e.name === 'talk-clicked')
    .map(({ ts }) => {
      const before = draws.filter((d) => d.at < ts).at(-1)?.layers;
      const after = draws.filter((d) => d.at >= ts && d.at < ts + WINDOW_US / 2);
      const whole = after.at(-1)?.layers;
      const first = after.find((d) => d.layers !== before);
      const full = after.find((d) => d.layers === whole && whole !== before);
      const earlier = after.find((d) => d.shown < (full?.shown ?? NaN) - 500);
      return {
        layers: [before, ...after.map((d) => d.layers)],
        ms: ((full?.shown ?? NaN) - ts) / 1000,
        whole: !!full && first === full,
        alone: !!full && !earlier,
      };
    });
}

const USAGE = `ObjC.bindFunction('proc_pid_rusage', ['int', ['int', 'int', 'void *']]);
function run([pid]) {
  const info = $.NSMutableData.dataWithLength(1024);
  if ($.proc_pid_rusage(Number(pid), 4, info.mutableBytes)) throw new Error('no usage of ' + pid);
  return ObjC.unwrap(info.base64EncodedStringWithOptions(0));
}`;
async function writtenBy(pid: number): Promise<number> {
  const { stdout } = await promisify(execFile)('/usr/bin/osascript', ['-l', 'JavaScript', '-e', USAGE, String(pid)]);
  return Number(Buffer.from(stdout, 'base64').readBigUInt64LE(LOGICAL_WRITES));
}

const journalSize = () => statSync(join(app.getPath('userData'), 'journal', 'journal.sqlite-wal'), { throwIfNoEntry: false })?.size ?? 0;

const CARET = `(async () => {
  const shown = () => new Promise((done) => setTimeout(done, 60));
  for (let n = 1; n < document.querySelectorAll('.reveal .slides > section').length; n++) {
    Reveal.slide(n);
    await shown();
    const p = [...Reveal.getCurrentSlide().querySelectorAll('p')].find((e) => e.isContentEditable && e.lastChild?.nodeType === 3 && e.getBoundingClientRect().height > 0);
    if (!p) continue;
    p.focus();
    getSelection().collapse(p.lastChild, p.lastChild.length);
    if (document.activeElement === p) return n + 1;
  }
  return 0;
})()`;

async function typing(desktop: Desktop, index: string, interval: number): Promise<void> {
  const { window } = desktop;
  const pid = desktop.server().pid!;
  let letters = 0;
  const letter = () => window.webContents.sendInputEvent({ type: 'char', keyCode: WORD[letters++ % WORD.length]! });
  const bytes = async (run: () => Promise<unknown>) => {
    let [ino, times] = [statSync(index).ino, 0];
    const look = setInterval(() => {
      const now = statSync(index, { throwIfNoEntry: false })?.ino ?? ino;
      if (now !== ino) [ino, times] = [now, times + 1];
    }, 20);
    const journal = journalSize();
    const before = await writtenBy(pid);
    await run();
    await sleep(WRITTEN_MS);
    clearInterval(look);
    const whole = (await writtenBy(pid)) - before;
    const deck = times * statSync(index).size;
    return `${(whole / 1e6).toFixed(3)} MB written by the server, index.html ${times} times (${(deck / 1e6).toFixed(3)} MB), the journal ${((journalSize() - journal) / 1e3).toFixed(1)} kB, the rest ${((whole - deck) / 1e3).toFixed(1)} kB`;
  };
  const slide = await inDeck<number>(window, CARET);
  if (!slide) throw new Error('no text can be typed in');
  await sleep(WRITTEN_MS);
  for (const times of [1, 4]) {
    await slow(window, times);
    await sleep(500);
    console.log(`typing on slide ${slide}, slowed ${times} times`);
    console.log(`  one letter: ${await bytes(async () => letter())}`);
    let late = '';
    const through = async () => {
      const began = performance.now();
      for (let n = 0; n * LETTER_MS < TYPED_MS; n++) {
        letter();
        await sleep(Math.max(0, began + (n + 1) * LETTER_MS - performance.now()));
      }
    };
    console.log(`  15 s: ${await bytes(async () => (late = await frames(through, (code) => inDeck(window, code), interval)))}`);
    console.log(`  15 s: ${late}`);
  }
  await slow(window, 1);
}

const parts = process.argv.filter((arg) => arg.startsWith('--only=')).map((arg) => arg.slice('--only='.length));
const measured = (part: string) => !parts.length || parts.includes(part);

startDesktop(system)
  .then(async (desktop) => {
    const { window, home, cached } = desktop;
    const display = screen.getAllDisplays().sort((a, b) => b.displayFrequency - a.displayFrequency)[0]!;
    window.setBounds({ x: display.bounds.x + 40, y: display.bounds.y + 40, width: 1440, height: 900 });
    const folder = join(place, 'talk');
    cpSync(process.env.TYCHO_DESKTOP_TEST_TALK!, folder, { recursive: true });
    const id = await call<string>(
      home,
      `function (folder) {
        return fetch('/api/device/open', { method: 'POST', headers: { 'content-type': 'application/json', 'x-slides-app': '1' }, body: JSON.stringify({ folder }) }).then((r) => r.json()).then((d) => d.id);
      }`,
      folder,
    );
    await home.webContents.loadURL(`${desktop.origin()}/`);
    await until(() => inPage(home, `!!document.querySelector('.tile .thumb img')`), 'the cover', 40_000).catch(() => console.log('no cover'));
    const asked = performance.now();
    cached.cache(id);
    await editorOf(window);
    console.log(`editor ready after ${(performance.now() - asked).toFixed(0)} ms`);
    console.log(`slides ${await inDeck(window, `document.querySelectorAll('.reveal .slides > section').length`)}`);
    await sleep(SETTLED_MS);
    const rate = async (page: Page) =>
      (
        await inPage<number[]>(
          page,
          `new Promise((done) => { const at = []; const next = (t) => (at.push(t), at.length > 120 ? done(at) : requestAnimationFrame(next)); requestAnimationFrame(next); })`,
        )
      ).reduce((sum, t, i, at) => sum + (i ? t - at[i - 1]! : 0), 0) / 120;
    const interval = await rate(home);
    console.log(
      `display ${display.displayFrequency} Hz, a frame of the home page every ${interval.toFixed(2)} ms, of the talk every ${(await rate(window)).toFixed(2)} ms`,
    );
    if (measured('typing')) {
      cached.open(id);
      await until(() => inFront(desktop) === 'talk', 'the talk in front');
      await typing(desktop, join(folder, 'index.html'), interval);
      await inDeck(window, `document.querySelector('.beeson-session-back').click()`);
      await sleep(400);
    }
    if (!measured('reveals')) return;
    console.log(`memory [MB] ${JSON.stringify(memory(desktop))}`);
    console.log(`busy with the home page in front: ${await busy()}`);
    await inPage(home, `document.addEventListener('mouseup', (e) => performance.mark('talk-clicked', { startTime: e.timeStamp }), true)`);
    for (const times of [1, 4]) {
      await slow(home, times);
      await slow(window, times);
      const got = shownAfterClicks(await reveals(desktop));
      const ok = got.filter((g) => Number.isFinite(g.ms));
      console.log(
        `slowed ${times} times: ${ok.length} of ${got.length} reveals, on the screen after ${spread(ok.map((g) => g.ms))} ms, whole in its first frame ${ok.filter((g) => g.whole).length}, no earlier refresh ${ok.filter((g) => g.alone).length}`,
      );
      if (ok.length < got.length) console.log(JSON.stringify(got.map((g) => g.layers).slice(0, 4)));
      const menu = async () => {
        for (let n = 0; n < 6; n++) {
          await press(home, '.tile .more');
          await sleep(120);
        }
      };
      console.log(`  home page, menu opened and closed: ${await frames(menu, (code) => inPage(home, code), interval)}`);
      cached.open(id);
      await sleep(400);
      const through = () =>
        inDeck(window, `(async () => { for (let n = 0; n < 20; n++) { Reveal.next(); await new Promise((done) => setTimeout(done, 100)); } })()`);
      console.log(`  editor, 20 slides or steps forward: ${await frames(through, (code) => inDeck(window, code), interval)}`);
      await inDeck(window, `document.querySelector('.beeson-session-back').click()`);
      await sleep(400);
    }
    await sleep(SETTLED_MS);
    console.log(`memory after the reveals [MB] ${JSON.stringify(memory(desktop))}`);
  })
  .catch((e: Error) => {
    console.log(e.stack);
    process.exitCode = 1;
  })
  .finally(() => app.quit());
