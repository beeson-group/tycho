import { useEffect, useId, useRef, useState, type ClipboardEvent, type KeyboardEvent, type Ref } from 'react';
import { api, copyText, type Member, type Person } from '../api.ts';
import { suggest } from '../suggest.ts';
import { Avatar, Dialog, failure, Icon, Menu, useMenu, type IconName } from './ui.tsx';

type Role = 'editor' | 'viewer';
type Choice<T> = { value: T; label: string; icon: IconName; danger?: boolean };

const ROLES: Choice<Role>[] = [
  { value: 'editor', label: 'Editor', icon: 'pencil' },
  { value: 'viewer', label: 'Viewer', icon: 'eye' },
];
const ACCESS: Choice<Role | 'none'>[] = [...ROLES, { value: 'none', label: 'Remove access', icon: 'ban', danger: true }];
const LINK: Choice<'off' | 'on'>[] = [
  { value: 'off', label: 'Only invited people', icon: 'lock' },
  { value: 'on', label: 'Anyone with the link', icon: 'globe' },
];
const WORDS = { owner: 'Owner', editor: 'Editor', viewer: 'Viewer' };
const BETWEEN = /[\s,]+/;

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

type DropdownProps<T> = {
  label: string;
  className: string;
  value: T;
  choices: Choice<T>[];
  onChange: (value: T) => void;
  lead?: boolean;
  end?: boolean;
  ref?: Ref<HTMLButtonElement>;
};

function Dropdown<T extends string>({ label, className, value, choices, onChange, lead, end, ref }: DropdownProps<T>) {
  const { anchor, toggle, close } = useMenu();
  const current = choices.find((c) => c.value === value)!;
  const items = choices.map((c) => ({
    label: c.label,
    icon: c.icon,
    danger: c.danger,
    checked: c.danger ? undefined : c === current,
    onSelect: () => {
      anchor?.focus();
      if (c !== current) onChange(c.value);
    },
  }));
  return (
    <>
      <button
        ref={ref}
        type="button"
        className={`pick ${className}${current.danger ? ' danger' : ''}`}
        aria-haspopup="menu"
        aria-expanded={!!anchor}
        onClick={(e) => toggle(e.currentTarget)}
      >
        {lead && <Icon name={current.icon} />}
        <span>{current.label}</span>
        <Icon name="chevron" />
      </button>
      {anchor && <Menu anchor={anchor} items={items} onClose={close} label={label} end={end} />}
    </>
  );
}

function Marked({ text, at }: { text: string; at: number[] }) {
  return <>{Array.from(text).map((letter, i) => (at.includes(i) ? <b key={i}>{letter}</b> : letter))}</>;
}

type NamesProps = { names: Person[]; known: Person[]; onChange: (names: Person[]) => void };

function Names({ names, known, onChange }: NamesProps) {
  const [text, setText] = useState('');
  const [active, setActive] = useState(0);
  const [open, setOpen] = useState(false);
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const chips = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const found = open
    ? suggest(
        text,
        known.filter((p) => !names.some((n) => same(n.login, p.login))),
      )
    : [];
  const picked = found[active];

  useEffect(() => {
    chips.current!.scrollLeft = chips.current!.scrollWidth;
  }, [names.length, text]);
  useEffect(() => {
    row.current?.scrollIntoView({ block: 'nearest' });
  }, [picked?.person.login]);

  const enter = (typed: string[], rest: string) => {
    const next = [...names];
    for (const login of typed.map((name) => name.replace(/^@/, ''))) {
      if (login && !next.some((p) => same(p.login, login))) next.push(known.find((p) => same(p.login, login)) ?? { login, name: login });
    }
    if (next.length > names.length) onChange(next);
    setText(rest);
    setActive(0);
    setOpen(true);
  };
  const type = (value: string) => {
    const typed = value.split(BETWEEN);
    enter(typed.slice(0, -1), typed[typed.length - 1]!);
  };
  const paste = (ev: ClipboardEvent<HTMLInputElement>) => {
    const list = ev.clipboardData.getData('text');
    if (!BETWEEN.test(list)) return;
    ev.preventDefault();
    const { selectionStart, selectionEnd } = ev.currentTarget;
    enter(`${text.slice(0, selectionStart ?? 0)}${list}${text.slice(selectionEnd ?? 0)}`.split(BETWEEN), '');
  };
  const drop = (person: Person) => {
    onChange(names.filter((p) => p !== person));
    input.current?.focus();
  };
  const key = (ev: KeyboardEvent) => {
    if (ev.nativeEvent.isComposing) return;
    const step = ev.key === 'ArrowDown' ? 1 : ev.key === 'ArrowUp' ? -1 : 0;
    if (step && found.length) {
      ev.preventDefault();
      setActive((active + step + found.length) % found.length);
    } else if (ev.key === 'Enter') {
      ev.preventDefault();
      enter([picked ? picked.person.login : text], '');
    } else if (ev.key === 'Escape' && found.length) {
      ev.stopPropagation();
      setOpen(false);
    } else if (ev.key === 'Backspace' && !text && !ev.repeat && names.length) {
      drop(names[names.length - 1]!);
    }
  };

  return (
    <div className="names">
      <div className="chips" ref={chips}>
        {names.map((p) => (
          <span key={p.login} className="chip">
            <Avatar name={p.name} url={p.avatarUrl} />
            <span>{p.name}</span>
            <button type="button" aria-label={`Remove ${p.name}`} onClick={() => drop(p)}>
              <Icon name="cross" />
            </button>
          </span>
        ))}
        <input
          ref={input}
          size={Math.max(4, text.length + 1)}
          value={text}
          onChange={(e) => type(e.target.value)}
          onPaste={paste}
          onKeyDown={key}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          placeholder={names.length ? '' : 'GitHub username'}
          aria-label="GitHub username"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={found.length > 0}
          aria-controls={id}
          aria-activedescendant={picked && `${id}-${active}`}
          autoCapitalize="none"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
        />
      </div>
      {found.length > 0 && (
        <div className="suggest" id={id} role="listbox" aria-label="GitHub username" onMouseDown={(e) => e.preventDefault()}>
          {found.map(({ person, name, login }, i) => (
            <div
              key={person.login}
              ref={i === active ? row : undefined}
              id={`${id}-${i}`}
              role="option"
              aria-selected={i === active}
              onPointerMove={() => setActive(i)}
              onClick={() => enter([person.login], '')}
            >
              <Avatar name={person.name} url={person.avatarUrl} />
              <span className="who">
                <span>
                  <Marked text={person.name} at={name} />
                </span>
                <span className="muted">
                  @<Marked text={person.login} at={login} />
                </span>
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

type PersonRowProps = { member: Member; canManage: boolean; onRole: (role: Role) => void; onRemove: () => Promise<void> };

function PersonRow({ member, canManage, onRole, onRemove }: PersonRowProps) {
  const [leaving, setLeaving] = useState(false);
  const [sent, setSent] = useState(false);
  const pick = useRef<HTMLButtonElement>(null);
  const { name, login, avatarUrl, role, status } = member;

  const change = (value: Role | 'none') => {
    setLeaving(value === 'none');
    if (value !== 'none' && value !== role) onRole(value);
  };
  const cancel = () => {
    setLeaving(false);
    pick.current?.focus();
  };
  const confirm = async () => {
    setSent(true);
    await onRemove();
    setSent(false);
  };

  return (
    <>
      <div className="person">
        <Avatar name={name || login} url={avatarUrl} />
        <span className="who">
          <span>{name || login}</span>
          <span className="muted handle">
            <span>@{login}</span>
            {status === 'pending' && <span> · Invited</span>}
          </span>
        </span>
        <span className="role">
          {role === 'owner' || !canManage ? (
            WORDS[role]
          ) : (
            <Dropdown ref={pick} label={name || login} className="access" value={leaving ? 'none' : role} choices={ACCESS} onChange={change} end />
          )}
        </span>
      </div>
      {leaving && (
        <div className="confirm">
          <button type="button" className="btn" disabled={sent} onClick={cancel}>
            Cancel
          </button>
          <button type="button" className="btn primary" disabled={sent} onClick={() => void confirm()}>
            Confirm
          </button>
        </div>
      )}
    </>
  );
}

type Props = {
  projectId: string;
  title: string;
  canManage: boolean;
  onShowLink?: () => Promise<void>;
  onError: (text: string) => void;
  onClose: () => void;
};

export function ShareDialog({ projectId, title, canManage, onShowLink, onError, onClose }: Props) {
  const [members, setMembers] = useState<Member[]>([]);
  const [showLinkUrl, setShowLinkUrl] = useState<string | null>();
  const [known, setKnown] = useState<Person[]>([]);
  const [names, setNames] = useState<Person[]>([]);
  const [role, setRole] = useState<Role>('editor');
  const [sending, setSending] = useState(false);
  const last = useRef(Promise.resolve());

  const act = (run: () => Promise<void>, failed = '') =>
    (last.current = last.current.then(async () => {
      onError('');
      try {
        await run();
      } catch (err) {
        onError(failure(err, failed));
      }
    }));

  const loadMembers = async () => setMembers((await api.listMembers(projectId)).members);

  useEffect(() => {
    const failed = (fallback: string) => (err: unknown) => onError(failure(err, fallback));
    if (canManage)
      api.people().then(
        (res) => setKnown(res.people),
        () => {},
      );
    void Promise.all([
      api.listMembers(projectId).catch(failed('Could not load members')),
      canManage ? api.getProject(projectId).catch(failed('Could not open project')) : undefined,
    ]).then(([shares, project]) => {
      if (shares) setMembers(shares.members);
      if (project) setShowLinkUrl(project.showLinkUrl);
    });
  }, [projectId]);

  const pending = members.some((m) => m.status === 'pending');
  useEffect(() => {
    if (!pending) return;
    const timer = window.setInterval(() => void loadMembers().catch(() => {}), 3000);
    return () => window.clearInterval(timer);
  }, [pending, projectId]);

  const invite = async () => {
    setSending(true);
    await act(async () => {
      let refused: unknown;
      for (const person of names) {
        try {
          await api.shareProject(projectId, person.login, role);
          setNames((rest) => rest.filter((p) => p !== person));
        } catch (err) {
          refused ??= err;
        }
      }
      await loadMembers();
      if (refused) throw refused;
    }, 'The invitation could not be sent');
    setSending(false);
  };

  const changeRole = (member: Member, to: Role) =>
    act(async () => {
      await api.shareProject(projectId, member.login, to);
      await loadMembers();
    });

  const remove = (member: Member) =>
    act(async () => {
      await api.revokeMember(projectId, member.userId);
      await loadMembers();
    }, 'The person could not be removed');

  const changeLink = (to: 'off' | 'on') =>
    act(async () => {
      setShowLinkUrl((await api.setShowLink(projectId, to === 'on')).url);
      await onShowLink?.();
    }, 'The show link could not be changed');

  const copy = (link: string) => {
    onError('');
    copyText(link).catch((err) => onError(failure(err, 'The link could not be copied')));
  };

  return (
    <Dialog title={`Share ${title}`} size="share-dialog" onClose={onClose}>
      {canManage && (
        <div className="ask">
          <Names names={names} known={known.filter((p) => !members.some((m) => m.login === p.login))} onChange={setNames} />
          {names.length > 0 && <Dropdown label="Role" className="boxed" value={role} choices={ROLES} onChange={setRole} end />}
          <button type="button" className="btn primary" disabled={!names.length || sending} onClick={() => void invite()}>
            Invite
          </button>
        </div>
      )}
      <div className="shares">
        {members.length > 0 && (
          <>
            <h4>Invited people</h4>
            <div className={canManage ? 'members managed' : 'members'}>
              {members.map((m) => (
                <PersonRow key={m.userId} member={m} canManage={canManage} onRole={(to) => void changeRole(m, to)} onRemove={() => remove(m)} />
              ))}
            </div>
          </>
        )}
        {showLinkUrl !== undefined && (
          <>
            <h4>Sharing link</h4>
            <Dropdown label="Sharing link" className="where" value={showLinkUrl ? 'on' : 'off'} choices={LINK} onChange={(to) => void changeLink(to)} lead />
            <div className="link">
              {showLinkUrl && (
                <div className="url">
                  <code>{showLinkUrl}</code>
                  <button type="button" className="btn plain" onClick={() => copy(showLinkUrl)}>
                    <Icon name="copy" />
                    Copy
                  </button>
                </div>
              )}
            </div>
          </>
        )}
      </div>
      <div className="end">
        <button type="button" className="btn" onClick={onClose}>
          Done
        </button>
      </div>
    </Dialog>
  );
}
