import { useEffect, type Dispatch, type SetStateAction } from 'react';
import { api, type Project, type Saved } from '../api.ts';
import { LABELS } from '../desktop-labels.ts';
import { Icon } from './ui.tsx';

const AGAIN_MS = 60_000;
const TEXT: Record<Saved, string> = { saved: LABELS.saved, waiting: LABELS.saving, unsaved: LABELS.unsaved, failed: LABELS.notSaved };

export function useMarks(listed: object | null, setProjects: Dispatch<SetStateAction<Project[]>>): void {
  useEffect(() => {
    if (!listed) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const ask = async (again: boolean) => {
      const now = document.visibilityState === 'visible' ? await api.saved(again).catch(() => null) : null;
      if (!live) return;
      const isNew = ({ id, saved }: Project) => !!now && id in now && now[id] !== saved;
      setProjects((all) => (all.some(isNew) ? all.map((p) => (isNew(p) ? { ...p, saved: now![p.id] } : p)) : all));
      if (!now || Object.values(now).some((saved) => saved !== 'saved')) timer = setTimeout(() => void ask(true), AGAIN_MS);
    };
    void ask(false);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [listed]);
}

export function GitHubMark({ saved, onOpen }: { saved?: Saved | null; onOpen: () => void }) {
  const text = saved ? TEXT[saved] : LABELS.gitHub;
  return (
    <button type="button" className={saved ? `mark ${saved}` : 'mark'} title={text} aria-label={text} onClick={onOpen}>
      <Icon name={saved === 'failed' ? 'cloud-alert' : 'octicon-mark-github'} />
    </button>
  );
}
