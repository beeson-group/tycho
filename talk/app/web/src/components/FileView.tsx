import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import type { Move } from '../../../../src/references.ts';
import { api, HttpError } from '../api.ts';
import type { Code } from '../codemirror.ts';
import { glyph } from '../../../../src/files/glyphs.ts';
import { kindOf } from '../../../../src/files/tree.ts';
import { sizeOf } from '../tree.ts';
import { failure } from './ui.tsx';

export type Draft = { text: string; version: string; base: string; renames: number };

type Props = {
  projectId: string;
  path: string;
  size: number;
  canEdit: boolean;
  sheet: boolean;
  style?: CSSProperties;
  drafts: Map<string, Draft>;
  renames: readonly Move[];
  onClose: () => void;
  onSaved: () => void;
};

export function FileView({ projectId, path, size, canEdit, sheet, style, drafts, renames, onClose, onSaved }: Props) {
  const kind = kindOf(path);
  const name = path.slice(path.lastIndexOf('/') + 1);
  const url = api.rawFileUrl(projectId, path);
  const host = useRef<HTMLDivElement>(null);
  const code = useRef<Code | null>(null);
  const file = useRef<Draft>({ text: '', version: '', base: '', renames: 0 });
  const [dirty, setDirty] = useState(false);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; error: boolean } | null>(null);

  useEffect(() => {
    if (kind !== 'text') return;
    let live = true;
    setReady(false);
    setNote(null);
    const draft = drafts.get(path);
    setDirty(!!draft);
    const opened = draft ? Promise.resolve(draft) : api.readFile(projectId, path).then(({ text = '', version }) => ({ text, version, base: text, renames: renames.length }));
    const editor = import('../codemirror.ts').then(async (m) => ({ mount: m.mount, language: await m.languageOf(path) }));
    Promise.all([opened, editor]).then(
      ([loaded, { mount, language }]) => {
        if (!live || !host.current) return;
        file.current = { ...loaded };
        code.current = mount(host.current, {
          text: loaded.text,
          language,
          readOnly: !canEdit,
          onChange: (text) => {
            file.current.text = text;
            drafts.set(path, { ...file.current });
            setDirty(true);
          },
        });
        setReady(true);
      },
      (err: unknown) => live && setNote({ text: failure(err, `${path} could not be read`), error: true }),
    );
    return () => {
      live = false;
      code.current?.destroy();
      code.current = null;
    };
  }, [projectId, path, kind, canEdit]);

  useEffect(() => {
    if (kind !== 'pdf' || !host.current) return;
    let live = true;
    const parent = host.current;
    import('../pdf.ts')
      .then(({ pages }) => pages(url, parent, parent.clientWidth - 32, () => live))
      .catch((err: unknown) => live && setNote({ text: failure(err, `${path} could not be read`), error: true }));
    return () => {
      live = false;
      parent.replaceChildren();
    };
  }, [url, kind]);

  const followed = async (): Promise<boolean> => {
    const { base, renames: known } = file.current;
    const count = renames.length;
    if (count === known) return false;
    const [{ rebased }, now] = await Promise.all([import('../rebased.ts'), api.readFile(projectId, path)]);
    const text = rebased(base, now.text ?? '', file.current.text, path, renames.slice(known, count));
    if (text === null) return false;
    Object.assign(file.current, { version: now.version, base: now.text ?? '', renames: count });
    code.current?.set(text);
    return true;
  };

  const save = async () => {
    if (!canEdit || !ready || busy || !drafts.has(path)) return;
    setBusy(true);
    setNote(null);
    try {
      let sent = { ...file.current };
      let known = renames.length;
      await api.writeFile(projectId, path, sent.text, sent.version).catch(async (err: unknown) => {
        if (!(err instanceof HttpError && err.status === 412 && (await followed()))) throw err;
        sent = { ...file.current };
        known = renames.length;
        await api.writeFile(projectId, path, sent.text, sent.version);
      });
      const now = await api.readFile(projectId, path);
      Object.assign(file.current, { version: now.text === sent.text ? now.version : sent.version, base: sent.text, renames: known });
      if (file.current.text === sent.text) {
        drafts.delete(path);
        setDirty(false);
      } else drafts.set(path, { ...file.current });
      setNote({ text: `Saved ${path}`, error: false });
      onSaved();
    } catch (err) {
      const changed = err instanceof HttpError && err.status === 412;
      setNote({
        text: changed
          ? `${path} was changed by someone else since you opened it. Copy your text, open the file again, and redo your change.`
          : failure(err, 'The file could not be saved'),
        error: true,
      });
    } finally {
      setBusy(false);
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 's') {
      e.preventDefault();
      void save();
    }
  };

  return (
    <section className={`file-view ${kind}${sheet ? ' sheet' : ''}`} style={style} aria-label={path} onKeyDown={onKeyDown}>
      <header>
        {sheet && (
          <button type="button" className="icon back" aria-label="Files" title="Files" onClick={onClose} dangerouslySetInnerHTML={{ __html: glyph('back').outerHTML }} />
        )}
        <strong title={path}>{path}</strong>
        {note && (
          <span className={`note${note.error ? ' error' : ''}`} role={note.error ? 'alert' : 'status'}>
            {note.text}
          </span>
        )}
        {kind === 'text' && canEdit && (
          <button type="button" className="btn primary save" disabled={!dirty || !ready || busy} onClick={() => void save()}>
            Save
          </button>
        )}
        {!sheet && (
          <button type="button" className="icon" aria-label="Close" title="Close" onClick={onClose} dangerouslySetInnerHTML={{ __html: glyph('close').outerHTML }} />
        )}
      </header>
      {kind === 'text' && <div className="code" ref={host} />}
      {kind === 'pdf' && <div className="pages" ref={host} />}
      {kind === 'image' && (
        <div className="media">
          <img src={url} alt={name} />
        </div>
      )}
      {kind === 'video' && (
        <div className="media">
          <video src={url} controls playsInline preload="metadata" />
        </div>
      )}
      {kind === 'other' && (
        <div className="media other">
          <strong>{name}</strong>
          <span className="muted">{sizeOf(size)}</span>
          <a className="btn" href={url} download={name}>
            Download
          </a>
        </div>
      )}
    </section>
  );
}
