import { useEffect, useRef, useState, type ReactNode } from 'react';
import { opens } from '../../../../src/image-file.ts';
import { DEFAULT_LOGOS, LOGO_LABELS } from '../../../../src/layout.mjs';
import { api, copyText, type CliToken, type LogoName, type Logos, type User } from '../api.ts';
import { Action, ago, Dialog, failure, HomeLogo, initials, Menu, useMenu } from './ui.tsx';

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
  const [logos, setLogos] = useState(false);
  const item = (key: Section) => (
    <button key={key} type="button" className="item" aria-current={section === key ? 'page' : undefined} onClick={() => onGo(key)}>
      {LABELS[key]}
      {counts?.[key] !== undefined && <span className="count">{counts[key]}</span>}
    </button>
  );
  return (
    <div className={`browser${section === 'admin' ? ' admin' : ''}`}>
      <aside className="side">
        <button type="button" className="brand" onClick={() => onGo('all')}>
          <HomeLogo />
          tycho.talk
        </button>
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
            items={[{ label: 'Logos…', onSelect: () => setLogos(true) }, { label: 'CLI tokens…', onSelect: () => setTokens(true) }, null, { label: 'Sign out', onSelect: onLogout }]}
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
      {logos && <LogosDialog onClose={() => setLogos(false)} />}
      {tokens && <CliTokens onClose={() => setTokens(false)} />}
    </div>
  );
}

function LogosDialog({ onClose }: { onClose: () => void }) {
  const [logos, setLogos] = useState<Logos | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api.getLogos().then(setLogos, (err) => setError(failure(err, 'The logos could not be loaded')));
  }, []);
  const save = (change: Promise<Logos>) => {
    setError('');
    change.then(setLogos, (err) => setError(failure(err, 'The logo could not be saved')));
  };
  return (
    <Dialog title="Logos of new talks" onClose={onClose}>
      {(Object.keys(LOGO_LABELS) as LogoName[]).map((name) => (
        <LogoRow key={name} name={name} choice={logos?.logos[name]} member={!!logos?.member} save={save} />
      ))}
      <div className="end">
        <p className="error logo-error" role="alert">
          {error}
        </p>
        <button type="button" className="btn" onClick={onClose}>
          Done
        </button>
      </div>
    </Dialog>
  );
}

function LogoRow({ name, choice, member, save }: { name: LogoName; choice?: string; member: boolean; save: (change: Promise<Logos>) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const label = LOGO_LABELS[name];
  const own = choice !== undefined && choice !== 'default' && choice !== 'none';
  return (
    <div className="stack">
      <label htmlFor={`logo-${name}`}>{label}</label>
      <div className="logo">
        {own && <img src={`/api/logos/${name}?v=${encodeURIComponent(choice)}`} alt="" />}
        {choice === 'default' && name === 'logo' && <img src="/brand/logo.png" alt="" />}
        {choice === 'default' && name === 'lockup' && (
          <picture>
            <source srcSet="/brand/lockup-dark.png" media="(prefers-color-scheme: dark)" />
            <img src="/brand/lockup-light.png" alt="" />
          </picture>
        )}
      </div>
      <div className="row">
        <select id={`logo-${name}`} className="field" value={choice ?? ''} disabled={choice === undefined} onChange={(e) => save(api.setLogo(name, e.target.value))}>
          {choice === undefined && <option value="" />}
          {member && <option value="default">{DEFAULT_LOGOS[name]}</option>}
          <option value="none">None</option>
          {own && <option value={choice}>Your image</option>}
        </select>
        <button type="button" className="btn" disabled={choice === undefined} aria-label={`Choose Image for ${label}`} onClick={() => input.current?.click()}>
          Choose Image…
        </button>
        <input
          ref={input}
          type="file"
          accept="image/*,.svg"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file)
              save(
                opens(file).then((ok) => {
                  if (!ok) throw new Error(`${file.name} is not an image`);
                  return api.uploadLogo(name, file);
                }),
              );
          }}
        />
      </div>
    </div>
  );
}

function CliTokens({ onClose }: { onClose: () => void }) {
  const [list, setList] = useState<CliToken[]>([]);
  const [proposed, setProposed] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [created, setCreated] = useState('');

  const load = async () => {
    const { tokens, defaultName } = await api.listCliTokens();
    setList(tokens);
    setProposed(defaultName);
  };
  useEffect(() => {
    load().catch((err) => setError(failure(err, 'The tokens could not be loaded')));
  }, []);

  const create = async () => {
    setCreated((await api.createCliToken(name.trim())).token);
    setName('');
    await load();
    return 'Created, copy it below';
  };

  return (
    <Dialog title="CLI tokens" onClose={onClose} onSubmit={(e) => e.preventDefault()}>
      <p className="muted">
        A token signs in the <code className="mono">tycho-talk</code> command on a laptop, with <code className="mono">tycho-talk login</code>.
      </p>
      <div className="row named">
        <input className="field" value={name} onChange={(e) => setName(e.target.value)} placeholder={proposed} aria-label="Token name" />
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
              <span className="muted">{t.expired ? 'Expired' : t.lastUsedAt ? `Used ${ago(t.lastUsedAt)}` : 'Never used'}</span>
              <Action className="btn plain danger" run={() => api.revokeCliToken(t.id).then(load)} failed="The token could not be deleted">
                Delete
              </Action>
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
