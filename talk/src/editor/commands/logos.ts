import { DEFAULT_LOGOS, LOGO_LABELS, ROLE_FOLDERS } from '../../layout.mjs';
import { opens } from '../../image-file.ts';
import { stripMediaBust } from '../../media-bust.ts';
import type { App } from '../app.ts';
import { chooseFiles, taken } from '../media/actions.ts';
import { isPdf, kindOf, media } from '../media/store.ts';
import { currentMode, Dialog } from '../ui/dialog.ts';
import { button, injectStyle, make, wire } from '../ui/dom.ts';
import { themeUrl } from '../ui/script.ts';

type Name = keyof typeof LOGO_LABELS;
type Choice = { none: true } | { file: string | null };

const DEFAULT = ':default';
const NONE = ':none';
const LOGOS: { name: Name; label: string }[] = [
  { name: 'lockup', label: LOGO_LABELS.lockup },
  { name: 'logo', label: LOGO_LABELS.logo },
];

const CSS = `
dialog.beeson-edit-logos .logos { display: grid; gap: 16px; margin: 6px 0 0; }
dialog.beeson-edit-logos .logos > div { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 6px 8px; }
dialog.beeson-edit-logos .refusal { height: 2lh; margin: 0; overflow: auto; color: var(--ed-error); }
dialog.beeson-edit-logos .logos label { grid-column: 1 / -1; font-weight: 500; }
dialog.beeson-edit-logos .shown { grid-column: 1 / -1; height: 72px; border: 1px solid var(--ed-control-line); border-radius: 6px; background: var(--deck) center / contain no-repeat content-box border-box; padding: 11px 16px; box-sizing: border-box; }
dialog.beeson-edit-logos :is(select, .logos button) { box-sizing: border-box; min-width: 0; height: 28px; padding: 0 9px; border: 0; border-radius: 6px; background: var(--ed-control); box-shadow: inset 0 0 0 1px var(--ed-control-line); color: var(--ed-text); font: inherit; text-overflow: ellipsis; }
@media (pointer: coarse) { dialog.beeson-edit-logos :is(select, .logos button) { height: 40px; font-size: 16px; } }
`;

function choiceOf(app: App, name: Name): Choice {
  const { classes, attrs } = app.doc.tagState(document.body);
  return classes.includes(`no-${name}`) ? { none: true } : { file: attrs[`data-${name}`] || null };
}

function imagesOf(app: App): string[] {
  const shown = [...app.slides().querySelectorAll('img')].map((img) => stripMediaBust(media.pathOf(img.getAttribute('src') ?? img.getAttribute('data-defer-src')) ?? ''));
  const chosen = LOGOS.map(({ name }) => choiceOf(app, name)).flatMap((c) => ('file' in c && c.file ? [c.file] : []));
  const files = [...chosen, ...media.listed, ...shown].filter((path) => path && !/^([a-z][a-z0-9+.-]*:|\/|theme\/|brand\/)/i.test(path) && kindOf({ type: '', name: path }) === 'image');
  return [...new Set(files)].sort((a, b) => Number(b.startsWith(`${ROLE_FOLDERS.logo}/`)) - Number(a.startsWith(`${ROLE_FOLDERS.logo}/`)) || a.localeCompare(b));
}

async function setLogo(app: App, name: Name, choice: Choice): Promise<void> {
  const none = 'none' in choice;
  await app.history.selecting('Logos', () => app.doc.setTag(document.body, { classes: { [`no-${name}`]: none }, attrs: { [`data-${name}`]: none ? null : choice.file } }, 'logos'));
}

async function chooseLogo(app: App, name: Name): Promise<void> {
  const [file] = await chooseFiles('image/*,.svg');
  if (!file) return;
  if (kindOf(file) !== 'image' || isPdf(file) || !(await opens(file))) throw new Error(`${file.name} is not an image`);
  const refused = media.refuse?.(file);
  if (refused) throw new Error(refused);
  await setLogo(app, name, { file: media.add(file, file.name, taken(app), 'logo', 'logo').path });
}

function rowOf(app: App, { name, label }: (typeof LOGOS)[number], say: (text: string) => void): { el: HTMLElement; refresh(): void } {
  const el = make('div');
  const head = make('label', '', label);
  const shown = make('div', 'shown');
  const select = make('select');
  select.name = name;
  select.id = head.htmlFor = `beeson-logos-${name}`;
  const choose = button('Choose Image…', '', `Choose Image for ${label}`);
  choose.type = 'button';
  el.append(head, shown, select, choose);
  const refresh = () => {
    const choice = choiceOf(app, name);
    const option = (value: string, text = value) => new Option(text, value);
    const group = make('optgroup');
    group.label = 'Images of the talk';
    group.append(...imagesOf(app).map((path) => option(path)));
    select.replaceChildren(option(DEFAULT, DEFAULT_LOGOS[name]), option(NONE, 'None'), ...(group.childElementCount ? [group] : []));
    select.value = 'none' in choice ? NONE : (choice.file ?? DEFAULT);
    const file = 'none' in choice ? null : choice.file;
    const url = file ? (media.get(file)?.url ?? new URL(file, document.baseURI).href) : themeUrl(`../brand/${name === 'logo' ? 'logo' : `lockup-${currentMode()}`}.png`);
    shown.style.backgroundImage = 'none' in choice ? 'none' : `url("${url}")`;
  };
  const fail = (e: unknown) => say(e instanceof Error ? e.message : String(e));
  select.addEventListener('change', () => {
    say('');
    void setLogo(app, name, select.value === NONE ? { none: true } : { file: select.value === DEFAULT ? null : select.value }).catch(fail);
  });
  wire(choose, () => (say(''), chooseLogo(app, name)), fail);
  return { el, refresh };
}

async function openLogos(app: App): Promise<void> {
  injectStyle('logos', CSS);
  const body = make('div', 'logos');
  body.style.setProperty('--deck', getComputedStyle(document.documentElement).getPropertyValue('--bg'));
  const refusal = make('p', 'refusal');
  refusal.setAttribute('role', 'alert');
  const rows = LOGOS.map((logo) => rowOf(app, logo, (text) => (refusal.textContent = text)));
  body.append(...rows.map((r) => r.el), refusal);
  const refresh = () => rows.forEach((r) => r.refresh());
  refresh();
  const dialog = new Dialog({ title: 'Logos', body, className: 'beeson-edit-logos', buttons: [{ label: 'Done', value: 'done', primary: true }] });
  document.addEventListener('beeson:logos', refresh);
  try {
    await dialog.open('done');
  } finally {
    document.removeEventListener('beeson:logos', refresh);
    dialog.el.remove();
  }
}

export function install(app: App): void {
  app.commands.define({
    id: 'file.logos',
    label: 'Logos…',
    menu: { bar: 'File', group: 'logos', order: 34 },
    enabled: (a) => !!a.source?.body && !!a.pairing?.root,
    run: openLogos,
  });
}
