import { useEffect, useRef, useState, type ReactNode } from 'react';
import { opens } from '../../../../src/image-file.ts';
import { DEFAULT_LOGOS, LOGO_LABELS } from '../../../../src/layout.mjs';
import { api, copyText, type CliToken, type DeletedProject, type LogoName, type Logos, type User } from '../api.ts';
import { desktop, type Desktop } from '../desktop.ts';
import { LABELS, SYSTEM_LABELS } from '../desktop-labels.ts';
import { Action, ago, Avatar, Cog, Dialog, Dropdown, failure, Home, Menu, type MenuEntry, useMenu } from './ui.tsx';
import { UpdateButton } from './UpdateButton.tsx';

export type Section = 'talks' | 'admin';

export const SECTION_PATHS: Record<Section, string> = { talks: '/', admin: '/admin' };

export type Account = { user: User; signedIn?: boolean; onSignIn: () => void; onLogout: () => void };

const withoutMenuBar = ({ run }: Desktop): MenuEntry[] => [
  null,
  { label: LABELS.openFolder, onSelect: () => run('openFolder') },
  { label: LABELS.cloneRepository, onSelect: () => run('cloneRepository') },
  { label: SYSTEM_LABELS.settings, onSelect: () => run('settings') },
  { label: SYSTEM_LABELS.checkForUpdates, onSelect: () => run('checkForUpdates') },
  null,
  { label: SYSTEM_LABELS.quit, onSelect: () => run('quit') },
];

type Props = {
  account: Account;
  deleted: DeletedProject[];
  onRestored: () => Promise<void>;
  onGo: (section: Section) => void;
  tools?: ReactNode;
  children: ReactNode;
};

export function Shell({ account: { user, signedIn, onSignIn, onLogout }, deleted, onRestored, onGo, tools, children }: Props) {
  const me = useMenu();
  const [shown, setShown] = useState<'logos' | 'tokens' | 'deleted' | null>(null);
  const name = user.name || user.login;
  const close = () => setShown(null);
  const hasAccount = !desktop || signedIn;
  const label = hasAccount ? 'Account' : SYSTEM_LABELS.settingsWindow;
  const logos: MenuEntry = { label: 'Logos…', onSelect: () => setShown('logos') };
  const recent: MenuEntry[] = deleted.length ? [{ label: 'Recently Deleted', onSelect: () => setShown('deleted') }] : [];
  const web: MenuEntry[] = [
    { label: 'CLI tokens…', onSelect: () => setShown('tokens') },
    ...(user.role === 'admin' ? [{ label: 'Administration', onSelect: () => onGo('admin') }] : []),
  ];
  const signIn: MenuEntry[] = signedIn === undefined ? [] : [null, { label: LABELS.signIn, onSelect: onSignIn }];
  const items: MenuEntry[] = [
    ...(hasAccount ? [null] : []),
    logos,
    ...(desktop ? [] : web),
    ...recent,
    ...(hasAccount ? [null, { label: 'Sign Out', onSelect: onLogout }] : signIn),
    ...(desktop && desktop.platform !== 'darwin' ? withoutMenuBar(desktop) : []),
  ];
  return (
    <div className="browser">
      <header className="tool">
        <button type="button" className="brand" onClick={() => onGo('talks')}>
          <Home />
        </button>
        {tools}
      </header>
      <main className="content">{children}</main>
      <button type="button" className="me" aria-label={label} aria-haspopup="menu" aria-expanded="false" onClick={(e) => me.toggle(e.currentTarget)}>
        {hasAccount ? <Avatar name={name} url={user.avatarUrl} /> : <Cog />}
      </button>
      {desktop && <UpdateButton desktop={desktop} />}
      {me.anchor && (
        <Menu
          anchor={me.anchor}
          label={label}
          gap={12}
          onClose={me.close}
          head={
            hasAccount && (
              <div className="head">
                <strong>{name}</strong>
                {user.email && <span>{user.email}</span>}
              </div>
            )
          }
          items={items}
        />
      )}
      {shown === 'logos' && <LogosDialog onClose={close} />}
      {shown === 'tokens' && <CliTokens onClose={close} />}
      {shown === 'deleted' && deleted.length > 0 && <RecentlyDeleted deleted={deleted} onRestored={onRestored} onClose={close} />}
    </div>
  );
}

function RecentlyDeleted({ deleted, onRestored, onClose }: { deleted: DeletedProject[]; onRestored: () => Promise<void>; onClose: () => void }) {
  const restore = async (id: string) => {
    await api.restoreProject(id);
    if (deleted.length === 1) onClose();
    await onRestored();
    return null;
  };
  return (
    <Dialog title="Recently Deleted" onClose={onClose}>
      <div className="list">
        {deleted.map((p) => (
          <div key={p.id}>
            <span className="grow">{p.title}</span>
            <span className="muted">{ago(p.deletedAt)}</span>
            <Action className="btn" run={() => restore(p.id)} failed="The talk could not be restored">
              Restore
            </Action>
          </div>
        ))}
      </div>
      <div className="end">
        <button type="button" className="btn" onClick={onClose}>
          Done
        </button>
      </div>
    </Dialog>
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
        <p className="error" role="alert">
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

  const remove = async (id: string) => {
    setError('');
    try {
      await api.revokeCliToken(id);
      await load();
    } catch (err) {
      setError(failure(err, 'The token could not be deleted'));
    }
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
      {list.length > 0 && (
        <div className="list">
          {list.map((t) => (
            <div key={t.id}>
              <span className="grow">{t.name}</span>
              <span className="muted">{t.expired ? 'Expired' : t.lastUsedAt ? `Used ${ago(t.lastUsedAt)}` : 'Never used'}</span>
              <Dropdown label={`Actions on ${t.name}`} items={[{ label: 'Delete', danger: true, onSelect: () => remove(t.id) }]} end />
            </div>
          ))}
        </div>
      )}
      <div className="end">
        <p className="error" role="alert">
          {error}
        </p>
        <button type="button" className="btn" onClick={onClose}>
          Done
        </button>
      </div>
    </Dialog>
  );
}
