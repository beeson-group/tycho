import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { api, type Project, type Repository, type User } from '../api.ts';
import { ago, Avatar, Dialog, failure, Icon } from './ui.tsx';

const SLUG = /^[\w.-]+\/[\w.-]+$/;
const NAME = /^[\w.-]+$/;
const SEARCH_AFTER_MS = 250;
const LIST_AGAIN_AFTER_MS = 1000;

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

const nameFor = (title: string): string => {
  const words = title.normalize('NFKD').replace(/[^\w\s.-]/g, '').trim().replace(/[\s_]+/g, '-').toLowerCase();
  return (/^talk(-|$)/.test(words) ? words : `talk-${words}`).slice(0, 80).replace(/-+$/, '');
};

type Props = {
  user: User;
  project: Project;
  onConnected: () => Promise<void>;
  onError: (text: string) => void;
  onClose: () => void;
};

export function ConnectDialog({ user, project, onConnected, onError, onClose }: Props) {
  const [query, setQuery] = useState('');
  const [owner, setOwner] = useState('');
  const [found, setFound] = useState<{ query: string; repositories: Repository[] } | null>(null);
  const [refused, setRefused] = useState('');
  const [picked, setPicked] = useState('');
  const [busy, setBusy] = useState(false);
  const [returns, setReturns] = useState(0);
  const left = useRef(false);
  const listedAt = useRef(0);
  const row = useRef<HTMLDivElement>(null);

  const typed = query.trim();
  useEffect(() => {
    let current = true;
    const show = (repositories: Repository[], error = '') => {
      if (!current) return;
      setFound({ query: typed, repositories });
      setRefused(error);
    };
    const timer = window.setTimeout(
      () =>
        void api.gitRepositories(project.id, typed).then(
          (answer) => {
            if (current) setOwner(answer.owner);
            show(answer.repositories);
          },
          (err) => show([], failure(err, 'The repositories could not be listed')),
        ),
      typed ? SEARCH_AFTER_MS : 0,
    );
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [project.id, typed, returns]);

  useEffect(() => {
    const back = () => {
      if (!left.current || document.visibilityState !== 'visible' || Date.now() - listedAt.current < LIST_AGAIN_AFTER_MS) return;
      listedAt.current = Date.now();
      setReturns((count) => count + 1);
    };
    window.addEventListener('focus', back);
    document.addEventListener('visibilitychange', back);
    return () => {
      window.removeEventListener('focus', back);
      document.removeEventListener('visibilitychange', back);
    };
  }, []);

  const nameOf = ({ repo }: Repository) => (owner && repo.startsWith(`${owner}/`) ? repo.slice(owner.length + 1) : repo);
  const listed = found?.query === typed;
  const repositories = found?.repositories ?? [];
  const extra: Repository | null = listed && SLUG.test(typed) ? { repo: typed, time: 0 } : null;
  const rows = extra && !repositories.some((r) => same(r.repo, extra.repo)) ? [extra, ...repositories] : repositories;
  const chosen = listed ? rows.find((r) => (picked ? r.repo === picked : same(r.repo, typed) || same(nameOf(r), typed))) : undefined;
  const ready = !busy && !!chosen;
  const create = `https://github.com/new?${new URLSearchParams({ ...(owner && { owner }), name: NAME.test(typed) ? typed : nameFor(project.title), visibility: 'private' })}`;

  useEffect(() => {
    row.current?.scrollIntoView({ block: 'nearest' });
  }, [chosen?.repo]);

  const connect = async () => {
    if (busy || !chosen) return;
    setBusy(true);
    onError('');
    try {
      await api.gitLink(project.id, { repo: chosen.repo });
      await onConnected();
      onClose();
    } catch (err) {
      onError(failure(err, 'the talk could not be connected'));
      setBusy(false);
    }
  };

  const move = (ev: KeyboardEvent) => {
    const step = ev.key === 'ArrowDown' ? 1 : ev.key === 'ArrowUp' ? -1 : 0;
    if (!step || busy || !rows.length) return;
    ev.preventDefault();
    setPicked(rows[Math.max(0, Math.min(rows.length - 1, (chosen ? rows.indexOf(chosen) : -1) + step))]!.repo);
  };

  return (
    <Dialog title="Connect to GitHub" icon="octicon-mark-github" size="connect-dialog" onClose={() => !busy && onClose()}>
      <span className="account">
        <Avatar name={user.name || user.login} url={user.avatarUrl} />
        <span>{user.login}</span>
      </span>
      <div className="search">
        <Icon name="octicon-search" />
        <input
          className="field"
          value={query}
          readOnly={busy}
          onChange={(e) => {
            setQuery(e.target.value);
            setPicked('');
          }}
          onKeyDown={move}
          placeholder={owner ? `Search in ${owner}` : 'Search'}
          aria-label="Search"
          spellCheck={false}
        />
      </div>
      <div className="repositories" role="listbox" aria-label="Repositories" aria-busy={!listed} tabIndex={0} onKeyDown={move}>
        {refused && <p className="muted">{refused}</p>}
        {!found && <p className="muted">Loading…</p>}
        {rows.map((r) => (
          <div key={r.repo} ref={r === chosen ? row : undefined} role="option" aria-selected={r === chosen} aria-disabled={busy || undefined} onClick={() => !busy && setPicked(r.repo)}>
            <Icon name={r.private ? 'octicon-lock' : 'octicon-repo'} />
            <span className="name">{nameOf(r)}</span>
            {r.private !== undefined && <span className="visibility">{r.private ? 'Private' : 'Public'}</span>}
            <span className="time">{r.time ? ago(r.time) : ''}</span>
          </div>
        ))}
      </div>
      <div className="end">
        <a className="new" href={busy ? undefined : create} target="_blank" rel="noreferrer" onClick={() => (left.current = true)}>
          New Repository
        </a>
        <button type="button" className="btn" disabled={busy} onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="btn primary" disabled={!ready} onClick={() => void connect()}>
          Connect
        </button>
      </div>
    </Dialog>
  );
}
