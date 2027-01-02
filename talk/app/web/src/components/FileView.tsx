import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { api, HttpError } from '../api.ts';
import type { Code } from '../codemirror.ts';
import { keep, type Draft, type Edits } from '../drafts.ts';
import { glyph } from '../../../../src/files/glyphs.ts';
import { kindOf } from '../../../../src/files/tree.ts';
import { sizeOf } from '../tree.ts';
import { failure } from './ui.tsx';

const PAUSE = 1000;

type Props = {
  projectId: string;
  path: string;
  size: number;
  canEdit: boolean;
  sheet: boolean;
  style?: CSSProperties;
  edits: Edits;
  onClose: () => void;
  onSaved: () => void;
};

export function FileView({ projectId, path, size, canEdit, sheet, style, edits, onClose, onSaved }: Props) {
  const { drafts, saves, renames } = edits;
  const kind = kindOf(path);
  const name = path.slice(path.lastIndexOf('/') + 1);
  const url = api.rawFileUrl(projectId, path);
  const host = useRef<HTMLDivElement>(null);
  const code = useRef<Code | null>(null);
  const timer = useRef(0);
  const [dirty, setDirty] = useState(false);
  const [note, setNote] = useState<{ text: string; error: boolean } | null>(null);

  const followed = async (draft: Draft): Promise<boolean> => {
    const count = renames.length;
    const [{ rebased }, now] = await Promise.all([import('../rebased.ts'), api.readFile(projectId, path)]);
    const theirs = now.text ?? '';
    const text = draft.sent.has(theirs) ? draft.text : rebased(draft.base, theirs, draft.text, path, renames.slice(draft.renames, count));
    if (text === null) return false;
    Object.assign(draft, { text, version: now.version, base: theirs, renames: count });
    code.current?.set(text);
    return true;
  };

  const write = async () => {
    const draft = drafts.get(path);
    if (!draft) return;
    try {
      let sent = draft.text;
      let known = renames.length;
      draft.sent.add(sent);
      await api.writeFile(projectId, path, sent, draft.version).catch(async (err: unknown) => {
        if (!(err instanceof HttpError && err.status === 412 && (await followed(draft)))) throw err;
        sent = draft.text;
        known = renames.length;
        await api.writeFile(projectId, path, sent, draft.version);
      });
      const now = await api.readFile(projectId, path);
      Object.assign(draft, { version: now.text === sent ? now.version : draft.version, base: sent, renames: known });
      draft.sent.clear();
      if (draft.text === sent) {
        keep(edits, path, null);
        setDirty(false);
      }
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
    }
  };

  const save = (): Promise<void> => {
    window.clearTimeout(timer.current);
    const saved = (saves.get(path) ?? Promise.resolve()).then(write);
    saves.set(path, saved);
    return saved;
  };

  useEffect(() => {
    if (kind !== 'text') return;
    let live = true;
    setNote(null);
    setDirty(drafts.has(path));
    const opened = save().then(async (): Promise<Draft> => {
      const draft = drafts.get(path);
      if (draft) return draft;
      const count = renames.length;
      const { text = '', version } = await api.readFile(projectId, path);
      return { text, version, base: text, renames: count, sent: new Set() };
    });
    const editor = import('../codemirror.ts').then(async (m) => ({ mount: m.mount, language: await m.languageOf(path) }));
    Promise.all([opened, editor]).then(
      ([draft, { mount, language }]) => {
        if (!live || !host.current) return;
        code.current = mount(host.current, {
          text: draft.text,
          language,
          readOnly: !canEdit,
          onChange: (text) => {
            draft.text = text;
            keep(edits, path, draft);
            setDirty(true);
            window.clearTimeout(timer.current);
            timer.current = window.setTimeout(save, PAUSE);
          },
        });
      },
      (err: unknown) => live && setNote({ text: failure(err, `${path} could not be read`), error: true }),
    );
    document.addEventListener('visibilitychange', save);
    window.addEventListener('pagehide', save);
    return () => {
      live = false;
      document.removeEventListener('visibilitychange', save);
      window.removeEventListener('pagehide', save);
      void save();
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
          <button type="button" className="icon back" aria-label="File Tree" title="File Tree" onClick={onClose} dangerouslySetInnerHTML={{ __html: glyph('back').outerHTML }} />
        )}
        <strong title={path}>{path}</strong>
        {note && (
          <span className={`note${note.error ? ' error' : ''}`} role={note.error ? 'alert' : 'status'}>
            {note.text}
          </span>
        )}
        {kind === 'text' && canEdit && (
          <button type="button" className="btn primary save" disabled={!dirty} onClick={() => void save()}>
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
