import type { ReactNode } from 'react';
import type { User } from '../api.ts';
import { initials, Menu, useMenu } from './ui.tsx';

export type Section = 'all' | 'mine' | 'shared' | 'admin';

export const SECTION_PATHS: Record<Section, string> = { all: '/', mine: '/yours', shared: '/shared', admin: '/admin' };

const TITLES: Record<Section, string> = { all: 'All talks', mine: 'Yours', shared: 'Shared with you', admin: 'Lab administration' };

const LABELS: Record<Section, string> = { ...TITLES, admin: 'Administration' };

type Props = {
  user: User;
  section: Section;
  counts?: Partial<Record<Section, number>>;
  onGo: (section: Section) => void;
  onLogout: () => void;
  onTokens?: () => void;
  tools?: ReactNode;
  children: ReactNode;
};

export function Shell({ user, section, counts, onGo, onLogout, onTokens, tools, children }: Props) {
  const me = useMenu();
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
          Beeson Slides
        </div>
        <nav aria-label="Talks">
          {item('all')}
          {item('mine')}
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
            items={[...(onTokens ? [{ label: 'CLI tokens…', onSelect: onTokens }, null] : []), { label: 'Sign out', onSelect: onLogout }]}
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
    </div>
  );
}
