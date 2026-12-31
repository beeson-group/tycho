import { app, screen } from 'electron';
import { execFileSync } from 'node:child_process';
import { cpSync } from 'node:fs';
import { join } from 'node:path';
import { startDesktop, type Desktop } from '../../app.ts';
import { call, deckFrame, editorOf, inDeck, inFront, inPage, place, press, sleep, system, until, type Page } from '../stand-in.ts';

const REVEALS = 20;
const SETTLED_MS = 11_500;
const WINDOW_US = 400_000;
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
    cached.cache(id);
    await editorOf(window);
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
