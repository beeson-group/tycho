import type { FigureState } from '../../session/protocol.ts';
import { onlyMoved, type Move } from '../../references.ts';
import type { App, Warning } from '../app.ts';
import { setApp, setServed } from '../commands/origin.ts';
import { refreshHeads } from '../history.ts';
import { mathIn, mathLookup, setContentWithTex } from '../math.ts';
import { media } from '../media/store.ts';
import { movePage } from '../moved.ts';
import { apply, charEdits, edits, shared } from '../merge.ts';
import { mergeTexts } from '../../session/patch.ts';
import { fragmentRoot, parseFragment } from '../model/fragments.ts';
import { detached, isTextElement, pair, pairElement, renderDeck, renderTextElement, unitsWithin, virtualChildren } from '../render.ts';
import { contentRange, decode, elementRange, parseSource, segmentsOf, VOID } from '../source.ts';
import { stateOf } from '../tags.ts';
import { redrawTex as redrawDeckTex } from '../tex/install.ts';
import { headRegion, RAW_TEXT, tokenize } from '../tokens.ts';
import { script } from '../ui/script.ts';
import { caretOf, mapOffset, markOf, moved, putCaret, runsOf, textIn } from './caret.ts';
import type { Host } from './host.ts';

const SEND_WAIT = 4000;

const host: Host = { caretOf, mapOffset, markOf, moved, putCaret, runsOf, textIn, fragmentRoot, parseFragment, refreshHeads, mathIn, mathLookup, setContentWithTex, apply, charEdits, edits, mergeTexts, shared, detached, isTextElement, pair, pairElement, renderDeck, renderTextElement, unitsWithin, virtualChildren, contentRange, decode, elementRange, parseSource, segmentsOf, VOID, media, movePage, onlyMoved, stateOf, headRegion, RAW_TEXT, tokenize };

export type Applied = { reload: boolean; changed: Element[] };

export type Port = {
  text(): string;
  places(): number[];
  copy(): string;
  apply(text: string, places?: readonly number[], moves?: readonly Move[]): Promise<Applied>;
  rebase(): Promise<Applied>;
  onChange(fn: () => void): () => void;
  onReload(fn: (target?: string) => void): () => void;
  offsetOf(el: Element): number | null;
  elementsAt(): Map<number, Element>;
  begin(): void;
  served(on: boolean): void;
  viewOnly(): void;
  managed(on: boolean): void;
  title(text: string | null): void;
  end(): void;
  setStatus(text: string | null, warning?: Warning | null): void;
  onSave(fn: () => Promise<void> | void): void;
  onShow(fn: () => string | null): void;
  redrawTex(): Promise<void>;
  reloadFigure(name: string, hash: string): Promise<boolean>;
  figures(link: FigureLink): void;
};

export type FigureLink = { state(): FigureState | null; token(): string; on(fn: (state: FigureState) => void): void };
let figures: FigureLink | null = null;
export const figureLink = (): FigureLink | null => figures;

export type Engine = Pick<Port, 'text' | 'places' | 'copy' | 'apply' | 'rebase' | 'onChange' | 'onReload'> & { reported(): Promise<void> };

export type Tracked = { clean: boolean; handed: string | null; live(): boolean };

declare global {
  interface Window {
    BeesonEditorSession?: (host: Host, app: App, tracked: Tracked) => Engine;
  }
}

let load: () => Promise<Port | null> = () => Promise.resolve(null);

export const loadEngine = (): Promise<Port | null> => load();

export function install(app: App): Port {
  let active = false;
  let status: string | null = null;
  let warning: Warning | null = null;
  let saver: () => Promise<void> | void = () => {};
  let shown: () => string | null = () => null;
  let engine: Engine | null = null;
  let live = false;
  const tracked: Tracked = { clean: false, handed: null, live: () => live };
  const ready = () => !!app.source && !!app.pairing && !!app.pairing.root;
  const busy = () => !app.history.settled || app.doc.busy;

  app.listen('open', () => {
    if (engine) return;
    tracked.clean = ready();
    tracked.handed = tracked.clean ? app.source!.text : null;
  });
  const changed = (): void => {
    if (engine) return;
    if (active) app.edited();
    tracked.clean = false;
  };
  app.listen('dirty', changed);
  app.listen('history', changed);

  const session = {
    get status() {
      return status;
    },
    get warning() {
      return warning;
    },
    get shown() {
      return shown();
    },
    save: async () => {
      if (engine) await engine.reported();
      else
        while (busy()) {
          await app.history.settle();
          await app.doc.idle();
        }
      return saver();
    },
    sent: async () => {
      let timer = 0;
      const late = new Promise<never>((_, fail) => {
        timer = window.setTimeout(() => fail(new Error('Your last changes are not sent yet. Try again once they are saved')), SEND_WAIT);
      });
      try {
        await Promise.race([session.save(), late]);
      } finally {
        clearTimeout(timer);
      }
    },
  };

  const absent = (): never => {
    throw new Error('the session code is not loaded');
  };

  const port: Port = {
    text: absent,
    places: () => [],
    copy: absent,
    apply: absent,
    rebase: absent,
    onChange: absent,
    onReload: absent,
    elementsAt() {
      const by = new Map<number, Element>();
      const pairing = app.pairing;
      if (!pairing) return by;
      for (const map of [pairing.elements, pairing.inner]) for (const [live, s] of map) if (s.source === app.source && s.open && !by.has(s.open.start) && live.isConnected) by.set(s.open.start, live);
      return by;
    },
    offsetOf(el) {
      const s = app.pairing?.elements.get(el) ?? app.pairing?.inner.get(el);
      return s && s.source === app.source && s.open ? s.open.start : null;
    },
    served: setServed,
    viewOnly() {
      app.readOnly = true;
      app.report();
    },
    managed(on) {
      setApp(on);
      live = on;
    },
    title(text) {
      app.title = text;
      app.report();
    },
    begin() {
      if (active) return;
      active = true;
      app.note = null;
      app.session = session;
      app.emit('session');
      app.report();
    },
    end() {
      document.documentElement.classList.remove('beeson-in-session');
      if (!active) return app.report();
      active = false;
      figures = null;
      app.session = null;
      app.emit('session');
      app.report();
    },
    setStatus(text, told = null) {
      status = text;
      warning = told;
      if (active) app.report();
    },
    onSave(fn) {
      saver = fn;
    },
    onShow(fn) {
      shown = fn;
    },
    redrawTex: () => redrawDeckTex(app),
    reloadFigure: async (name, hash) => (await window.Beeson?.figures?.reload?.(name, hash)) ?? false,
    figures(link) {
      figures = link;
      link.on((state) => {
        window.Beeson?.figures?.compiling?.(state.compiling);
        app.invalidate('selection');
      });
    },
  };

  let loading: Promise<Port | null> | null = null;
  load = () =>
    (loading ??= (typeof window.BeesonEditorSession === 'function' ? Promise.resolve() : script('editor-session.js')).then(
      () => {
        const start = window.BeesonEditorSession;
        if (typeof start !== 'function') return null;
        try {
          const { reported, ...members } = start(host, app, { ...tracked });
          engine = { reported, ...members };
          Object.assign(port, members);
          return port;
        } catch (e) {
          console.error(e);
          return null;
        }
      },
      () => null,
    ));
  return port;
}
