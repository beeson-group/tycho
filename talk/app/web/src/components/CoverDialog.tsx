import { useEffect, useReducer, useRef, useState } from 'react';
import { api, type Covers, type Project } from '../api.ts';
import { Dialog, failure, useLatest, useMode } from './ui.tsx';

const AGAIN_MS = 1000;
const BATCH = 24;
const PHONE = matchMedia('(max-width: 599.98px), (max-height: 599.98px) and (pointer: coarse)');
const frugal = () => PHONE.matches || !!(navigator as { connection?: { saveData?: boolean } }).connection?.saveData;

type Mode = ReturnType<typeof useMode>;
type Asked = Covers & { id: string; mode: Mode };

const pictureOf = ({ id, mode }: Asked, { at, old }: Covers['slides'][number]) => {
  const shown = old === undefined ? at : old;
  return shown ? `/api/projects/${encodeURIComponent(id)}/thumb?slide=${shown}&mode=${mode}` : null;
};

export function useCovers(id: string | null, open: boolean, onError: (text: string) => void) {
  const mode = useMode();
  const [asked, setAsked] = useState<Asked | null>(null);
  const [round, again] = useReducer((n: number) => n + 1, 0);
  const images = useRef(new Map<string, HTMLImageElement>());
  const fail = useLatest(onError);
  const covers = asked?.id === id ? asked : null;

  useEffect(() => {
    if (!id || (!open && frugal())) return;
    let gone = false;
    let timer: number | undefined;
    api.slides(id, mode).then(
      (found) => {
        if (gone) return;
        setAsked({ ...found, id, mode });
        if (open && found.slides.some((slide) => slide.old !== undefined)) timer = window.setTimeout(again, AGAIN_MS);
      },
      (err) => !gone && open && fail.current(failure(err, 'The slides could not be loaded')),
    );
    return () => {
      gone = true;
      window.clearTimeout(timer);
    };
  }, [id, mode, open, round]);

  useEffect(() => {
    if (!covers || frugal()) return;
    let gone = false;
    const urls = [...new Set(covers.slides.flatMap((slide) => pictureOf(covers, slide) ?? []))].filter((url) => !images.current.has(url));
    const load = (url: string) =>
      new Promise((done) => {
        const image = new Image();
        image.onload = image.onerror = done;
        image.src = url;
        images.current.set(url, image);
      });
    void (async () => {
      for (let i = 0; i < urls.length && !gone; i += BATCH) await Promise.all(urls.slice(i, i + BATCH).map(load));
    })();
    return () => {
      gone = true;
    };
  }, [covers]);

  useEffect(() => () => images.current.clear(), [id]);

  return { covers, again };
}

type Props = { project: Project; covers: Asked | null; again: () => void; onSet: () => void; onError: (text: string) => void; onClose: () => void };

export function CoverDialog({ project, covers, again, onSet, onError, onClose }: Props) {
  const set = async (slide: number) => {
    onClose();
    try {
      await api.setCover(project.id, slide);
      onSet();
    } catch (err) {
      onError(failure(err, 'The cover could not be set'));
    }
  };
  return (
    <Dialog title={`Cover of ${project.title}`} size="covers-dialog" onClose={onClose}>
      <div className="covers">
        {covers?.slides.map((slide, i) => {
          const picture = pictureOf(covers, slide);
          return (
            <button key={i} type="button" aria-pressed={i + 1 === covers.cover} onClick={() => void set(i + 1)}>
              <span className="slide">{picture && <img src={picture} alt="" loading="lazy" onError={again} />}</span>
              {i + 1}
            </button>
          );
        })}
      </div>
    </Dialog>
  );
}
