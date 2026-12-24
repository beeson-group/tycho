import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type Dispatch,
  type DragEvent,
  type KeyboardEvent,
  type PointerEvent,
  type SetStateAction,
} from 'react';
import { placeable } from '../../../../src/layout.mjs';
import { api, type FileEntry } from '../api.ts';
import { GLYPHS } from '../../../../src/files/glyphs.ts';
import { dropped, iconOf, made, moved, renamed, treeOf, type Outcome, type TreeNode } from '../../../../src/files/tree.ts';
import { failure, Menu, NOTE_MS, type MenuEntry } from './ui.tsx';

type Props = {
  projectId: string;
  files: FileEntry[];
  folders: string[];
  canEdit: boolean;
  sheet: boolean;
  warning?: string;
  style?: CSSProperties;
  onOpen: (path: string) => void;
  onChanged: () => Promise<void>;
  onClose: () => void;
  onInsert?: (path: string, at: Point | null) => Promise<void>;
  onHint?: (path: string, at: Point | null) => void;
  open: Set<string>;
  setOpen: Dispatch<SetStateAction<Set<string>>>;
};

type Point = { x: number; y: number };

type Draft = { folder: string; kind: 'file' | 'folder' } | { node: TreeNode; kind: 'rename' };
type Row = { node: TreeNode; depth: number };
type Press = { node: TreeNode; id: number; x: number; y: number; top: number; touch: boolean; timer: number; on: boolean; scrolled: boolean };

const DRAG_START = 4;
const HOLD_MS = 450;
const parentOf = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');
const holder = (node: TreeNode) => (node.folder ? node.path : parentOf(node.path));

export function Icon({ name }: { name: string }) {
  const glyph = GLYPHS[name]!;
  const grid = glyph.grid ?? 16;
  const tone = glyph.baseTint ? `tint-${glyph.baseTint}` : 'base';
  const part = (d: string, base: boolean) =>
    d.startsWith('F') ? (
      <path key={d} className={base ? tone : undefined} d={`M${d.slice(1)}`} fill="currentColor" stroke="none" />
    ) : (
      <path key={d} className={base ? tone : undefined} d={d} />
    );
  return (
    <svg
      className={glyph.tint && `tint-${glyph.tint}`}
      data-icon={name}
      viewBox={`0 0 ${grid} ${grid}`}
      width="16"
      height="16"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth={((glyph.width ?? 1.25) * grid) / 16}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {glyph.base?.map((d) => part(d, true))}
      {glyph.d.map((d) => part(d, false))}
    </svg>
  );
}

function download(href: string, name: string) {
  const a = document.createElement('a');
  a.href = href;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
}

export function FileTree({ projectId, files, folders, canEdit, sheet, warning, style, onOpen, onChanged, onClose, onInsert, onHint, open, setOpen }: Props) {
  const tree = useMemo(() => treeOf(files, folders), [files, folders]);
  const [selected, setSelected] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [note, setNote] = useState<{ text: string; error?: boolean } | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [dragged, setDragged] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ anchor: HTMLElement; node: TreeNode } | null>(null);
  const list = useRef<HTMLDivElement | null>(null);
  const press = useRef<Press | null>(null);
  const eatClick = useRef(false);
  const picker = useRef<HTMLInputElement | null>(null);
  const aside = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!note || note.error) return;
    const timer = window.setTimeout(() => setNote(null), NOTE_MS);
    return () => window.clearTimeout(timer);
  }, [note]);

  const rows = useMemo(() => {
    const out: Row[] = [];
    const walk = (nodes: TreeNode[], depth: number) => {
      for (const node of nodes) {
        out.push({ node, depth });
        if (node.folder && open.has(node.path)) walk(node.children, depth + 1);
      }
    };
    walk(tree, 0);
    return out;
  }, [tree, open]);
  const known = useMemo(() => new Set([...files.map((f) => f.path), ...folders]), [files, folders]);

  const expand = (path: string, on = true) =>
    setOpen((now) => {
      const next = new Set(now);
      for (let p = path; p; p = parentOf(p)) if (on || p === path) on ? next.add(p) : next.delete(p);
      return next;
    });

  const act = async (work: () => Promise<string | null>) => {
    try {
      const text = await work();
      await onChanged();
      if (text) setNote({ text });
    } catch (err) {
      setNote({ text: failure(err, 'That did not work'), error: true });
    }
  };
  const refused = (o: Outcome): o is { error: string } => {
    if (o.error !== undefined) setNote({ text: o.error, error: true });
    return o.error !== undefined;
  };

  const move = (node: TreeNode, folder: string) => {
    const o = moved(node.path, folder, node.folder);
    if (refused(o) || o.path === node.path) return;
    if (known.has(o.path)) return setNote({ text: `${o.path} exists`, error: true });
    void act(async () => {
      await (node.folder ? api.renameFolder : api.renameFile)(projectId, node.path, o.path);
      expand(folder);
      setSelected(o.path);
      return null;
    });
  };

  const done = useRef<Draft | null>(null);
  const commit = (name: string | null) => {
    const d = draft;
    if (!d || done.current === d) return;
    done.current = d;
    setDraft(null);
    if (name === null) return;
    if (d.kind === 'rename') {
      if (name.trim() === d.node.name) return;
      const o = renamed(d.node.path, name, d.node.folder);
      if (refused(o)) return;
      if (known.has(o.path)) return setNote({ text: `${o.path} exists`, error: true });
      void act(async () => {
        await (d.node.folder ? api.renameFolder : api.renameFile)(projectId, d.node.path, o.path);
        setSelected(o.path);
        return null;
      });
      return;
    }
    const o = made(d.folder, name, d.kind === 'folder');
    if (refused(o)) return;
    if (known.has(o.path)) return setNote({ text: `${o.path} exists`, error: true });
    void act(async () => {
      await (d.kind === 'folder' ? api.makeFolder : api.createFile)(projectId, o.path);
      expand(parentOf(o.path));
      setSelected(o.path);
      return null;
    });
  };

  const remove = (node: TreeNode) => {
    if (!window.confirm(node.folder ? `Delete ${node.path} and its files?` : `Delete ${node.path}?`)) return;
    void act(async () => {
      await (node.folder ? api.deleteFolder : api.deleteFile)(projectId, node.path);
      return `Deleted ${node.path}`;
    });
  };

  const upload = (list: File[], folder: string | null) => {
    if (!canEdit || !list.length) return;
    const placed = list.map((file) => ({ file, o: dropped(file.name, folder) }));
    const bad = placed.find((p) => p.o.error !== undefined);
    if (bad) return setNote({ text: bad.o.error!, error: true });
    setNote({ text: `Uploading ${list.length === 1 ? placed[0]!.o.path : `${list.length} files`}…` });
    void act(async () => {
      for (const { file, o } of placed) await api.writeFile(projectId, o.path!, file);
      for (const { o } of placed) expand(parentOf(o.path!));
      return `Uploaded ${list.length === 1 ? placed[0]!.o.path : `${list.length} files`}`;
    });
  };

  const target = () => {
    const node = rows.find((r) => r.node.path === selected)?.node;
    return node ? holder(node) : '';
  };
  const startDraft = (kind: 'file' | 'folder') => {
    const folder = target();
    if (folder) expand(folder);
    setDraft({ folder, kind });
  };

  const save = (node: TreeNode) =>
    download(node.folder ? api.zipUrl(projectId, node.path) : api.rawFileUrl(projectId, node.path), node.folder ? `${node.name}.zip` : node.name);

  const insert = (node: TreeNode, at: Point | null) => {
    if (!onInsert) return;
    setSelected(node.path);
    onInsert(node.path, at).catch((err: unknown) => setNote({ text: failure(err, 'That did not work'), error: true }));
  };
  const onSlide = (node: TreeNode) => !!onInsert && canEdit && !node.folder && !!placeable(node.path);
  const slideDrag = (p: Press) => !sheet && !p.touch && onSlide(p.node);
  const offTree = (x: number, y: number) => {
    const r = aside.current?.getBoundingClientRect();
    return !r || x < r.left || x >= r.right || y < r.top || y >= r.bottom;
  };

  const menuItems = (node: TreeNode): MenuEntry[] => {
    const items: MenuEntry[] = [{ label: node.folder ? 'Download as zip' : 'Download', onSelect: () => save(node) }];
    if (!canEdit) return items;
    if (onSlide(node)) items.unshift({ label: 'Insert on Slide', onSelect: () => insert(node, null) }, null);
    if (node.folder)
      items.unshift(
        {
          label: 'New file',
          onSelect: () => {
            expand(node.path);
            setDraft({ folder: node.path, kind: 'file' });
          },
        },
        {
          label: 'New folder',
          onSelect: () => {
            expand(node.path);
            setDraft({ folder: node.path, kind: 'folder' });
          },
        },
        null,
      );
    if (!node.fixed)
      items.push(null, { label: 'Rename', onSelect: () => setDraft({ node, kind: 'rename' }) }, { label: 'Delete', onSelect: () => remove(node) });
    return items;
  };

  const activate = (node: TreeNode) => {
    setSelected(node.path);
    if (node.folder) expand(node.path, !open.has(node.path));
    else onOpen(node.path);
  };

  const dropAt = (x: number, y: number) => {
    const row = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-path]');
    return row && list.current?.contains(row) ? (row.dataset.folder === '1' ? row.dataset.path! : parentOf(row.dataset.path!)) : null;
  };

  const down = (ev: PointerEvent<HTMLElement>, node: TreeNode) => {
    if (ev.button !== 0 || (ev.target as Element).closest('button, input')) return;
    const touch = ev.pointerType === 'touch';
    const p: Press = { node, id: ev.pointerId, x: ev.clientX, y: ev.clientY, top: list.current?.scrollTop ?? 0, touch, timer: 0, on: false, scrolled: false };
    if (touch && canEdit && !node.fixed)
      p.timer = window.setTimeout(() => {
        p.on = true;
        setDragged(node.path);
      }, HOLD_MS);
    press.current = p;
    ev.currentTarget.setPointerCapture(ev.pointerId);
  };
  const moveTo = (ev: PointerEvent<HTMLElement>) => {
    const p = press.current;
    if (!p || p.id !== ev.pointerId) return;
    const dx = ev.clientX - p.x;
    const dy = ev.clientY - p.y;
    if (!p.on) {
      if (Math.hypot(dx, dy) < DRAG_START) return;
      if (p.touch) {
        window.clearTimeout(p.timer);
        p.scrolled = true;
        if (list.current) list.current.scrollTop = p.top - dy;
        return;
      }
      if (!canEdit || p.node.fixed) return;
      p.on = true;
      setDragged(p.node.path);
    }
    setOver(dropAt(ev.clientX, ev.clientY));
    if (slideDrag(p)) onHint?.(p.node.path, offTree(ev.clientX, ev.clientY) ? { x: ev.clientX, y: ev.clientY } : null);
  };
  const up = (ev: PointerEvent<HTMLElement>) => {
    const p = press.current;
    if (!p || p.id !== ev.pointerId) return;
    window.clearTimeout(p.timer);
    press.current = null;
    const folder = p.on ? dropAt(ev.clientX, ev.clientY) : null;
    const slide = p.on && slideDrag(p) && offTree(ev.clientX, ev.clientY);
    eatClick.current = p.on || p.scrolled;
    window.setTimeout(() => (eatClick.current = false));
    setDragged(null);
    setOver(null);
    if (p.on && slideDrag(p)) onHint?.(p.node.path, null);
    if (slide) insert(p.node, { x: ev.clientX, y: ev.clientY });
    else if (p.on && folder !== null) move(p.node, folder);
  };
  const cancel = () => {
    if (press.current?.on && slideDrag(press.current)) onHint?.(press.current.node.path, null);
    if (press.current) window.clearTimeout(press.current.timer);
    press.current = null;
    setDragged(null);
    setOver(null);
  };

  const fromDesktop = (ev: DragEvent) => ev.dataTransfer.types.includes('Files');
  const dragOver = (ev: DragEvent) => {
    if (!canEdit || !fromDesktop(ev)) return;
    ev.preventDefault();
    ev.dataTransfer.dropEffect = 'copy';
    setOver(dropAt(ev.clientX, ev.clientY) ?? '');
  };
  const drop = (ev: DragEvent) => {
    if (!canEdit || !fromDesktop(ev)) return;
    ev.preventDefault();
    const folder = dropAt(ev.clientX, ev.clientY);
    setOver(null);
    upload([...ev.dataTransfer.files], folder || null);
  };

  const key = (ev: KeyboardEvent, node: TreeNode, at: number) => {
    const go = (i: number) => {
      const row = rows[Math.max(0, Math.min(rows.length - 1, i))];
      if (!row) return;
      setSelected(row.node.path);
      list.current?.querySelector<HTMLElement>(`[data-path="${CSS.escape(row.node.path)}"]`)?.focus();
    };
    const handled: Record<string, () => void> = {
      ArrowDown: () => go(at + 1),
      ArrowUp: () => go(at - 1),
      Home: () => go(0),
      End: () => go(rows.length - 1),
      ArrowRight: () => node.folder && expand(node.path),
      ArrowLeft: () => (node.folder && open.has(node.path) ? expand(node.path, false) : go(rows.findIndex((r) => r.node.path === parentOf(node.path)))),
      Enter: () => activate(node),
      F2: () => canEdit && !node.fixed && setDraft({ node, kind: 'rename' }),
      Delete: () => canEdit && !node.fixed && remove(node),
    };
    if (!Object.hasOwn(handled, ev.key)) return;
    ev.preventDefault();
    handled[ev.key]!();
  };

  const nameField = (initial: string, depth: number) => (
    <input
      className="name-field"
      style={{ marginLeft: depth * 14 + 22, width: `calc(100% - ${depth * 14 + 26}px)` }}
      defaultValue={initial}
      aria-label="Name"
      autoFocus
      onFocus={(e) => {
        const dot = e.currentTarget.value.lastIndexOf('.');
        e.currentTarget.setSelectionRange(0, dot > 0 ? dot : e.currentTarget.value.length);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit(e.currentTarget.value);
        else if (e.key === 'Escape') commit(null);
        else return;
        e.preventDefault();
        e.stopPropagation();
      }}
      onBlur={(e) => commit(e.currentTarget.value)}
    />
  );

  const newRowAt = (folder: string, depth: number) =>
    draft && draft.kind !== 'rename' && draft.folder === folder && <div className="draft-row">{nameField('', depth)}</div>;

  const covered = !!dragged && !sheet && rows.some((r) => r.node.path === dragged && onSlide(r.node));

  return (
    <aside
      ref={aside}
      className={`file-tree${sheet ? ' sheet' : ''}`}
      style={menu && style ? { ...style, clipPath: undefined } : style}
      aria-label="Files"
      onDragOver={dragOver}
      onDragLeave={() => setOver(null)}
      onDrop={drop}
    >
      {covered && <div className="frame-cover" onPointerMove={moveTo} onPointerUp={up} onPointerCancel={cancel} />}
      {sheet && (
        <header>
          <strong>Files</strong>
          <button type="button" className="icon" aria-label="Close" title="Close" onClick={onClose}>
            <Icon name="close" />
          </button>
        </header>
      )}
      {canEdit && (
        <div className="tools">
          <button type="button" className="icon" aria-label="New file" title="New file" onClick={() => startDraft('file')}>
            <Icon name="newFile" />
          </button>
          <button type="button" className="icon" aria-label="New folder" title="New folder" onClick={() => startDraft('folder')}>
            <Icon name="newFolder" />
          </button>
          <button type="button" className="icon" aria-label="Upload" title="Upload" onClick={() => picker.current?.click()}>
            <Icon name="upload" />
          </button>
          <input
            ref={picker}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              const chosen = [...(e.target.files ?? [])];
              e.target.value = '';
              upload(chosen, target() || null);
            }}
          />
        </div>
      )}
      <div ref={list} className={`rows${over === '' ? ' over' : ''}`} role="tree" aria-label="Files">
        {newRowAt('', 0)}
        {rows.map(({ node, depth }, i) => (
          <div key={node.path} className="item">
            {draft?.kind === 'rename' && draft.node.path === node.path ? (
              nameField(node.name, depth)
            ) : (
              <div
                role="treeitem"
                className={`row${over === node.path && node.folder ? ' over' : ''}${dragged === node.path ? ' dragged' : ''}`}
                data-path={node.path}
                data-folder={node.folder ? '1' : '0'}
                aria-level={depth + 1}
                aria-expanded={node.folder ? open.has(node.path) : undefined}
                aria-selected={selected === node.path}
                tabIndex={selected === node.path || (!selected && i === 0) ? 0 : -1}
                style={{ paddingLeft: depth * 14 + 4 }}
                title={node.folder ? undefined : `${node.path}, ${Math.max(1, Math.round(node.size / 1024))} KB`}
                onPointerDown={(e) => down(e, node)}
                onPointerMove={moveTo}
                onPointerUp={up}
                onPointerCancel={cancel}
                onClick={() => {
                  if (eatClick.current) eatClick.current = false;
                  else activate(node);
                }}
                onKeyDown={(e) => key(e, node, i)}
              >
                <span className={`twist${node.folder ? '' : ' none'}`}>{node.folder && <Icon name="chevron" />}</span>
                <Icon name={iconOf(node.path, node.folder)} />
                <span className="name">{node.name}</span>
                <button
                  type="button"
                  className="icon more"
                  aria-label={`More for ${node.name}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelected(node.path);
                    setMenu({ anchor: e.currentTarget, node });
                  }}
                >
                  ⋯
                </button>
              </div>
            )}
            {node.folder && open.has(node.path) && newRowAt(node.path, depth + 1)}
          </div>
        ))}
      </div>
      {warning && <p className="warning">{warning}</p>}
      {note && (
        <p className={`note${note.error ? ' error' : ''}`} role={note.error ? 'alert' : 'status'} onClick={() => setNote(null)}>
          {note.text}
        </p>
      )}
      {menu && <div className="menu-cover" />}
      {menu && <Menu anchor={menu.anchor} items={menuItems(menu.node)} label={menu.node.name} onClose={() => setMenu(null)} />}
    </aside>
  );
}
