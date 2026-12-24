import { CLOSE, FOLDER, nameOf, NAMES, OPEN, type Kind } from './embedded.ts';

type Viewer = HTMLElement & { load(scene: string, data: Uint8Array): Promise<void> };
type Named = { kind: Kind; hash: string };

const AT_ONCE = 2;
const kept = new Map<string, { kind: Kind; bytes: Uint8Array }>();
const coming = new Map<string, Promise<Uint8Array>>();
const served = new WeakSet<Element>();
const failures = new WeakMap<Element, number>();
let running = 0;

const SCRIPT = ':scope > script[data-tycho-file]';

function namesOf(viewer: Element): Partial<Record<Kind, string>> {
  const out: Partial<Record<Kind, string>> = {};
  for (const script of viewer.querySelectorAll(SCRIPT)) {
    const [kind, hash] = (script.getAttribute('data-tycho-file') ?? '').split(':');
    if (kind === 'scene' || kind === 'data') out[kind] = hash;
  }
  return out;
}

function bytesOf({ kind, hash }: Named): Promise<Uint8Array> {
  let file = coming.get(hash);
  if (!file) {
    file = fetch(new URL(`${FOLDER}/${hash}`, document.baseURI)).then(async (r) => {
      if (!r.ok) throw new Error(`it was answered with HTTP ${r.status}`);
      const bytes = new Uint8Array(await r.arrayBuffer());
      kept.set(hash, { kind, bytes });
      return bytes;
    });
    file.catch(() => coming.delete(hash));
    coming.set(hash, file);
  }
  return file;
}

async function serve(viewer: Viewer): Promise<void> {
  const { scene, data } = namesOf(viewer);
  if (!scene || !data) return;
  try {
    const [document, container] = await Promise.all([bytesOf({ kind: 'scene', hash: scene }), bytesOf({ kind: 'data', hash: data })]);
    if (viewer.isConnected) await viewer.load(new TextDecoder().decode(document), container);
    else served.delete(viewer);
  } catch (error) {
    served.delete(viewer);
    failures.set(viewer, (failures.get(viewer) ?? 0) + 1);
    console.warn(`beeson: a scene is not displayed, since ${(error as Error).message}`);
  }
}

export function serveScenes(slide: () => Element | null | undefined): void {
  if (!window.customElements?.get('tycho-viewer')) {
    if (document.querySelector('tycho-viewer > script[data-tycho-file]')) void window.customElements?.whenDefined('tycho-viewer').then(() => serveScenes(slide));
    return;
  }
  while (running < AT_ONCE) {
    const waiting = [...document.querySelectorAll<Viewer>('tycho-viewer:has(> script[data-tycho-file])')].filter((v) => !served.has(v) && (failures.get(v) ?? 0) < 3);
    const next = waiting.find((v) => slide()?.contains(v)) ?? (document.readyState === 'complete' ? waiting[0] : undefined);
    if (!next) return;
    served.add(next);
    running++;
    void serve(next).finally(() => {
      running--;
      serveScenes(slide);
    });
  }
}

function encoded(bytes: Uint8Array): string {
  let binary = '';
  for (let at = 0; at < bytes.length; at += 32768) binary += String.fromCharCode(...bytes.subarray(at, at + 32768));
  return btoa(binary);
}

const embedded = (kind: Kind, bytes: Uint8Array): string => `${OPEN(kind)}${encoded(bytes)}${CLOSE}`;

export const scenes = {
  full: (text: string): string => text.replace(NAMES, (name, kind: Kind, hash: string) => (kept.has(hash) ? embedded(kind, kept.get(hash)!.bytes) : name)),
  short(text: string): string {
    if (!text.includes(OPEN('data'))) return text;
    let out = text;
    for (const [hash, { kind, bytes }] of kept) out = out.split(embedded(kind, bytes)).join(nameOf(kind, hash));
    return out;
  },
  async fetched(text: string): Promise<string> {
    await Promise.all([...text.matchAll(NAMES)].map(([, kind, hash]) => bytesOf({ kind: kind as Kind, hash })));
    return scenes.full(text);
  },
};
