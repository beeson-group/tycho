import { encodeLink, read, write, type TychoObject } from '../objects.js';

const MESSAGE = 'tycho-pick';
const POLL_MS = 300;

/** The request of a tool to the catalog, read with {@link pickRequest} from the address `?pick=<role>&tool=<tool>` of the catalog. */
export interface PickRequest {
  role: string;
  tool: string | null;
}

/** The options of {@link pickFromCatalog}. */
export interface PickOptions {
  /** The address of the catalog, relative to the page, by default `../catalog/`. */
  catalog?: string;
  /** The folder of the tool to which the Object is sent when the catalog is opened without an opener, by default the last folder of the address of the page. */
  tool?: string;
}

const folderOf = (url: URL): string | null => url.pathname.split('/').slice(0, -1).filter(Boolean).at(-1) ?? null;

/**
 * Opens the catalog in a new window in its pick mode, at `<catalog>?pick=<role>&tool=<tool>`, and resolves with the Object that the person picks there, or
 * with null when the window is closed first. The Object is sent back from the catalog with {@link returnPick}. When the window cannot be opened, the catalog
 * is opened in place of the page, null is resolved, and the Object is later sent to the tool in the address `../<tool>/?role=<role>#tyo=...`.
 */
export function pickFromCatalog(role: string, options: PickOptions = {}): Promise<TychoObject | null> {
  const url = new URL(options.catalog ?? '../catalog/', location.href);
  url.searchParams.set('pick', role);
  const tool = options.tool ?? folderOf(new URL(location.href));
  if (tool !== null) url.searchParams.set('tool', tool);
  const opened = window.open(url.href, '_blank');
  if (opened === null) {
    location.assign(url.href);
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const settle = (object: TychoObject | null) => {
      window.removeEventListener('message', receive);
      clearInterval(poll);
      resolve(object);
    };
    const receive = (event: MessageEvent) => {
      const data = event.data as { type?: unknown; role?: unknown; tyo?: unknown } | null;
      if (event.origin !== location.origin || event.source !== opened || data?.type !== MESSAGE || data.role !== role || typeof data.tyo !== 'string') return;
      read(data.tyo).then(
        (objects) => settle(objects[0] ?? null),
        () => settle(null),
      );
    };
    window.addEventListener('message', receive);
    const poll = setInterval(() => {
      if (opened.closed) settle(null);
    }, POLL_MS);
  });
}

const FOLDER_OR_ROLE = /^[a-z0-9-]+$/;

/** The request of a tool while the catalog is in its pick mode, i.e. with `?pick=<role>` in its address, and null otherwise. A role and a tool are
 * accepted only when they are made of lowercase letters, digits, and hyphens. */
export function pickRequest(address: string = location.href): PickRequest | null {
  const params = new URL(address).searchParams;
  const role = params.get('pick');
  const tool = params.get('tool');
  if (role === null || !FOLDER_OR_ROLE.test(role)) return null;
  return { role, tool: tool !== null && FOLDER_OR_ROLE.test(tool) ? tool : null };
}

function sameOriginOpener(): Window | null {
  const opener = window.opener as Window | null;
  if (opener === null || opener.closed) return null;
  try {
    return opener.location.origin === location.origin ? opener : null;
  } catch {
    return null;
  }
}

/**
 * Sends `object`, picked in the catalog, to the tool of `request`, after it is checked with {@link validateObject}. The Object is posted to the window from
 * which the catalog was opened, restricted to the same origin, and the window of the catalog is closed. Without such an opener, the catalog page is left for
 * the tool at `../<tool>/?role=<role>#tyo=...`.
 */
export async function returnPick(object: TychoObject, request: PickRequest | null = pickRequest()): Promise<void> {
  if (request === null) throw new Error('the catalog was not opened in its pick mode, i.e. without ?pick=<role> in its address');
  const tyo = await write([object]).text();
  const opener = sameOriginOpener();
  if (opener !== null) {
    opener.postMessage({ type: MESSAGE, role: request.role, tyo }, location.origin);
    window.close();
    return;
  }
  if (request.tool === null) throw new Error('the catalog was opened without ?tool=<tool>, hence the object cannot be sent to its tool');
  const back = new URL(`../${encodeURIComponent(request.tool)}/`, location.href);
  back.searchParams.set('role', request.role);
  location.assign(back.href + (await encodeLink([object])));
}
