import { useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { filesPanel, type FilesPanel, type Listing, type MenuEntry, type Point } from '../../../../src/files/panel.ts';
import { api } from '../api.ts';
import { Dialog, Menu, useLatest } from './ui.tsx';

type Place = { left: number; top: number; width: number; height: number; clipPath?: string };

type Props = Listing & {
  projectId: string;
  canEdit: boolean;
  sheet: boolean;
  warning?: string;
  place?: Place;
  open: Set<string>;
  onOpen: (path: string) => void;
  onChanged: () => Promise<Listing | null>;
  onClose: () => void;
  onRenamed: (path: string, to: string, folder: boolean) => void;
  onHistory: (redo: boolean) => void;
  onInsert: (path: string, at: Point | null) => Promise<void>;
  onHint: (path: string, at: Point | null) => void;
};

function download(href: string, name: string) {
  const a = document.createElement('a');
  a.href = href;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
}

export function Files(props: Props) {
  const { files, folders, canEdit, sheet, warning, place } = props;
  const now = useLatest(props);
  const holder = useRef<HTMLDivElement>(null);
  const panel = useRef<FilesPanel | null>(null);
  const [menu, setMenu] = useState<{ anchor: HTMLElement; items: MenuEntry[]; label: string; byKey?: boolean } | null>(null);
  const [question, setQuestion] = useState<{ title: string; act: string; names: string[]; answer: (yes: boolean) => void } | null>(null);
  useLayoutEffect(() => {
    const { projectId, open } = now.current;
    const made = filesPanel(
      {
        framed: true,
        write: (path, body, fresh) => (fresh ? api.createFile : api.writeFile)(projectId, path, body),
        makeFolder: (path) => api.makeFolder(projectId, path),
        async rename(path, to, folder) {
          await (folder ? api.renameFolder : api.renameFile)(projectId, path, to);
          now.current.onRenamed(path, to, folder);
        },
        remove: (path, folder) => (folder ? api.deleteFolder : api.deleteFile)(projectId, path),
        async changed() {
          const listing = await now.current.onChanged();
          if (listing) made.update(listing);
        },
        save(path, folder) {
          const name = path.slice(path.lastIndexOf('/') + 1);
          download(folder ? api.zipUrl(projectId, path) : api.rawFileUrl(projectId, path), folder ? `${name}.zip` : name);
        },
        open: (path) => now.current.onOpen(path),
        close: () => now.current.onClose(),
        insert: (path, at) => now.current.onInsert(path, at),
        hint: (path, at) => now.current.onHint(path, at),
        menu: (anchor, items, label, asked) => setMenu({ anchor, items, label, byKey: asked }),
        ask: (title, act, names) =>
          new Promise((done) =>
            setQuestion({
              title,
              act,
              names,
              answer(yes) {
                flushSync(() => setQuestion(null));
                done(yes);
              },
            }),
          ),
      },
      open,
    );
    panel.current = made;
    const onKey = (ev: KeyboardEvent) => {
      const key = ev.key.toLowerCase();
      const from = ev.target as Element;
      if (!(ev.metaKey || ev.ctrlKey) || ev.altKey || (key !== 'z' && !(key === 'y' && ev.ctrlKey))) return;
      if (from !== document.body && !(made.el.contains(from) && !(from instanceof HTMLInputElement))) return;
      ev.preventDefault();
      now.current.onHistory(key === 'y' || ev.shiftKey);
    };
    document.addEventListener('keydown', onKey);
    holder.current!.append(made.el);
    return () => {
      document.removeEventListener('keydown', onKey);
      made.destroy();
    };
  }, [props.projectId]);
  useLayoutEffect(() => panel.current!.update({ files, folders, canEdit, canInsert: canEdit, sheet, warning }), [props.projectId, files, folders, canEdit, sheet, warning]);
  useLayoutEffect(() => {
    const { style } = panel.current!.el;
    for (const side of ['left', 'top', 'width', 'height'] as const) style[side] = place ? `${place[side]}px` : '';
    style.clipPath = place?.clipPath ?? '';
  });
  return (
    <>
      <div ref={holder} />
      {menu && <div className="menu-cover" />}
      {menu && <Menu anchor={menu.anchor} items={menu.items} label={menu.label} byKey={menu.byKey} onClose={() => setMenu(null)} />}
      {question && (
        <Dialog title={question.title} onClose={() => question.answer(false)}>
          {question.names.length > 0 && (
            <ul className="names">
              {question.names.map((name) => (
                <li key={name}>{name}</li>
              ))}
            </ul>
          )}
          <div className="end">
            <button type="button" className="btn" onClick={() => question.answer(false)}>
              Cancel
            </button>
            <button
              type="button"
              className="btn danger"
              onClick={() => question.answer(true)}
              onKeyDown={(ev) => {
                if (ev.key !== 'Enter') return;
                ev.preventDefault();
                question.answer(false);
              }}
            >
              {question.act}
            </button>
          </div>
        </Dialog>
      )}
    </>
  );
}
