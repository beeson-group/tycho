import { encodeLink, read, write, type TychoObject } from '../objects.js';
import { session } from './session.js';

const MESSAGE = 'tycho-pick';
const POLL_MS = 300;

/**
 * A member of the catalog, named by its system, family, libration point, branch, and member, as in `catalog/catalog.js` of tycho.observer. `point` is the
 * number of the libration point and `branch` is the id of the branch, each null for a family without one. `member` is the index of the member among the
 * displayed members of its branch.
 */
export interface CatalogRef {
  system: string;
  family: string;
  point: number | null;
  branch: string | null;
  member: number;
}

/** The request of a tool to the catalog, read with {@link pickRequest} from the address `?pick=<role>&tool=<tool>` of the catalog. `ref` gives the parts
 * of the member on which the catalog is opened. */
export interface PickRequest {
  role: string;
  tool: string | null;
  ref: Partial<CatalogRef>;
}

/** The options of {@link pickFromCatalog}. */
export interface PickOptions {
  /** The address of the catalog, relative to the page, by default `../catalog/`. */
  catalog?: string;
  /** The folder of the tool to which the Object is sent when the catalog is opened without an opener, by default the last folder of the address of the page. */
  tool?: string;
  /** The member, or the parts of it, on which the catalog is opened. */
  ref?: Partial<CatalogRef>;
}

const folderOf = (url: URL): string | null => url.pathname.split('/').slice(0, -1).filter(Boolean).at(-1) ?? null;

const FOLDER_OR_ROLE = /^[a-z0-9-]+$/;
const BRANCH = /^[A-Za-z0-9:]+$/;
const REF_KEYS = ['system', 'family', 'point', 'branch', 'member'] as const;
const MESSAGE_KEYS = new Set(['type', 'role', 'tyo', 'ref']);

const pointOf = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 1 && (value as number) <= 5;
const memberOf = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0;
const named = (value: unknown, pattern: RegExp): value is string => typeof value === 'string' && value.length <= 64 && pattern.test(value);

const sent = new WeakMap<TychoObject, CatalogRef>();

function wholeRef(value: unknown): CatalogRef | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const ref = value as Record<string, unknown>;
  if (Object.keys(ref).some((key) => !(REF_KEYS as readonly string[]).includes(key))) return null;
  const { system, family, point, branch, member } = ref;
  if (!named(system, FOLDER_OR_ROLE) || !named(family, FOLDER_OR_ROLE) || !memberOf(member)) return null;
  if (point !== null && !pointOf(point)) return null;
  if (branch !== null && !named(branch, BRANCH)) return null;
  return { system, family, point, branch, member };
}

/** The parts of a member of the catalog in the address `address`, i.e. its keys `system`, `family`, `point`, `branch`, and `member`. A part that is
 * missing or malformed is left out. */
export function catalogRef(address: string = location.href): Partial<CatalogRef> {
  const params = new URL(address).searchParams;
  const ref: Partial<CatalogRef> = {};
  const system = params.get('system');
  const family = params.get('family');
  const branch = params.get('branch');
  const point = Number(params.get('point') ?? NaN);
  const member = params.get('member');
  if (named(system, FOLDER_OR_ROLE)) ref.system = system;
  if (named(family, FOLDER_OR_ROLE)) ref.family = family;
  if (pointOf(point)) ref.point = point;
  if (named(branch, BRANCH)) ref.branch = branch;
  if (member !== null && /^\d{1,9}$/.test(member)) ref.member = Number(member);
  return ref;
}

function setRef(url: URL, ref: Partial<CatalogRef>): void {
  for (const key of REF_KEYS) {
    const value = ref[key];
    if (value !== null && value !== undefined) url.searchParams.set(key, String(value));
  }
}

/** The member of the catalog that was sent with `object` to {@link pickFromCatalog}, and null for any other Object. */
export function pickedRef(object: TychoObject): CatalogRef | null {
  return sent.get(object) ?? null;
}

/**
 * Opens the catalog in a new window in its pick mode, at `<catalog>?pick=<role>&tool=<tool>` with the parts of `options.ref`, and resolves with the Object
 * that the person picks there, or with null when the window is closed first. The member of the catalog that the Object is can be read with
 * {@link pickedRef}. The Object is sent back from the catalog with {@link returnPick}. A message is accepted only from the window that was opened, from the
 * origin of the catalog, and in the shape given by {@link returnPick}. When the window cannot be opened, the catalog is opened in place of the page, null is
 * resolved, and the Object is later sent to the tool in the address `../<tool>/?role=<role>&<parts of the member>#tyo=...`.
 */
export function pickFromCatalog(role: string, options: PickOptions = {}): Promise<TychoObject | null> {
  const url = new URL(options.catalog ?? '../catalog/', location.href);
  url.searchParams.set('pick', role);
  const tool = options.tool ?? folderOf(new URL(location.href));
  if (tool !== null) url.searchParams.set('tool', tool);
  setRef(url, options.ref ?? {});
  const opened = window.open(url.href, '_blank');
  if (opened === null) {
    session.navigate(url.href);
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const settle = (object: TychoObject | null) => {
      window.removeEventListener('message', receive);
      clearInterval(poll);
      resolve(object);
    };
    const receive = (event: MessageEvent) => {
      if (event.origin !== url.origin || event.source !== opened) return;
      const data = event.data as Record<string, unknown> | null;
      if (typeof data !== 'object' || data === null || Object.keys(data).some((key) => !MESSAGE_KEYS.has(key))) return;
      if (data.type !== MESSAGE || data.role !== role || typeof data.tyo !== 'string') return;
      const ref = data.ref === undefined ? null : wholeRef(data.ref);
      if (data.ref !== undefined && ref === null) return;
      read(data.tyo).then(
        (objects) => {
          if (objects.length !== 1) return;
          if (ref !== null) sent.set(objects[0]!, ref);
          settle(objects[0]!);
        },
        () => {},
      );
    };
    window.addEventListener('message', receive);
    let wasClosed = false;
    const poll = setInterval(() => {
      if (wasClosed) settle(null);
      wasClosed = opened.closed;
    }, POLL_MS);
  });
}

/** The request of a tool while the catalog is in its pick mode, i.e. with `?pick=<role>` in its address, and null otherwise. A role and a tool are
 * accepted only when they are made of lowercase letters, digits, and hyphens. The parts of a member in the address are read with {@link catalogRef}. */
export function pickRequest(address: string = location.href): PickRequest | null {
  const params = new URL(address).searchParams;
  const role = params.get('pick');
  const tool = params.get('tool');
  if (role === null || !FOLDER_OR_ROLE.test(role)) return null;
  return { role, tool: tool !== null && FOLDER_OR_ROLE.test(tool) ? tool : null, ref: catalogRef(address) };
}

function liveOpener(): Window | null {
  const opener = window.opener as Window | null;
  return opener === null || opener.closed ? null : opener;
}

function sameOrigin(opener: Window): boolean {
  try {
    return opener.location.origin === location.origin;
  } catch {
    return false;
  }
}

/**
 * Sends `object`, picked in the catalog as the member `ref`, to the tool of `request`. The Object and `ref` are posted to the window from which the catalog
 * was opened, and the window of the catalog is closed. Both are public data of the catalog, hence they are posted to an opener of any origin, e.g. to a tool
 * saved as HTML, where their origin and their shape are checked by {@link pickFromCatalog}. Without an opener, the catalog page is left for the tool at
 * `../<tool>/?role=<role>&<parts of the member>#tyo=...`.
 */
export async function returnPick(object: TychoObject, request: PickRequest | null = pickRequest(), ref: CatalogRef | null = null): Promise<void> {
  if (request === null) throw new Error('the catalog was not opened in its pick mode, i.e. without ?pick=<role> in its address');
  const tyo = await write([object]).text();
  const opener = liveOpener();
  if (opener !== null) {
    opener.postMessage({ type: MESSAGE, role: request.role, tyo, ...(ref && { ref }) }, sameOrigin(opener) ? location.origin : '*');
    window.close();
    return;
  }
  if (request.tool === null) throw new Error('the catalog was opened without ?tool=<tool>, hence the object cannot be sent to its tool');
  const back = new URL(`../${encodeURIComponent(request.tool)}/`, location.href);
  back.searchParams.set('role', request.role);
  setRef(back, ref ?? {});
  session.navigate(back.href + (await encodeLink([object])));
}
