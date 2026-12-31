import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { HOUSE } from '../../../../../web/src/runtime/house.ts';

export const NOTE_MS = 4000;

export function useLatest<T>(value: T) {
  const ref = useRef(value);
  ref.current = value;
  return ref;
}

type DialogProps = {
  title: string;
  onClose: () => void;
  wide?: boolean;
  onSubmit?: (e: FormEvent) => void;
  children: ReactNode;
};

export function Dialog({ title, onClose, wide, onSubmit, children }: DialogProps) {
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
      <Box ref={ref} className={`dialog${wide ? ' wide' : ''}`} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} onSubmit={onSubmit}>
        <h3>{title}</h3>
        {children}
      </Box>
    </div>
  );
}

export type MenuEntry = { label: string; onSelect: () => void; checked?: boolean; disabled?: boolean } | null;

type MenuProps = { anchor: HTMLElement; items: MenuEntry[]; onClose: () => void; label: string };

export function Menu({ anchor, items, onClose, label }: MenuProps) {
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
    const below = a.bottom + 4;
    const top = below + h > innerHeight - 8 && a.top - h - 4 > 8 ? a.top - h - 4 : below;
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

type SegmentedProps<T extends string> = { label: string; value: T; options: [T, string][]; onChange: (value: T) => void };

export function Segmented<T extends string>({ label, value, options, onChange }: SegmentedProps<T>) {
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
    <div className="segmented" role="radiogroup" aria-label={label} onKeyDown={key}>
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

type ToastProps ={ text: string; error?: boolean; onDone: () => void };

export function Toast({ text, error, onDone }: ToastProps) {
  const done = useLatest(onDone);
  useEffect(() => {
    if (error) return;
    const timer = window.setTimeout(() => done.current(), NOTE_MS);
    return () => window.clearTimeout(timer);
  }, [text, error]);
  return (
    <div className={`toast${error ? ' error' : ''}`} role={error ? 'alert' : 'status'}>
      <span>{text}</span>
      {error && (
        <button type="button" className="btn plain" onClick={onDone}>
          Dismiss
        </button>
      )}
    </div>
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
