import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { api, type Covers, type Project } from '../api.ts';
import { Dialog, failure, useLatest, useMode } from './ui.tsx';

const AGAIN_MS = 1000;
const BATCH = 24;
const PHONE = matchMedia('(max-width: 599.98px), (max-height: 599.98px) and (pointer: coarse)');
const frugal = () => PHONE.matches || !!(navigator as { connection?: { saveData?: boolean } }).connection?.saveData;

type Mode = ReturnType<typeof useMode>;
type Slide = Covers['slides'][number];
type Asked = { id: string; mode: Mode; cover: string | undefined; slides: Slide[] };

const inPlace = (shown: Slide[], next: Slide[]): Slide[] => {
  const found = new Map(next.map((slide) => [slide.slide, slide]));
  const known = new Set(shown.map(({ slide }) => slide));
  return shown.map((slide, i) => found.get(slide.slide) ?? (next.length === shown.length && !known.has(next[i].slide) ? next[i] : slide));
};

const pictureOf = ({ id, mode }: Asked, { at, old }: Slide) => {
  const shown = old === undefined ? at : old;
  return shown ? `/api/projects/${encodeURIComponent(id)}/thumb?slide=${shown}&mode=${mode}` : null;
};

export function useCovers(id: string | null, open: boolean, onError: (text: string) => void) {
  const mode = useMode();
  const [asked, setAsked] = useState<Asked | null>(null);
  const [round, again] = useReducer((n: number) => n + 1, 0);
  const images = useRef(new Map<string, HTMLImageElement>());
  const timer = useRef<number>(undefined);
  const told = useRef(false);
  const fail = useLatest(onError);
  const covers = asked?.id === id ? asked : null;
  const later = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(again, AGAIN_MS);
  }, []);

  useEffect(() => {
    told.current = false;
  }, [id, open]);

  useEffect(() => {
    if (!id || (!open && frugal())) return;
    let gone = false;
    api.slides(id, mode).then(
      ({ cover, slides }) => {
        if (gone) return;
        setAsked((now) => ({ id, mode, cover: slides[cover - 1]?.slide, slides: now?.id === id ? inPlace(now.slides, slides) : slides }));
        if (open && slides.some((slide) => slide.old !== undefined)) later();
      },
      (err) => {
        if (gone || !open) return;
        if (!told.current) fail.current(failure(err, 'The slides could not be loaded'));
        told.current = true;
        later();
      },
    );
    return () => {
      gone = true;
      window.clearTimeout(timer.current);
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

  useEffect(
    () => () => {
      images.current.clear();
      setAsked(null);
    },
    [id],
  );

  return { covers, later };
}

type Props = { project: Project; covers: Asked | null; later: () => void; onSet: () => void; onError: (text: string) => void; onClose: () => void };

export function CoverDialog({ project, covers, later, onSet, onError, onClose }: Props) {
  const tiles = useRef<HTMLDivElement>(null);
  useEffect(() => {
    for (const image of tiles.current!.querySelectorAll('img')) if (image.complete && !image.naturalWidth) image.setAttribute('src', image.src);
  }, [covers]);
  const set = async (slide: string) => {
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
      <div className="covers" ref={tiles}>
        {covers?.slides.map((slide, i) => {
          const picture = pictureOf(covers, slide);
          return (
            <button key={i} type="button" aria-pressed={slide.slide === covers.cover} onClick={() => void set(slide.slide)}>
              <span className="slide">{picture && <img src={picture} alt="" loading="lazy" onError={later} />}</span>
              {i + 1}
            </button>
          );
        })}
      </div>
    </Dialog>
  );
}
