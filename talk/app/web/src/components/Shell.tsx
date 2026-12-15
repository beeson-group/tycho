import { useEffect, useState, type ReactNode } from 'react';
import { api, copyText, type User } from '../api.ts';
import { Action, ago, Dialog, failure, initials, Menu, useMenu } from './ui.tsx';

type Token = { id: string; name: string; revoked: boolean; createdAt: number; lastUsedAt?: number };

export type Section = 'all' | 'yours' | 'shared' | 'admin';

export const SECTION_PATHS: Record<Section, string> = { all: '/', yours: '/yours', shared: '/shared', admin: '/admin' };

const TITLES: Record<Section, string> = { all: 'All talks', yours: 'Yours', shared: 'Shared with you', admin: 'Group administration' };

const LABELS: Record<Section, string> = { ...TITLES, admin: 'Administration' };

type Props = {
  user: User;
  section: Section;
  counts?: Partial<Record<Section, number>>;
  onGo: (section: Section) => void;
  onLogout: () => void;
  tools?: ReactNode;
  children: ReactNode;
};

export function Shell({ user, section, counts, onGo, onLogout, tools, children }: Props) {
  const me = useMenu();
  const [tokens, setTokens] = useState(false);
  const item = (key: Section) => (
    <button key={key} type="button" className="item" aria-current={section === key ? 'page' : undefined} onClick={() => onGo(key)}>
      {LABELS[key]}
      {counts?.[key] !== undefined && <span className="count">{counts[key]}</span>}
    </button>
  );
  return (
    <div className={`browser${section === 'admin' ? ' admin' : ''}`}>
      <aside className="side">
        <div className="brand">
          <img src="/brand/favicon-192x192.png" alt="" />
          tycho.talk
        </div>
        <nav aria-label="Talks">
          {item('all')}
          {item('yours')}
          {item('shared')}
          {user.role === 'admin' && item('admin')}
        </nav>
        <div className="grow" />
        <button type="button" className="me" aria-haspopup="menu" aria-expanded="false" title={user.name} onClick={(e) => me.toggle(e.currentTarget)}>
          {user.avatarUrl ? <img className="avatar" src={user.avatarUrl} alt="" /> : <span className="avatar">{initials(user.name || user.login)}</span>}
          <span className="name">{user.name || user.login}</span>
        </button>
        {me.anchor && (
          <Menu
            anchor={me.anchor}
            label="Account"
            onClose={me.close}
            items={[{ label: 'CLI tokens…', onSelect: () => setTokens(true) }, null, { label: 'Sign out', onSelect: onLogout }]}
          />
        )}
      </aside>
      <main className="main">
        <header className="tool">
          <h1>{TITLES[section]}</h1>
          {tools}
        </header>
        <div className="content">{children}</div>
      </main>
      {tokens && <CliTokens onClose={() => setTokens(false)} />}
    </div>
  );
}

function CliTokens({ onClose }: { onClose: () => void }) {
  const [list, setList] = useState<Token[]>([]);
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [created, setCreated] = useState('');

  const load = async () => setList((await api.listCliTokens()).tokens);
  useEffect(() => {
    load().catch((err) => setError(failure(err, 'The tokens could not be loaded')));
  }, []);

  const create = async () => {
    setCreated((await api.createCliToken(name.trim() || 'Laptop')).token);
    setName('');
    await load();
    return 'Created, copy it below';
  };

  return (
    <Dialog title="CLI tokens" onClose={onClose} onSubmit={(e) => e.preventDefault()}>
      <p className="muted">
        A token signs in the <code className="mono">tycho-talk</code> command on a laptop, with <code className="mono">tycho-talk login</code>.
      </p>
      <div className="row">
        <input className="field" value={name} onChange={(e) => setName(e.target.value)} placeholder="Laptop" aria-label="Token name" />
        <Action type="submit" run={create} failed="The token could not be created">
          Create
        </Action>
      </div>
      {created && (
        <div className="stack">
          <p className="muted">Copy the token now. It is not shown again.</p>
          <div className="row">
            <input className="field mono" readOnly value={created} aria-label="New token" />
            <Action run={() => copyText(created).then(() => 'Copied')} failed="The token could not be copied">
              Copy
            </Action>
          </div>
        </div>
      )}
      {error && <p className="error">{error}</p>}
      {list.length > 0 && (
        <div className="list">
          {list.map((t) => (
            <div key={t.id}>
              <span className="grow">{t.name}</span>
              <span className="muted">{t.revoked ? 'Revoked' : t.lastUsedAt ? `Used ${ago(t.lastUsedAt)}` : 'Never used'}</span>
              {!t.revoked && (
                <Action className="btn plain danger" run={() => api.revokeCliToken(t.id).then(load)} failed="The token could not be revoked">
                  Revoke
                </Action>
              )}
            </div>
          ))}
        </div>
      )}
      <div className="end">
        <button type="button" className="btn" onClick={onClose}>
          Done
        </button>
      </div>
    </Dialog>
  );
}
