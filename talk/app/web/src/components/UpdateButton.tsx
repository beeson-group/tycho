import { useEffect, useState } from 'react';
import { ICON_LINE_WIDTH } from '../../../../../web/src/runtime/icons.ts';
import type { Desktop, Offer, Update } from '../desktop.ts';
import { UPDATE_LABELS } from '../desktop-labels.ts';
import { Dialog, Icon } from './ui.tsx';

const RELEASE = 'https://github.com/beeson-group/tycho/releases/tag/talk-v';
const TITLES = 8;
const KIND = /^\w+(\([^)]*\))?!?: /;
const RING = 14.5;
const LENGTH = 2 * Math.PI * RING;
const AGES: [number, string][] = [
  [86_400_000, 'd'],
  [3_600_000, 'h'],
  [60_000, 'm'],
];

const canInstall = ({ status }: Update) => status === 'ready' || status === 'installFailed';

export function updateText(update: Update | null): string {
  if (!update) return UPDATE_LABELS.offline;
  if (update.status === 'downloading') return UPDATE_LABELS.downloading(Math.floor(100 * update.fraction));
  if (update.status === 'failed' || update.status === 'installFailed') return UPDATE_LABELS[update.status](update.version);
  return UPDATE_LABELS[update.status];
}

function age(date: string): string {
  const ms = Math.max(0, Date.now() - Date.parse(date));
  const [unit, letter] = AGES.find(([size]) => ms >= size) ?? AGES.at(-1)!;
  return `${Math.floor(ms / unit)}${letter} ago`;
}

function plain(title: string): string {
  const text = title.replace(KIND, '');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function Changes({ version, titles }: Offer) {
  const shown = titles.slice(-TITLES).reverse();
  return (
    <div className="changes">
      {shown.length > 0 && (
        <>
          <h4>{UPDATE_LABELS.changes}</h4>
          <ul>
            {shown.map((title, i) => (
              <li key={i}>{plain(title)}</li>
            ))}
          </ul>
        </>
      )}
      <a href={`${RELEASE}${version}`} target="_blank" rel="noreferrer">
        {UPDATE_LABELS.moreOnGitHub(titles.length - shown.length)}
        <Icon name="external" />
      </a>
    </div>
  );
}

function Ring({ fraction }: { fraction: number }) {
  const circle = { cx: 16, cy: 16, r: RING };
  return (
    <svg className="ring" viewBox="0 0 32 32" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={ICON_LINE_WIDTH} strokeLinecap="round">
      <circle {...circle} opacity="0.22" />
      {fraction > 0 && <circle {...circle} strokeDasharray={`${fraction * LENGTH} ${LENGTH}`} />}
    </svg>
  );
}

export function UpdateButton({ desktop }: { desktop: Desktop }) {
  const [update, setUpdate] = useState<Update>({ status: 'none' });
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const [installing, setInstalling] = useState(false);
  useEffect(
    () =>
      desktop.onUpdate((next) => {
        setUpdate(next);
        setInstalling(false);
        if (!canInstall(next)) setAsking(false);
        if (next.status === 'none') setOpen(false);
      }),
    [],
  );
  if (update.status === 'none') return null;

  const text = updateText(update);
  const click = () => {
    if (update.status === 'newer' || update.status === 'failed') desktop.downloadUpdate();
    if (!canInstall(update) || installing) return;
    setOpen(false);
    setAsking(true);
  };
  const install = () => {
    setAsking(false);
    setInstalling(true);
    desktop.installUpdate();
  };
  return (
    <>
      <div
        className="update"
        onPointerEnter={() => setOpen(true)}
        onPointerLeave={() => setOpen(false)}
        onFocus={(e) => e.target.matches(':focus-visible') && setOpen(true)}
        onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setOpen(false)}
        onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}
      >
        <button type="button" aria-label={text} onClick={click}>
          <Icon name={canInstall(update) ? 'restart' : 'download'} />
          {update.status === 'downloading' && <Ring fraction={update.fraction} />}
          {update.status !== 'downloading' && update.status !== 'ready' && <span className="dot" />}
          {update.status === 'ready' && (
            <span className="done">
              <Icon name="check" />
            </span>
          )}
        </button>
        {open && (
          <div className="above">
            <div className="notes">
              <h3>{text}</h3>
              <p className="version">
                {update.version} · {age(update.date)}
              </p>
              <Changes {...update} />
            </div>
          </div>
        )}
      </div>
      {asking && (
        <Dialog
          title={UPDATE_LABELS.install(update.version)}
          size="install"
          onClose={() => setAsking(false)}
          onSubmit={(e) => {
            e.preventDefault();
            install();
          }}
        >
          <Changes {...update} />
          <div className="end">
            <button type="button" className="btn" onClick={() => setAsking(false)}>
              {UPDATE_LABELS.cancel}
            </button>
            <button type="submit" className="btn primary">
              {UPDATE_LABELS.confirm}
            </button>
          </div>
        </Dialog>
      )}
    </>
  );
}
