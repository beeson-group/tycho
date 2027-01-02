import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { Repositories, Repository, User } from '../api.ts';
import { ago, Avatar, Dialog, failure, Icon, useLatest } from './ui.tsx';

const SLUG = /^(?:(?:https:\/\/|git@)?github\.com[/:])?([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/;
const NAME = /^[\w.-]+$/;
const SIGNED_OUT = 'Sign in to list your repositories, or type owner/name.';
const NO_MATCH = 'No repository was found. Type owner/name for another one.';
const SEARCH_AFTER_MS = 250;
const LIST_AGAIN_AFTER_MS = 1000;

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

type Props = {
  title: string;
  user: User | null;
  list: (query: string) => Promise<Repositories>;
  newName?: string;
  action: string;
  run: (repo: string) => Promise<boolean>;
  failed: string;
  stoppable?: boolean;
  onError: (text: string) => void;
  onClose: () => void;
};

export function RepositoryDialog({ title, user, list, newName, action, run, failed, stoppable, onError, onClose }: Props) {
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
  const slug = SLUG.exec(typed)?.[1];
  const ask = useLatest(list);
  useEffect(() => {
    let current = true;
    const show = (repositories: Repository[], error = '') => {
      if (!current) return;
      setFound({ query: typed, repositories });
      setRefused(error);
    };
    const timer = window.setTimeout(
      () =>
        void ask.current(slug ?? typed).then(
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
  }, [typed, returns]);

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
  const extra: Repository | null = listed && slug ? { repo: slug, time: 0 } : null;
  const rows = extra && !repositories.some((r) => same(r.repo, extra.repo)) ? [extra, ...repositories] : repositories;
  const chosen = listed ? rows.find((r) => (picked ? r.repo === picked : same(r.repo, slug ?? typed) || same(nameOf(r), typed))) : undefined;
  const ready = !busy && !!chosen;
  const create = newName && `https://github.com/new?${new URLSearchParams({ ...(owner && { owner }), name: NAME.test(typed) ? typed : newName, visibility: 'private' })}`;
  const account = user ?? (owner ? { name: owner, login: owner, avatarUrl: undefined } : null);

  useEffect(() => {
    row.current?.scrollIntoView({ block: 'nearest' });
  }, [chosen?.repo]);

  const act = async () => {
    if (busy || !chosen) return;
    setBusy(true);
    onError('');
    try {
      if (await run(chosen.repo)) return onClose();
    } catch (err) {
      onError(failure(err, failed));
    }
    setBusy(false);
  };

  const move = (ev: KeyboardEvent) => {
    const step = ev.key === 'ArrowDown' ? 1 : ev.key === 'ArrowUp' ? -1 : 0;
    if (!step || busy || !rows.length) return;
    ev.preventDefault();
    setPicked(rows[Math.max(0, Math.min(rows.length - 1, (chosen ? rows.indexOf(chosen) : -1) + step))]!.repo);
  };

  return (
    <Dialog title={title} icon="octicon-mark-github" size="connect-dialog" onClose={() => !busy && onClose()}>
      <span className="account">
        {account && (
          <>
            <Avatar name={account.name || account.login} url={account.avatarUrl} />
            <span>{account.login}</span>
          </>
        )}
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
        {listed && !refused && !rows.length && <p className="muted">{owner ? NO_MATCH : SIGNED_OUT}</p>}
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
        {create && (
          <a className="new" href={busy ? undefined : create} target="_blank" rel="noreferrer" onClick={() => (left.current = true)}>
            New Repository
          </a>
        )}
        <button type="button" className="btn" disabled={busy && !stoppable} onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="btn primary" disabled={!ready && !(busy && stoppable)} aria-busy={(busy && stoppable) || undefined} onClick={() => void act()}>
          {action}
        </button>
      </div>
    </Dialog>
  );
}
