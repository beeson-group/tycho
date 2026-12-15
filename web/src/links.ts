import { encodeLink, identifier, validateObject, write, type TychoObject } from './objects.js';
import type { TychoViewerElement } from './runtime/element.js';

export const OBSERVER = 'https://tycho.observer/';
export const LINK_LIMIT = 1800;
export const FORM = 'https://github.com/beeson-group/tycho/issues/new?template=contribute-object.yml';
export const FORM_LIMIT = 6000;

/** The options of {@link show}. */
export interface ShowOptions {
  /** The address of tycho.observer whose object tool is opened, by default `https://tycho.observer/`. */
  observer?: string;
  /** The browsing context in which the object tool is opened, as the target of `window.open`, by default `_blank`. With null, nothing is opened or saved. */
  target?: string | null;
}

/** The files of a contribution, the link of the filled form, and the file to drag into the form, if one is needed. */
export interface Contribution {
  files: File[];
  link: string;
  attach: File | null;
}

function checked(objects: readonly TychoObject[]): void {
  if (objects.length === 0) throw new Error('the list of objects is empty, and at least one object is needed');
  for (const object of objects) validateObject(object);
}

const pageOf = (observer: string): string => `${observer.replace(/\/+$/, '')}/o/`;

export function save(blob: Blob, name: string): void {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

/**
 * The link of `objects` on the object tool of tycho.observer, `<observer>o/#tyo=...`, which is opened with `window.open` in `options.target`. The objects are written into
 * the fragment of the link with {@link encodeLink}. A link longer than 1,800 characters is not built. The objects are then saved as the download
 * `<identifier>.tyo`, where the identifier is that of the first object, and the object tool `<observer>o/` is returned and opened without them, for the file to be
 * dropped on it. A caller can thus tell from a returned link without `#tyo=` that the file was saved. It throws a TychoError on an invalid object, and an Error on an empty
 * list.
 */
export async function show(objects: readonly TychoObject[], options: ShowOptions = {}): Promise<string> {
  checked(objects);
  const target = options.target === undefined ? '_blank' : options.target;
  const page = pageOf(options.observer ?? OBSERVER);
  let link = page + (await encodeLink(objects));
  if (link.length > LINK_LIMIT) {
    link = page;
    if (target !== null) save(write(objects), `${identifier(objects[0]!)}.tyo`);
  }
  if (target !== null) window.open(link, target);
  return link;
}

const refersToArrays = (value: unknown): boolean =>
  value !== null && typeof value === 'object' && ('sha256' in value || Object.values(value).some(refersToArrays));

/**
 * The files of a contribution of `objects` to the catalog, and the link of the new-issue form of `beeson-group/tycho` filled with them. The files are the
 * `.tyo` file `<identifier>.tyo`, where the identifier is that of the first object, and a PNG of `viewer` as it is shown, when a viewer is given. The link
 * carries the `.tyo` text in the field Object up to 6,000 characters. Above this limit, the field is left empty, and the `.tyo` file is copied to
 * `<identifier>.json`, a type that GitHub accepts as an attachment. This file is returned as `attach`, to be dragged into the field Files of the form. Nothing
 * is opened or saved, hence a page offers the files and the link to the author, e.g. as a download and a button.
 *
 * Objects that refer to arrays are refused, since the runtime does not write a data container. They are contributed from Python with `pytycho.contribute`.
 */
export async function contribute(objects: readonly TychoObject[], viewer?: TychoViewerElement): Promise<Contribution> {
  checked(objects);
  if (objects.some((o) => refersToArrays([o.recipe, o.parameters, o.samples]))) {
    throw new Error('the objects refer to arrays, which the runtime does not write. Contribute them with pytycho.contribute in Python');
  }
  const stem = identifier(objects[0]!);
  const text = await write(objects).text();
  const tyo = new File([text], `${stem}.tyo`, { type: 'application/json' });
  const base = `${FORM}&title=${encodeURIComponent(`Object ${stem}`)}`;
  const filled = `${base}&object=${encodeURIComponent(text.slice(0, -1))}`;
  const fits = filled.length <= FORM_LIMIT;
  const attach = fits ? null : new File([text], `${stem}.json`, { type: 'application/json' });
  const files = attach === null ? [tyo] : [tyo, attach];
  if (viewer !== undefined) files.push(new File([await viewer.exportImage()], `${stem}.png`, { type: 'image/png' }));
  return { files, link: fits ? filled : base, attach };
}
