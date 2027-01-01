import { useEffect, useState } from 'react';
import { api, type Saved } from '../api.ts';
import { LABELS } from '../desktop-labels.ts';
import { Icon } from './ui.tsx';

const AGAIN_MS = 60_000;
const TEXT: Record<Saved, string> = { saved: LABELS.saved, waiting: LABELS.saving, failed: LABELS.notSaved };
const lanes: Promise<unknown>[] = [Promise.resolve(), Promise.resolve()];
let asked = 0;

function inTurn<T>(run: () => Promise<T>): Promise<T> {
  const lane = ++asked % lanes.length;
  const done = lanes[lane].then(run);
  lanes[lane] = done.catch(() => {});
  return done;
}

export function GitHubMark({ id, listed, onOpen }: { id: string; listed: unknown; onOpen: () => void }) {
  const [saved, setSaved] = useState<Saved | null>(null);
  useEffect(() => {
    let live = true;
    let again: ReturnType<typeof setTimeout>;
    const ask = async () => {
      const now = await inTurn(async () => (live && document.visibilityState === 'visible' ? (await api.gitSaved(id)).saved : null)).catch(() => null);
      if (!live) return;
      if (now) setSaved(now);
      if (now !== 'saved') again = setTimeout(ask, AGAIN_MS);
    };
    void ask();
    return () => {
      live = false;
      clearTimeout(again);
    };
  }, [id, listed]);
  const text = saved ? TEXT[saved] : LABELS.gitHub;
  return (
    <button type="button" className={saved ? `mark ${saved}` : 'mark'} title={text} aria-label={text} onClick={onOpen}>
      <Icon name={saved === 'failed' ? 'cloud-alert' : 'octicon-mark-github'} />
    </button>
  );
}
