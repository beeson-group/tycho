import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { HOUSE } from '../../../../../web/src/runtime/house.ts';
import { GLYPHS } from '../../../../../web/src/runtime/icons.ts';

export const NOTE_MS = 4000;
const UNDO_MS = 8000;

export function useLatest<T>(value: T) {
  const ref = useRef(value);
  ref.current = value;
  return ref;
}

type DialogProps = {
  title: string;
  onClose: () => void;
  size?: string;
  onSubmit?: (e: FormEvent) => void;
  children: ReactNode;
};

export function Dialog({ title, onClose, size, onSubmit, children }: DialogProps) {
  const ref = useRef<HTMLDivElement & HTMLFormElement>(null);
  const close = useLatest(onClose);
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const box = ref.current;
    const first = box?.querySelector<HTMLElement>('input:not([type=hidden]):not([readonly]), textarea, select, button');
    (first ?? box)?.focus();
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return;
      ev.preventDefault();
      close.current();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      if (before?.isConnected) before.focus();
    };
  }, []);
  const Box = onSubmit ? 'form' : 'div';
  return (
    <div className="dialog-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <Box ref={ref} className={`dialog${size ? ` ${size}` : ''}`} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} onSubmit={onSubmit}>
        <h3>{title}</h3>
        {children}
      </Box>
    </div>
  );
}

export type MenuEntry = { label: string; onSelect: () => void; checked?: boolean; disabled?: boolean } | null;

type MenuProps = { anchor: HTMLElement; items: MenuEntry[]; onClose: () => void; label: string; head?: ReactNode; gap?: number };

export function Menu({ anchor, items, onClose, label, head, gap = 4 }: MenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useLatest(onClose);
  const [place, setPlace] = useState<{ top: number; left: number } | null>(null);
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    const a = anchor.getBoundingClientRect();
    const w = box.offsetWidth;
    const h = box.offsetHeight;
    const left = Math.max(8, Math.min(a.left, innerWidth - w - 8));
    const below = a.bottom + gap;
    const top = below + h > innerHeight - 8 && a.top - h - gap > 8 ? a.top - h - gap : below;
    setPlace({ top, left });
    const first = anchor.matches(':focus-visible') ? box.querySelector<HTMLElement>('[role^=menuitem]:not([aria-disabled=true])') : null;
    (first ?? box).focus();
  }, [anchor]);
  useEffect(() => {
    anchor.setAttribute('aria-expanded', 'true');
    const away = (ev: PointerEvent) => {
      if (ref.current?.contains(ev.target as Node) || anchor.contains(ev.target as Node)) return;
      close.current();
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape' && ev.key !== 'Tab') return;
      ev.preventDefault();
      ev.stopImmediatePropagation();
      close.current();
      anchor.focus();
    };
    const gone = () => close.current();
    window.addEventListener('pointerdown', away, true);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', gone);
    return () => {
      anchor.setAttribute('aria-expanded', 'false');
      window.removeEventListener('pointerdown', away, true);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', gone);
    };
  }, [anchor]);
  const move = (ev: ReactKeyboardEvent) => {
    if (ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp' && ev.key !== 'Home' && ev.key !== 'End') return;
    ev.preventDefault();
    const all = [...(ref.current?.querySelectorAll<HTMLElement>('[role^=menuitem]:not([aria-disabled=true])') ?? [])];
    const at = all.indexOf(document.activeElement as HTMLElement);
    const step = ev.key === 'ArrowDown' ? 1 : -1;
    const next = ev.key === 'Home' ? 0 : ev.key === 'End' ? all.length - 1 : at < 0 ? (step > 0 ? 0 : all.length - 1) : (at + step + all.length) % all.length;
    all[next]?.focus();
  };
  return (
    <div ref={ref} className="menu" role="menu" aria-label={label} tabIndex={-1} style={place ?? { top: -9999, left: -9999 }} onKeyDown={move} onPointerLeave={() => ref.current?.focus()}>
      {head}
      {items.map((item, i) =>
        item === null ? (
          <div key={i} role="separator" />
        ) : (
          <button
            key={i}
            type="button"
            role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
            aria-checked={item.checked}
            aria-disabled={item.disabled || undefined}
            tabIndex={-1}
            onPointerMove={(ev) => {
              const to = item.disabled ? ref.current : ev.currentTarget;
              if (to && to !== document.activeElement) to.focus();
            }}
            onClick={() => {
              if (item.disabled) return;
              close.current();
              item.onSelect();
            }}
          >
            {item.label}
          </button>
        ),
      )}
    </div>
  );
}

export function useMenu() {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const toggle = (el: HTMLElement) => setAnchor((open) => (open === el ? null : el));
  return { anchor, toggle, close: () => setAnchor(null) };
}

type SegmentedProps<T extends string> = { label: string; value: T; options: [T, ReactNode][]; onChange: (value: T) => void; className?: string };

export function Segmented<T extends string>({ label, value, options, onChange, className = 'segmented' }: SegmentedProps<T>) {
  const key = (ev: ReactKeyboardEvent) => {
    const step = ev.key === 'ArrowRight' || ev.key === 'ArrowDown' ? 1 : ev.key === 'ArrowLeft' || ev.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    ev.preventDefault();
    const at = options.findIndex(([v]) => v === value);
    const next = options[(at + step + options.length) % options.length][0];
    onChange(next);
    const group = ev.currentTarget as HTMLElement;
    requestAnimationFrame(() => group.querySelector<HTMLElement>('[aria-checked=true]')?.focus());
  };
  return (
    <div className={className} role="radiogroup" aria-label={label} onKeyDown={key}>
      {options.map(([v, text]) => (
        <button key={v} type="button" role="radio" aria-checked={v === value} tabIndex={v === value ? 0 : -1} onClick={() => onChange(v)}>
          {text}
        </button>
      ))}
    </div>
  );
}

export type Outcome = string | null | void;

export const failure = (err: unknown, fallback: string): string => (err instanceof Error && err.message ? err.message : fallback);

type ActionProps = {
  run: () => Promise<Outcome> | Outcome;
  children: ReactNode;
  className?: string;
  type?: 'button' | 'submit';
  disabled?: boolean;
  title?: string;
  label?: string;
  done?: string;
  failed?: string;
};

export function Action({ run, children, className = 'btn', type = 'button', disabled, title, label, done = 'Done', failed = 'That did not work' }: ActionProps) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ text: string; error: boolean } | null>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  useEffect(() => {
    if (!result || result.error) return;
    const timer = window.setTimeout(() => setResult(null), NOTE_MS);
    return () => window.clearTimeout(timer);
  }, [result]);
  const click = async (ev: MouseEvent<HTMLButtonElement>) => {
    ev.preventDefault();
    if (busy || disabled) return;
    setBusy(true);
    setResult(null);
    try {
      const out = await run();
      if (live.current && out !== null) setResult({ text: out || done, error: false });
    } catch (err) {
      if (live.current) setResult({ text: failure(err, failed), error: true });
    } finally {
      if (live.current) setBusy(false);
    }
  };
  return (
    <>
      <button type={type} className={className} disabled={disabled} aria-busy={busy || undefined} aria-label={label} title={title} onClick={(ev) => void click(ev)}>
        {children}
      </button>
      {result && (
        <span className={`result${result.error ? ' error' : ''}`} role={result.error ? 'alert' : 'status'}>
          {result.text}
        </span>
      )}
    </>
  );
}

type ToastProps = { text: string; error?: boolean; undo?: () => void; onDone: () => void };

export function Toast({ text, error, undo, onDone }: ToastProps) {
  const done = useLatest(onDone);
  useEffect(() => {
    if (error) return;
    const timer = window.setTimeout(() => done.current(), undo ? UNDO_MS : NOTE_MS);
    return () => window.clearTimeout(timer);
  }, [text, error, !undo]);
  return (
    <div className={`toast${error ? ' error' : ''}`} role={error ? 'alert' : 'status'}>
      <span>{text}</span>
      {undo && (
        <button type="button" className="btn undo" onClick={undo}>
          Undo
        </button>
      )}
      {error && (
        <button type="button" className="btn plain" onClick={onDone}>
          Dismiss
        </button>
      )}
    </div>
  );
}

const ICONS = {
  people: ['M8 9.25a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', 'M2.5 16.5v-1a3.75 3.75 0 0 1 3.75-3.75h3.5a3.75 3.75 0 0 1 3.75 3.75v1', 'M13 3.4a3 3 0 0 1 0 5.7', 'M15 12a3.75 3.75 0 0 1 2.5 3.5v1'],
  eye: ['M2 10s2.75-5.25 8-5.25S18 10 18 10s-2.75 5.25-8 5.25S2 10 2 10z', 'M10 12.25a2.25 2.25 0 1 0 0-4.5 2.25 2.25 0 0 0 0 4.5z'],
  update: ['M10 17.25a7.25 7.25 0 1 0 0-14.5 7.25 7.25 0 0 0 0 14.5z', 'M10 13.25v-6.5', 'M7.25 9.25 10 6.5l2.75 2.75'],
};

export function Icon({ name, label }: { name: keyof typeof ICONS; label?: string }) {
  return (
    <svg className="icon" viewBox="0 0 20 20" role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d={ICONS[name].join('')} />
    </svg>
  );
}

type AvatarProps = { name: string; url?: string; tone?: string; ink?: string };

export function Avatar({ name, url, tone, ink }: AvatarProps) {
  return (
    <span className="avatar" role="img" aria-label={name} style={tone ? ({ '--tone': tone, '--tone-ink': ink } as CSSProperties) : undefined}>
      {url ? <img src={url} alt="" /> : initials(name)}
    </span>
  );
}

const LIGHT = matchMedia('(prefers-color-scheme: light)');
const onScheme = (changed: () => void) => {
  LIGHT.addEventListener('change', changed);
  return () => LIGHT.removeEventListener('change', changed);
};

export function Picture({ src, at }: { src: string; at: string }) {
  const mode = useSyncExternalStore(onScheme, () => LIGHT.matches) ? 'light' : 'dark';
  const base = `${src}${src.includes('?') ? '&' : '?'}mode=${mode}&at=${encodeURIComponent(at)}`;
  const [shown, setShown] = useState('');
  useEffect(() => {
    let attempt = 0;
    let timer: number | undefined;
    let image: HTMLImageElement | null = null;
    const ask = () => {
      const url = attempt ? `${base}.${attempt}` : base;
      image = new Image();
      image.onload = () => setShown(url);
      image.onerror = () => {
        timer = window.setTimeout(ask, attempt < 20 ? Math.min(3000, 250 * 2 ** attempt) : 30_000);
        attempt++;
      };
      image.src = url;
    };
    ask();
    return () => {
      window.clearTimeout(timer);
      if (image) image.onload = image.onerror = null;
    };
  }, [base]);
  return shown ? <img src={shown} alt="" /> : null;
}

export function Cog() {
  const { grid, d } = GLYPHS.settings;
  return (
    <span className="avatar cog">
      <svg className="icon" viewBox={`0 0 ${grid} ${grid}`} aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d={d.join(' ')} />
      </svg>
    </span>
  );
}

export function Home() {
  return (
    <>
      <span className="home-logo">
        <img src="/brand/favicon-192x192.png" alt="" />
        <svg className="home" viewBox={`0 0 ${HOUSE.grid} ${HOUSE.grid}`} aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d={HOUSE.d.join(' ')} />
        </svg>
      </span>
      <span className="home-name">tycho.talk</span>
    </>
  );
}

export function initials(name: string): string {
  const words = name.split(/[\s._-]+/).filter(Boolean);
  if (words.length === 1) return Array.from(words[0]!).slice(0, 2).join('').toUpperCase();
  return words
    .filter((_, i) => i === 0 || i === words.length - 1)
    .map((w) => Array.from(w)[0]!.toUpperCase())
    .join('');
}

export function ago(time: number, now = Date.now()): string {
  const s = Math.max(0, (now - time) / 1000);
  if (s < 60) return 'just now';
  if (s >= 86400 && s < 2 * 86400) return 'yesterday';
  const units: [number, string][] = [
    [60, 'minute'],
    [3600, 'hour'],
    [86400, 'day'],
    [604800, 'week'],
  ];
  if (s >= 30 * 86400) return new Date(time).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: new Date(time).getFullYear() === new Date(now).getFullYear() ? undefined : 'numeric' });
  let [size, name] = units[0]!;
  for (const u of units) if (s >= u[0]) [size, name] = u;
  const n = Math.floor(s / size);
  return `${n} ${name}${n === 1 ? '' : 's'} ago`;
}
