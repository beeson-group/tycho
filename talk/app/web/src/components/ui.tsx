import { Fragment, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { BAN, CHECK, CIRCLE_ARROW_UP, CLOUD_ALERT, DATABASE, EYE, GLOBE, type Glyph, GLYPHS, HOUSE, ICON_GRID, ICON_LINE_WIDTH, OCTICONS, PEOPLE } from '../../../../../web/src/runtime/icons.ts';

export const NOTE_MS = 4000;
const UNDO_MS = 8000;
const DOUBLE_CLICK_MS = 500;

export function useLatest<T>(value: T) {
  const ref = useRef(value);
  ref.current = value;
  return ref;
}

type DialogProps = {
  title: string;
  icon?: IconName;
  onClose: () => void;
  size?: string;
  onSubmit?: (e: FormEvent) => void;
  children: ReactNode;
};

const keepFramesBehind = () => document.querySelectorAll('iframe').forEach((frame) => (frame.inert = !!document.querySelector('.dialog')));

export function Dialog({ title, icon, onClose, size, onSubmit, children }: DialogProps) {
  const ref = useRef<HTMLDivElement & HTMLFormElement>(null);
  const close = useLatest(onClose);
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const box = ref.current;
    const first = box?.querySelector<HTMLElement>(':is(input:not([type=hidden], [readonly]), textarea, select, button:not([aria-pressed])):enabled');
    let focused: HTMLElement | null = first ?? box;
    const onFocus = (ev: FocusEvent) => (focused = ev.target as HTMLElement);
    const onBlur = () =>
      setTimeout(() => {
        if (!box?.isConnected || !(document.activeElement instanceof HTMLIFrameElement)) return;
        const control = focused;
        box.focus();
        control?.focus();
      });
    keepFramesBehind();
    focused?.focus();
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return;
      ev.preventDefault();
      close.current();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('blur', onBlur);
    box?.addEventListener('focusin', onFocus);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('blur', onBlur);
      keepFramesBehind();
      if (before?.isConnected) before.focus();
    };
  }, []);
  const Box = onSubmit ? 'form' : 'div';
  return (
    <div className="dialog-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <Box ref={ref} className={`dialog${size ? ` ${size}` : ''}`} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} onSubmit={onSubmit}>
        <h3>
          {icon && <Icon name={icon} />}
          {title}
        </h3>
        {children}
      </Box>
    </div>
  );
}

export type MenuEntry = { label: string; onSelect: () => void; checked?: boolean; disabled?: boolean; icon?: IconName; danger?: boolean } | null;

type MenuProps = { anchor: HTMLElement; items: MenuEntry[]; onClose: () => void; label: string; head?: ReactNode; gap?: number; end?: boolean; byKey?: boolean };

export function Menu({ anchor, items, onClose, label, head, gap = 4, end, byKey }: MenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const back = useRef(byKey ? (document.activeElement as HTMLElement) : anchor);
  const close = useLatest(onClose);
  const [place, setPlace] = useState<{ top: number; left: number; width: number } | null>(null);
  const [asked, setAsked] = useState(0);
  const asking = useLatest(asked);
  const ask = (time: number) => {
    flushSync(() => setAsked(time));
    ref.current?.querySelector<HTMLElement>('.cancel, .danger')?.focus();
  };
  const rest = () => (ref.current?.querySelector<HTMLElement>('.cancel') ?? ref.current)?.focus();
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    const a = anchor.getBoundingClientRect();
    const { width: w, height: h } = box.getBoundingClientRect();
    const left = Math.max(8, Math.min(end ? a.right - w : a.left, innerWidth - w - 8));
    const below = a.bottom + gap;
    const top = below + h <= innerHeight - 8 ? below : a.top - h - gap > 8 ? a.top - h - gap : innerHeight - h - 8;
    setPlace({ top, left, width: w });
    const first = anchor.matches(':focus-visible') ? box.querySelector<HTMLElement>('[role^=menuitem]:not([aria-disabled=true])') : null;
    (first ?? box).focus();
    if (byKey) setAsked(performance.now());
  }, [anchor]);
  useLayoutEffect(() => {
    if (asked) rest();
  }, [asked]);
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
      if (ev.key === 'Escape' && asking.current) return ask(0);
      close.current();
      back.current.focus();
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
    const step = ev.key === 'ArrowDown' || (asked && ev.key === 'ArrowRight') ? 1 : ev.key === 'ArrowUp' || (asked && ev.key === 'ArrowLeft') ? -1 : 0;
    if (!step && ev.key !== 'Home' && ev.key !== 'End') return;
    ev.preventDefault();
    const all = [...(ref.current?.querySelectorAll<HTMLElement>('[role^=menuitem]:not([aria-disabled=true])') ?? [])];
    const at = all.indexOf(document.activeElement as HTMLElement);
    const next = ev.key === 'Home' ? 0 : ev.key === 'End' ? all.length - 1 : at < 0 ? (step > 0 ? 0 : all.length - 1) : (at + step + all.length) % all.length;
    all[next]?.focus();
  };
  return (
    <div ref={ref} className="menu" role="menu" aria-label={label} tabIndex={-1} style={place ?? { top: -9999, left: -9999 }} onKeyDown={move} onPointerLeave={rest}>
      {head}
      {items.map((item, i) => {
        if (item === null) return <div key={i} role="separator" />;
        const run = () => {
          close.current();
          item.onSelect();
        };
        const row = (
          <button
            key={i}
            type="button"
            className={[item.icon && 'choice', item.danger && 'danger'].filter(Boolean).join(' ')}
            role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
            aria-checked={item.checked}
            aria-disabled={item.disabled || undefined}
            tabIndex={-1}
            onPointerMove={(ev) => {
              const to = item.disabled ? ref.current : ev.currentTarget;
              if (to && to !== document.activeElement) to.focus();
            }}
            onClick={(ev) => {
              if (item.disabled) return;
              if (item.danger) ask(ev.timeStamp);
              else run();
            }}
          >
            {item.icon && <Icon name={item.icon} />}
            {item.label}
            {item.icon && item.checked && <Icon name="check" />}
          </button>
        );
        if (!item.danger) return row;
        return (
          <Fragment key={i}>
            {i > 0 && <div role="separator" />}
            {asked ? (
              <div className="twice" role="group" onPointerMove={(ev) => !ev.currentTarget.contains(document.activeElement) && rest()}>
                <button type="button" className="cancel" role="menuitem" tabIndex={-1} onClick={() => ask(0)}>
                  Cancel
                </button>
                <button type="button" className="danger" role="menuitem" tabIndex={-1} onClick={(ev) => (ev.detail && ev.timeStamp - asked < DOUBLE_CLICK_MS ? ask(0) : run())}>
                  {item.label.split(' ')[0]}
                </button>
              </div>
            ) : (
              row
            )}
          </Fragment>
        );
      })}
    </div>
  );
}

export function useMenu() {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const toggle = (el: HTMLElement) => setAnchor((open) => (open === el ? null : el));
  return { anchor, toggle, close: () => setAnchor(null) };
}

type DropdownProps = { label: string; items: MenuEntry[]; className?: string; children?: ReactNode; end?: boolean; onOpen?: (open: boolean) => void };

export function Dropdown({ label, items, className = 'more', children, end, onOpen }: DropdownProps) {
  const { anchor, toggle, close } = useMenu();
  const opened = useLatest(onOpen);
  useEffect(() => {
    opened.current?.(!!anchor);
  }, [!!anchor]);
  const [busy, setBusy] = useState(false);
  const select = async (run: () => unknown) => {
    anchor?.focus();
    setBusy(true);
    try {
      await run();
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button
        type="button"
        className={`pick ${className}`}
        aria-label={children ? undefined : label}
        aria-haspopup="menu"
        aria-expanded={!!anchor}
        aria-busy={busy || undefined}
        onClick={(e) => !busy && toggle(e.currentTarget)}
      >
        {children ?? '⋯'}
        {children && <Icon name="chevron" />}
      </button>
      {anchor && <Menu anchor={anchor} items={items.map((item) => item && { ...item, onSelect: () => void select(item.onSelect) })} onClose={close} label={label} end={end} />}
    </>
  );
}

type SegmentedProps<T extends string> = { label: string; value: T; options: [T, ReactNode][]; onChange: (value: T) => void; className?: string };

export function Segmented<T extends string>({ label, value, options, onChange, className = 'segmented' }: SegmentedProps<T>) {
  const key = (ev: ReactKeyboardEvent) => {
    const submit = ev.key === 'Enter' && ev.currentTarget.closest('form')?.querySelector<HTMLElement>('[type=submit]');
    if (submit) {
      ev.preventDefault();
      submit.click();
    }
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
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={v === value}
          tabIndex={v === value ? 0 : -1}
          onClick={(ev) => {
            ev.currentTarget.focus();
            onChange(v);
          }}
        >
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

const RESTART = { d: ['M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8', 'M21 3v5h-5'] };
const ICONS = {
  people: PEOPLE,
  eye: EYE,
  update: CIRCLE_ARROW_UP,
  pencil: GLYPHS.pencil,
  ban: BAN,
  lock: GLYPHS.lock,
  globe: GLOBE,
  copy: GLYPHS.copy,
  check: CHECK,
  cross: GLYPHS.x,
  chevron: GLYPHS.chevronDown,
  database: DATABASE,
  settings: GLYPHS.settings,
  download: GLYPHS.download,
  external: GLYPHS.externalLink,
  restart: RESTART,
  'cloud-alert': CLOUD_ALERT,
  ...OCTICONS,
};

export type IconName = keyof typeof ICONS;

export function Icon({ name, label }: { name: IconName; label?: string }) {
  const { d, filled = [], grid = ICON_GRID }: Glyph = ICONS[name];
  return (
    <svg className="icon" viewBox={`0 0 ${grid} ${grid}`} role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true} fill="none" stroke="currentColor" strokeWidth={ICON_LINE_WIDTH} strokeLinecap="round" strokeLinejoin="round">
      {d.map((path) => (
        <path key={path} d={path} />
      ))}
      {filled.map((path) => (
        <path key={path} d={path} fill="currentColor" stroke="none" />
      ))}
    </svg>
  );
}

type AvatarProps = { name: string; url?: string; tone?: string; ink?: string };

export function Avatar({ name, url, tone, ink }: AvatarProps) {
  const [missing, setMissing] = useState('');
  return (
    <span className="avatar" role="img" aria-label={name} style={tone ? ({ '--tone': tone, '--tone-ink': ink } as CSSProperties) : undefined}>
      {url && url !== missing ? <img src={url} alt="" onError={() => setMissing(url)} /> : initials(name)}
    </span>
  );
}

const LIGHT = matchMedia('(prefers-color-scheme: light)');
const onScheme = (changed: () => void) => {
  LIGHT.addEventListener('change', changed);
  return () => LIGHT.removeEventListener('change', changed);
};

export const useMode = () => (useSyncExternalStore(onScheme, () => LIGHT.matches) ? 'light' : 'dark');

export function Picture({ src, at, old }: { src: string; at: string; old?: string | null }) {
  const mode = useMode();
  const urlOf = (key: string) => `${src}?mode=${mode}&at=${encodeURIComponent(key)}`;
  const url = urlOf(at);
  const [shown, setShown] = useState(() => (old ? urlOf(old) : ''));
  useEffect(() => {
    let attempt = 0;
    let timer: number | undefined;
    let image: HTMLImageElement | null = null;
    const ask = () => {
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
  }, [url]);
  return shown ? <img src={shown} alt="" /> : null;
}

export function Cog() {
  return (
    <span className="avatar cog">
      <Icon name="settings" />
    </span>
  );
}

export function HomeLogo() {
  return (
    <span className="home-logo">
      <img src="/brand/favicon-192x192.png" alt="" />
      <svg className="home" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={ICON_LINE_WIDTH} strokeLinecap="round" strokeLinejoin="round">
        <path d={HOUSE.d.join(' ')} />
      </svg>
    </span>
  );
}

export function Home() {
  return (
    <>
      <HomeLogo />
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
