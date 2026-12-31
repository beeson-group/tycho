import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { api, type Project, type Repository } from '../api.ts';
import { ago, Dialog, failure } from './ui.tsx';

const SLUG = /^[\w.-]+\/[\w.-]+$/;
const SEARCH_AFTER_MS = 250;

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

const nameFor = (title: string): string => title.normalize('NFKD').replace(/[^\w\s.-]/g, '').trim().replace(/[\s_]+/g, '-').toLowerCase().slice(0, 80);

type Props = {
  project: Project;
  onConnected: () => Promise<void>;
  onError: (text: string) => void;
  onClose: () => void;
};

export function ConnectDialog({ project, onConnected, onError, onClose }: Props) {
  const [query, setQuery] = useState('');
  const [owner, setOwner] = useState('');
  const [found, setFound] = useState<{ query: string; repositories: Repository[] } | null>(null);
  const [refused, setRefused] = useState('');
  const [made, setMade] = useState<Repository | null>(null);
  const [picked, setPicked] = useState('');
  const [name, setName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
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
  }, [project.id, typed]);

  const nameOf = ({ repo }: Repository) => (owner && repo.startsWith(`${owner}/`) ? repo.slice(owner.length + 1) : repo);
  const listed = found?.query === typed;
  const repositories = found?.repositories ?? [];
  const extra = made ?? (listed && SLUG.test(typed) ? { repo: typed, time: 0 } : null);
  const rows = extra && !repositories.some((r) => same(r.repo, extra.repo)) ? [extra, ...repositories] : repositories;
  const chosen = name === null && listed ? rows.find((r) => (picked ? r.repo === picked : same(r.repo, typed) || same(nameOf(r), typed))) : undefined;
  const ready = !busy && !!(name === null ? chosen : name.trim());

  useEffect(() => {
    row.current?.scrollIntoView({ block: 'nearest' });
  }, [chosen?.repo]);

  const connect = async () => {
    if (!ready) return;
    setBusy(true);
    onError('');
    let repo = chosen?.repo ?? '';
    try {
      if (name !== null) {
        repo = (await api.gitCreateRepository(project.id, name.trim())).repo;
        setMade({ repo, time: Date.now() });
        setPicked(repo);
        setName(null);
      }
      await api.gitLink(project.id, { repo });
      await onConnected();
      onClose();
    } catch (err) {
      const reason = failure(err, 'the talk could not be connected');
      onError(name !== null && repo ? `${repo} was created, but it is not connected yet: ${reason}` : reason);
      setBusy(false);
    }
  };

  const move = (ev: KeyboardEvent) => {
    const step = ev.key === 'ArrowDown' ? 1 : ev.key === 'ArrowUp' ? -1 : 0;
    if (!step || busy || name !== null || !rows.length) return;
    ev.preventDefault();
    setPicked(rows[Math.max(0, Math.min(rows.length - 1, (chosen ? rows.indexOf(chosen) : -1) + step))]!.repo);
  };

  return (
    <Dialog title="Connect to GitHub" size="connect-dialog" onClose={() => !busy && onClose()}>
      <input
        className="field"
        value={query}
        readOnly={busy}
        onChange={(e) => {
          setQuery(e.target.value);
          setPicked('');
          setMade(null);
          setName(null);
        }}
        onKeyDown={move}
        placeholder={owner ? `Search in ${owner}` : 'Search'}
        aria-label="Search"
        spellCheck={false}
      />
      <div className="repositories" role="listbox" aria-label="Repositories" aria-busy={!listed} tabIndex={0} onKeyDown={move}>
        {name !== null && (
          <div role="option" aria-selected="true">
            <input
              className="field"
              autoFocus
              value={name}
              readOnly={busy}
              onChange={(e) => setName(e.target.value)}
              onFocus={(e) => e.currentTarget.select()}
              onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && void connect()}
              aria-label="New Repository"
              spellCheck={false}
            />
          </div>
        )}
        {name === null && refused && <p className="muted">{refused}</p>}
        {!found && rows.length === 0 && name === null && <p className="muted">Loading…</p>}
        {rows.map((r) => (
          <div
            key={r.repo}
            ref={r === chosen ? row : undefined}
            role="option"
            aria-selected={r === chosen}
            aria-disabled={busy || undefined}
            onClick={() => {
              if (busy) return;
              setPicked(r.repo);
              setName(null);
            }}
          >
            <span className="grow">{nameOf(r)}</span>
            <span className="muted">{r.time ? ago(r.time) : ''}</span>
          </div>
        ))}
      </div>
      <div className="end">
        <button type="button" className="new muted" disabled={busy} onClick={() => setName((was) => was ?? nameFor(project.title))}>
          New Repository
        </button>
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
