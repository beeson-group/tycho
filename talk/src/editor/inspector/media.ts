import type { App } from '../app.ts';
import { capacity } from '../../qr.ts';
import { QR_MAX, bytesOf, paneImageOf, paneVideoOf, qrOf } from '../commands/figure.ts';
import { posterTime, setPosterTime } from '../media/actions.ts';
import { media } from '../media/store.ts';
import { make, injectStyle } from '../ui/dom.ts';
import { icon } from '../ui/icons.ts';
import { checkbox, choice, kept, note, numberField, rows, section, shownWhen, textField, warning, type Control, type Run } from './controls.ts';
import { countPages, pageOfFigure, pagesOf } from '../media/pdf.ts';

const CSS = `
.beeson-edit-inspector .ed-frame { gap: 6px; }
.beeson-edit-inspector .ed-play { flex: none; display: grid; place-items: center; width: 28px; height: 28px; padding: 0; border: 0; border-radius: 8px; background: transparent; color: var(--ed-text); }
.beeson-edit-inspector .ed-play:not(:disabled):hover { background: var(--ed-hover); }
.beeson-edit-inspector :is(.ed-play:disabled, .ed-frame.off output) { color: var(--ed-faint); }
.beeson-edit-inspector .ed-frame input { appearance: none; -webkit-appearance: none; flex: 1; min-width: 0; height: 28px; margin: 0; background: transparent; }
.beeson-edit-inspector .ed-frame input::-webkit-slider-runnable-track { height: 2px; border-radius: 1px; background: var(--ed-edge); }
.beeson-edit-inspector .ed-frame input::-moz-range-track { height: 2px; border-radius: 1px; background: var(--ed-edge); }
.beeson-edit-inspector .ed-frame input::-webkit-slider-thumb { -webkit-appearance: none; width: 14px; height: 14px; margin-top: -6px; border: 0; border-radius: 50%; background: var(--ed-ink); }
.beeson-edit-inspector .ed-frame input::-moz-range-thumb { width: 14px; height: 14px; border: 0; border-radius: 50%; background: var(--ed-ink); }
.beeson-edit-inspector .ed-frame output { flex: none; min-width: 48px; text-align: right; font-variant-numeric: tabular-nums; }
.beeson-edit-inspector .ed-frame input:disabled { opacity: 0.45; }
@media (hover: none) { .beeson-edit-inspector .ed-play { width: 40px; height: 40px; } .beeson-edit-inspector .ed-frame input { height: 40px; } }
`;

const warningOf = (value: string | null): string => {
  const path = media.pathOf(value) ?? '';
  const file = media.get(path);
  if (!file || file.saved) return '';
  const at = path.lastIndexOf('/') + 1;
  return `${decodeURIComponent(path.slice(at).split(/[?#]/)[0])} is kept in this browser until a save writes it into ${path.slice(0, at)} next to the deck.`;
};

const shownIn = (app: App, el: Element | null): Control =>
  choice(app, 'Shown in', [['both', 'Both'], ['dark', 'Dark'], ['light', 'Light']].map(([mode, label]) => ({ command: `figure.mode.${mode}`, label })), { warning: () => warningOf(el?.getAttribute('src') ?? null) });

function pageRow(app: App, run: Run, img: HTMLImageElement): Control {
  let path = '';
  let counting = false;
  const field = numberField(app, { label: 'Page', unit: '', min: 1, step: 1, refuse: true, value: () => pageOfFigure(img), enabled: () => img.isConnected, commit: (page) => run('media.pdfPage', { el: img, page }) });
  const r = kept(field, () => (pagesOf(path) ?? (counting ? 1 : 2)) > 1);
  const count = async (of: string) => {
    await countPages(of).catch(() => {});
    if (of !== path) return;
    counting = false;
    r.sync();
  };
  const sync = () => {
    const now = img.getAttribute('data-pdf') ?? '';
    if (now !== path) {
      path = now;
      counting = true;
      void count(now);
    }
    r.sync();
  };
  sync();
  return { ...r, sync };
}

export function imagePane(app: App, run: Run): Control[] {
  const img = paneImageOf(app);
  if (!img) return [];
  const pdf = (c: Control) => shownWhen(c, () => img.hasAttribute('data-pdf'));
  return [
    rows([
      checkbox(app, run, 'figure.caption', 'Caption'),
      pdf(checkbox(app, run, 'media.matchMode', 'Dynamic Light/Dark Mode')),
      shownIn(app, img),
      kept(checkbox(app, run, 'figure.invert', 'Invert'), () => app.commands.applies('figure.invert')),
      pdf(pageRow(app, run, img)),
    ]),
  ];
}

export const clock = (s: number): string => {
  const t = Math.max(0, Math.round(s * 10) / 10);
  return `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;
};

let previewed: HTMLVideoElement | null = null;
const stopPreview = () => {
  previewed?.pause();
  previewed = null;
};
const stopping = new WeakSet<App>();
const LOADED = ['loadedmetadata', 'durationchange'] as const;

function frameSlider(app: App, run: Run, video: HTMLVideoElement | null): Control {
  const el = make('div', 'ed-line ed-frame');
  const input = make('input');
  input.type = 'range';
  input.min = '0';
  input.step = 'any';
  input.name = 'poster-frame';
  input.setAttribute('aria-label', 'Poster Frame');
  const time = make('output');
  const play = make('button', 'ed-play');
  play.type = 'button';
  const warn = warning(app, () => {
    const poster = video?.getAttribute('poster') ?? null;
    return poster ? warningOf(poster) : 'The video does not have a poster for the PDF.';
  });
  el.append(make('span', 'label', 'Frame'), warn.el, play, input, time);
  let was: boolean | null = null;
  const shown = () => {
    const on = !!video && previewed === video && !video.paused;
    if (on === was) return;
    was = on;
    play.replaceChildren(icon(on ? 'pause' : 'play', 14));
    play.setAttribute('aria-label', on ? 'Pause' : 'Play');
    play.title = on ? 'Pause the video' : 'Play the video from the frame of the slider';
  };
  if (!stopping.has(app)) {
    stopping.add(app);
    app.selection.listen(stopPreview);
    app.listen('slide', stopPreview);
  }
  play.addEventListener('click', () => {
    if (!video) return;
    if (previewed === video && !video.paused) return stopPreview();
    stopPreview();
    previewed = video;
    video.currentTime = Number(input.value);
    void video.play().catch(() => {});
  });
  const follow = () => {
    if (!input.isConnected) return void video?.removeEventListener('timeupdate', follow);
    if (video && previewed === video) {
      input.value = String(video.currentTime);
      setPosterTime(video, video.currentTime);
      time.textContent = clock(video.currentTime);
    }
    shown();
  };
  for (const type of ['timeupdate', 'play', 'pause'] as const) video?.addEventListener(type, follow);
  const length = () => (video && Number.isFinite(video.duration) ? video.duration : 0);
  const sync = () => {
    const d = length();
    const enabled = !!video?.isConnected && d > 0 && !!app.commands.get('media.poster') && app.commands.state('media.poster').enabled;
    input.disabled = !enabled;
    play.disabled = !enabled;
    el.classList.toggle('off', !enabled);
    warn.sync();
    shown();
    input.max = String(d || 1);
    if (document.activeElement !== input && video) input.value = String(Math.min(posterTime(video), d));
    time.textContent = clock(Number(input.value));
  };
  input.addEventListener('input', () => {
    if (!video) return;
    const t = Number(input.value);
    setPosterTime(video, t);
    video.pause();
    video.currentTime = t;
    time.textContent = clock(t);
  });
  input.addEventListener('change', () => {
    if (video) void run('media.poster', { el: video });
  });
  const loaded = () => {
    if (input.isConnected) return sync();
    for (const type of LOADED) video?.removeEventListener(type, loaded);
  };
  for (const type of LOADED) video?.addEventListener(type, loaded);
  sync();
  return { el, sync };
}

export function videoPane(app: App, run: Run): Control[] {
  injectStyle('inspector-media', CSS);
  const video = paneVideoOf(app);
  return [
    rows([
      frameSlider(app, run, video),
      checkbox(app, run, 'figure.autoplay', 'Autoplay'),
      checkbox(app, run, 'figure.startOnClick', 'Start on a click'),
      checkbox(app, run, 'figure.loop', 'Loop'),
      checkbox(app, run, 'figure.muted', 'Muted'),
      shownIn(app, video),
    ]),
  ];
}

export const viewerPane = (app: App, run: Run): Control[] => [rows([checkbox(app, run, 'figure.startOnClick', 'Start on a click')])];

const LOGO_MAX = capacity(40, 'H');

const withLogo = (qr: Element) => {
  const image = getComputedStyle(qr).getPropertyValue('--logo').trim();
  return image !== '' && image !== 'none';
};

export function qrPane(app: App, run: Run): Control[] {
  const qr = qrOf(app);
  return [
    section(null, [textField(app, {
      label: 'Text',
      name: 'qr',
      multiline: true,
      placeholder: 'https://example.com',
      value: () => qr?.getAttribute('data-qr') ?? '',
      enabled: () => !!qr?.isConnected,
      commit: (value) => run('figure.qr', { value, el: qr }),
      hint: (text) => {
        const n = bytesOf(text);
        const plain = n > LOGO_MAX && n <= QR_MAX && !!qr && withLogo(qr) ? ', displayed without the logo' : '';
        return { text: !text.trim() ? 'The text cannot be empty.' : `${n} of ${QR_MAX} bytes${plain}`, warn: !text.trim() || n > QR_MAX };
      },
    })]),
    section(null, [note(() => 'A shorter text is displayed with fewer and larger modules, which are read from farther back in the room.')]),
  ];
}
