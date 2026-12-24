import { useLayoutEffect, useRef, useState } from 'react';
import { filesPanel, type FilesPanel, type Listing, type MenuEntry, type Point } from '../../../../src/files/panel.ts';
import { api } from '../api.ts';
import { Menu, useLatest } from './ui.tsx';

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
  const [menu, setMenu] = useState<{ anchor: HTMLElement; items: MenuEntry[]; label: string } | null>(null);
  useLayoutEffect(() => {
    const { projectId, open } = now.current;
    const made = filesPanel(
      {
        framed: true,
        write: (path, body, fresh) => (fresh ? api.createFile(projectId, path) : api.writeFile(projectId, path, body)),
        makeFolder: (path) => api.makeFolder(projectId, path),
        rename: (path, to, folder) => (folder ? api.renameFolder : api.renameFile)(projectId, path, to),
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
        menu: (anchor, items, label) => setMenu({ anchor, items, label }),
      },
      open,
    );
    panel.current = made;
    holder.current!.append(made.el);
    return () => made.destroy();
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
      {menu && <Menu anchor={menu.anchor} items={menu.items} label={menu.label} onClose={() => setMenu(null)} />}
    </>
  );
}
