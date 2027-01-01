import { app, screen } from 'electron';
import { execFileSync } from 'node:child_process';
import { cpSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startDesktop, type Desktop } from '../../app.ts';
import { call, deckFrame, editorOf, inDeck, inFront, inPage, makeTalk, place, press, sleep, system, until, type Page } from '../stand-in.ts';

const REVEALS = 20;
const TALKS = 20;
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
type Code = (code: string) => Promise<unknown>;
async function frames(run: () => Promise<unknown>, on: Code[], interval: number): Promise<string> {
  for (const page of on) await page(FRAMES);
  await sleep(200);
  await run();
  await sleep(200);
  const all: string[] = [];
  for (const page of on) {
    const at = (await page(`window.stopFrames()`)) as number[];
    const gaps = at.slice(1).map((t, i) => t - at[i]!);
    all.push(`${gaps.filter((gap) => gap > 1.5 * interval).length} late of ${gaps.length}, longest ${Math.max(...gaps).toFixed(1)} ms`);
  }
  return all.join(' | ');
}

const PROFILE = ['devtools.timeline', 'v8.execute', 'blink.user_timing', 'disabled-by-default-devtools.timeline', 'disabled-by-default-v8.cpu_profiler'];
const TRACED = ['blink.user_timing', 'viz', 'gpu', 'graphics.pipeline', 'benchmark'];
async function traced(page: Page, includedCategories: string[], run: () => Promise<unknown>): Promise<string> {
  const tools = page.webContents.debugger;
  await tools.sendCommand('Tracing.start', { transferMode: 'ReturnAsStream', traceConfig: { includedCategories } });
  await run();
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
  return text;
}

const slow = async (page: Page, rate: number) => {
  const { debugger: tools } = page.webContents;
  if (!tools.isAttached()) tools.attach('1.3');
  await tools.sendCommand('Emulation.setCPUThrottlingRate', { rate });
};
type Point = { x: number; y: number };
type Box = Point & { width: number; height: number };
type Action = { name: string; on: Code[]; before?: () => Promise<unknown>; run: () => Promise<unknown>; after?: () => Promise<unknown> };
const middle = ({ x, y, width, height }: Box): Point => ({ x: x + width / 2, y: y + height / 2 });
const TEXT = '[contenteditable="true"]:is(p, li)';
const FIGURE = '.figure-box';
const given = (name: string) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const only = given('only')?.split(',');
const profiles = given('profiles');
const slowed = given('slowed')?.split(',').map(Number) ?? [1, 4];
const center = (page: Page, selector: string) =>
  inPage<{ x: number; y: number }>(
    page,
    `(() => { const r = document.querySelector('${selector}').getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()`,
  );
const mouse = (page: Page, type: string, at: { x: number; y: number }, more: Record<string, unknown> = {}) =>
  page.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {
    type,
    ...at,
    button: type === 'mouseMoved' || type === 'mouseWheel' ? 'none' : 'left',
    clickCount: type === 'mouseMoved' || type === 'mouseWheel' ? 0 : 1,
    ...more,
  });

async function reveals(desktop: Desktop): Promise<Event[]> {
  const { home, cached } = desktop;
  const at = await center(home, '.tile .thumb');
  const text = await traced(home, TRACED, async () => {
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
  });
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
    for (let n = 1; n <= TALKS; n++) await makeTalk(home, `Talk ${n}`);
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
    const slides = await inDeck<number>(window, `document.querySelectorAll('.reveal .slides > section').length`);
    console.log(`slides ${slides}`);
    if (slides < 25) throw new Error('a talk of 25 slides or more is needed');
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
    const onHome: Code = (code) => inPage(home, code);
    const onApp: Code = (code) => inPage(window, code);
    const onDeck: Code = (code) => inDeck(window, code);
    const command = (name: string) => onDeck(`BeesonEditor.exec('${name}'); true`);
    const boxOf = async (page: Code, element: string) =>
      (await page(`(() => { const r = (${element}).getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })()`)) as Box;
    const inWindow = async (element: string, part: (box: Box) => Point = middle) => {
      const [frame, box] = [await boxOf(onApp, `document.querySelector('iframe')`), await boxOf(onDeck, element)];
      const at = part(box);
      return { x: Math.round(frame.x + at.x), y: Math.round(frame.y + at.y) };
    };
    const wheel = async (page: Page, at: Point) => {
      for (const deltaY of [...Array<number>(30).fill(120), ...Array<number>(30).fill(-120)]) {
        await mouse(page, 'mouseWheel', at, { deltaX: 0, deltaY });
        await sleep(12);
      }
    };
    const grab = async (from: Point, moves = 40) => {
      await mouse(window, 'mouseMoved', from);
      await mouse(window, 'mousePressed', from);
      for (let n = 1; n <= moves; n++) {
        await mouse(window, 'mouseMoved', { x: from.x - 2 * n, y: from.y - n }, { button: 'left', buttons: 1 });
        await sleep(12);
      }
    };
    const drop = async (from: Point, moves = 40) => mouse(window, 'mouseReleased', { x: from.x - 2 * moves, y: from.y - moves });
    const pull = async (from: Point) => {
      await grab(from);
      await drop(from);
    };
    let held: Point = { x: 0, y: 0 };
    const slideWith = (selector: string) =>
      onDeck(`(() => {
        const slides = [...document.querySelectorAll('.reveal .slides > section')];
        Reveal.slide(slides.findIndex((s, i) => i > 0 && s.querySelector('${selector}')));
        window.measured = Reveal.getCurrentSlide().querySelector('${selector}');
        return true;
      })()`);
    const select = async () => {
      await sleep(400);
      const at = await inWindow('window.measured');
      await mouse(window, 'mousePressed', at);
      await mouse(window, 'mouseReleased', at);
      await sleep(400);
    };
    const twice = (name: string) => async () => {
      for (let n = 0; n < 6; n++) {
        await command(name);
        await sleep(250);
      }
    };
    const undo = () => onDeck(`document.activeElement?.blur(); BeesonEditor.undo(); true`);
    const steps = (move: 'next' | 'prev') => () =>
      onDeck(`(async () => { for (let n = 0; n < 20; n++) { Reveal.${move}(); await new Promise((done) => setTimeout(done, 100)); } })()`);
    const actions: Action[] = [
      {
        name: 'home page, menu',
        on: [onHome],
        run: async () => {
          for (let n = 0; n < 6; n++) {
            await press(home, '.tile .more');
            await sleep(120);
          }
        },
      },
      { name: 'home page, scroll', on: [onHome], run: async () => wheel(home, await center(home, '.content')) },
      { name: 'slides forward', on: [onDeck], before: () => onDeck(`Reveal.slide(0); true`), run: steps('next') },
      { name: 'slides back', on: [onDeck], before: () => onDeck(`Reveal.slide(20); true`), run: steps('prev') },
      {
        name: 'typing',
        on: [onDeck],
        before: async () => {
          await slideWith(TEXT);
          await sleep(300);
          await onDeck(`(() => { const el = window.measured; el.focus(); getSelection().selectAllChildren(el); getSelection().collapseToEnd(); return true; })()`);
        },
        run: async () => {
          for (const text of 'every letter is on time') {
            await window.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', text, key: text });
            await window.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', key: text });
            await sleep(60);
          }
          await sleep(1000);
        },
        after: async () => {
          if (!(await onDeck(`window.measured.textContent.includes('every letter is on time')`))) throw new Error('the letters are not in the text element');
          await undo();
        },
      },
      {
        name: 'drag of an element',
        on: [onDeck],
        before: async () => {
          await slideWith(FIGURE);
          await select();
        },
        run: async () => pull(await inWindow('window.measured')),
        after: undo,
      },
      {
        name: 'resize of an element',
        on: [onDeck],
        before: async () => {
          await slideWith(FIGURE);
          await select();
        },
        run: async () => pull(await inWindow(`document.querySelector('.beeson-grip[data-handle=se]')`)),
        after: undo,
      },
      {
        name: 'drag, start',
        on: [onDeck],
        before: async () => {
          await slideWith(FIGURE);
          await select();
          held = await inWindow('window.measured');
        },
        run: () => grab(held, 8),
        after: async () => {
          await drop(held, 8);
          await sleep(1500);
          await undo();
        },
      },
      {
        name: 'drag, end',
        on: [onDeck],
        before: async () => {
          await slideWith(FIGURE);
          await select();
          held = await inWindow('window.measured');
          await grab(held, 8);
        },
        run: () => drop(held, 8),
        after: async () => {
          await sleep(1500);
          await undo();
        },
      },
      {
        name: 'resize, start',
        on: [onDeck],
        before: async () => {
          await slideWith(FIGURE);
          await select();
          held = await inWindow(`document.querySelector('.beeson-grip[data-handle=se]')`);
        },
        run: () => grab(held, 8),
        after: async () => {
          await drop(held, 8);
          await sleep(1500);
          await undo();
        },
      },
      {
        name: 'resize, end',
        on: [onDeck],
        before: async () => {
          await slideWith(FIGURE);
          await select();
          held = await inWindow(`document.querySelector('.beeson-grip[data-handle=se]')`);
          await grab(held, 8);
        },
        run: () => drop(held, 8),
        after: async () => {
          await sleep(1500);
          await undo();
        },
      },
      { name: 'Format', on: [onDeck], run: twice('shell.format') },
      { name: 'Steps', on: [onDeck], run: twice('view.steps') },
      { name: 'History', on: [onDeck], run: twice('file.history') },
      { name: 'Comments', on: [onDeck], run: twice('view.comments') },
      { name: 'History, later', on: [onDeck], run: twice('file.history') },
      {
        name: 'menus',
        on: [onDeck],
        run: () =>
          onDeck(`(async () => {
            for (const title of document.querySelectorAll('.beeson-edit-menubar [role="menuitem"]')) {
              title.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
              await new Promise((done) => setTimeout(done, 120));
            }
            document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
          })()`),
      },
      { name: 'Navigator, scroll', on: [onDeck], run: async () => wheel(window, await inWindow(`document.querySelector('.beeson-edit-nav .rows')`)) },
      {
        name: 'Slide Sorter',
        on: [onDeck],
        run: async () => {
          await command('view.lightTable');
          await sleep(500);
          await wheel(window, await inWindow(`document.querySelector('.beeson-edit-sorter .groups')`));
          await command('view.lightTable');
          await sleep(300);
        },
      },
      {
        name: 'File Tree',
        on: [onDeck, onApp],
        run: async () => {
          await onDeck(`document.querySelectorAll('.beeson-session-switch button')[1].click(); true`);
          await sleep(500);
          await wheel(window, middle(await boxOf(onApp, `document.querySelector('.beeson-file-tree .rows')`)));
          await onDeck(`document.querySelectorAll('.beeson-session-switch button')[0].click(); true`);
          await sleep(300);
        },
      },
      {
        name: 'Present',
        on: [onDeck],
        before: () => onDeck(`Reveal.slide(1); Element.prototype.requestFullscreen = async () => {}; Object.defineProperty(Screen.prototype, 'isExtended', { get: () => false }); true`),
        run: async () => {
          await onDeck(`void BeesonEditor.exec('file.present'); true`);
          await until(() => onDeck(`!!document.querySelector('.beeson-edit-show iframe.finished')`), 'the show', 20_000);
          for (let n = 0; n < 5; n++) {
            await sleep(200);
            await onDeck(`document.querySelector('.beeson-edit-show iframe').contentWindow.Reveal.next(); true`);
          }
          await sleep(200);
        },
        after: async () => {
          await onDeck(`(() => {
            const show = document.querySelector('.beeson-edit-show iframe').contentWindow;
            show.document.body.dispatchEvent(new show.KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
            return true;
          })()`);
          await until(() => onDeck(`!document.querySelector('.beeson-edit-show')`), 'the end of the show');
        },
      },
      {
        name: 'Present, end',
        on: [onDeck],
        before: async () => {
          await onDeck(`Reveal.slide(1); Element.prototype.requestFullscreen = async () => {}; Object.defineProperty(Screen.prototype, 'isExtended', { get: () => false }); true`);
          await onDeck(`void BeesonEditor.exec('file.present'); true`);
          await until(() => onDeck(`!!document.querySelector('.beeson-edit-show iframe.finished')`), 'the show', 20_000);
          await sleep(1500);
        },
        run: async () => {
          await onDeck(`(() => {
            const show = document.querySelector('.beeson-edit-show iframe').contentWindow;
            show.document.body.dispatchEvent(new show.KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
            return true;
          })()`);
          await until(() => onDeck(`!document.querySelector('.beeson-edit-show')`), 'the end of the show');
          await sleep(1000);
        },
      },
    ];
    for (const times of slowed) {
      await slow(home, times);
      await slow(window, times);
      if (!only || only.includes('click')) {
        const got = shownAfterClicks(await reveals(desktop));
        const ok = got.filter((g) => Number.isFinite(g.ms));
        console.log(
          `slowed ${times} times: ${ok.length} of ${got.length} reveals, on the screen after ${spread(ok.map((g) => g.ms))} ms, whole in its first frame ${ok.filter((g) => g.whole).length}, no earlier refresh ${ok.filter((g) => g.alone).length}`,
        );
        if (ok.length < got.length) console.log(JSON.stringify(got.map((g) => g.layers).slice(0, 4)));
      }
      for (const { name, on, before, run, after } of actions) {
        if (only && !only.some((part) => name.toLowerCase().includes(part.toLowerCase()))) continue;
        const atHome = on[0] === onHome;
        if (!atHome && inFront(desktop) !== 'talk') {
          cached.open(id);
          await sleep(400);
        }
        await before?.();
        await sleep(600);
        const measure = () => frames(run, on, interval);
        if (profiles) {
          const text = await traced(atHome ? home : window, PROFILE, measure);
          writeFileSync(join(profiles, `${name.replaceAll(/\W+/g, '-')}-${times}.json`), text);
        } else console.log(`  slowed ${times} times, ${name}: ${await measure()}`);
        await after?.();
        await sleep(400);
      }
      cached.home();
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
