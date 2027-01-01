import type { App, Region } from '../app.ts';
import type { Command } from '../commands.ts';
import * as textElements from '../text/elements.ts';
import * as carry from '../text/carry.ts';
import * as inline from '../text/inline.ts';
import * as flow from '../text/flow.ts';
import { renameSection } from '../text/outline.ts';
import { formatTargets } from '../text/targets.ts';
import { openLink, applyLink, type LinkKind } from '../text/link.ts';
import { isSmart, setSmart, type Smart } from '../text/substitute.ts';
import { isShape, isShapeTone, setShapeTone, toneOfShape } from './shape.ts';
import * as notes from '../notes.ts';
import { kindsOf, type Kind } from '../../kinds.ts';

export const deckKinds = (): Record<string, Kind> => kindsOf((window as { beesonTex?: { theorems?: Record<string, Kind> } }).beesonTex?.theorems ?? {});

export function theoremOf(app: App): HTMLElement | null {
  const els = app.selection.kind === 'text' ? app.selection.items.slice(0, 1) : app.selection.elements();
  const el = els.length === 1 ? els[0].closest('p.theorem') : null;
  return el instanceof HTMLElement && !!app.pairing?.elements.has(el) ? el : null;
}

const TEXT: Region[] = ['text'];
const FORMAT: Region[] = ['text', 'canvas'];

const TONE_LABELS: Record<inline.Tone, string> = { accent: 'Accent', violet: 'Violet', blue: 'Blue', red: 'Red', subtle: 'Subtle', muted: 'Muted', text: 'Text' };
async function marked(app: App, fn: () => void | Promise<void>): Promise<void> {
  const kept = app.history.keep(() => flow.mark(app));
  await fn();
  kept();
}

const STYLE_LABELS: Record<textElements.ParagraphStyle, string> = { body: 'Body', small: 'Small', subheading: 'Subheading', caption: 'Caption', footnote: 'Footnote' };
const LIST_LABELS = { none: 'Paragraphs', ul: 'Arrows', ol: 'Numbers' };

function tabIn(app: App, back: boolean): void {
  const active = document.activeElement;
  const host = active && app.hostOf(active);
  if (!host) return;
  const s = getSelection();
  const at = document.createRange();
  if (active!.matches('mjx-container')) at.selectNode(active!);
  else if (s?.rangeCount) at.setStart(s.focusNode!, s.focusOffset);
  else return;
  const formulas = [...host.querySelectorAll('mjx-container[tabindex]')];
  const next = back ? formulas.reverse().find((f) => at.comparePoint(f, 0) < 0) : formulas.find((f) => at.comparePoint(f, 0) > 0);
  if (next) return (next as HTMLElement).focus();
  if (!active!.matches('mjx-container')) return;
  (host as HTMLElement).focus({ preventScroll: true });
  const r = document.createRange();
  if (back) r.setStartBefore(active!);
  else r.setStartAfter(active!);
  s?.removeAllRanges();
  s?.addRange(r);
}

const ALIGNED = 'h1, h2, h3, p, ul, ol, li, td, th, .caption, div.math';
function alignTargets(app: App): Element[] {
  const pairing = app.pairing;
  if (!pairing) return [];
  const els = formatTargets(app).flatMap((el) => (el.matches('div.shape') ? [...el.children] : el.matches('div.shape > :is(ul, ol) > li') ? [el.parentElement!] : [el]));
  return [...new Set(els)].filter((el) => el.matches(ALIGNED) && pairing.elements.get(el)?.open && !el.closest('aside.notes'));
}

const inShape = (el: Element): boolean => !!el.parentElement?.matches('div.shape');
const isCell = (el: Element): boolean => el.matches('td, th');
const centered = (el: Element): boolean => (inShape(el) ? !el.classList.contains('left') : el.classList.contains('center') && !(isCell(el) && (el as HTMLElement).style.textAlign));

function setCenter(app: App, on: boolean): void {
  for (const el of alignTargets(app)) {
    const classes: Record<string, boolean> = inShape(el) ? { left: !on, center: false } : { center: on };
    const style = isCell(el) && (el as HTMLElement).style.textAlign ? { 'text-align': null } : null;
    if (style || Object.entries(classes).some(([c, v]) => el.classList.contains(c) !== v)) app.doc.setTag(el, { classes, ...(style ? { style } : {}) }, 'align');
  }
  app.markDirty();
  app.invalidate('content');
}

export function install(app: App): void {
  flow.install(app);
  carry.install(app);
  const c = app.commands;
  const define = (command: Command) => c.define(command);
  const menu = (group: string, order: number, submenu?: string) => ({ bar: 'Format', group, order, ...(submenu ? { submenu } : {}) });

  const inNotes = (a: App) => a.region() === 'notes';
  define({
    id: 'text.newParagraph',
    label: 'New Paragraph',
    keys: { mac: ['Enter'], other: ['Enter'] },
    in: [...TEXT, 'notes'],
    undoable: true,
    enabled: (a) => (inNotes(a) ? notes.canSplitNotesItem(a) : textElements.canSplit(a)),
    run: (a) => (inNotes(a) ? notes.splitNotesItem(a) : textElements.split(a)),
  });
  define({
    id: 'text.joinBackward',
    label: (a) => {
      const kind = inNotes(a) ? null : textElements.joinKind(a);
      return kind === 'unlist' ? 'Remove Bullet' : kind === 'outdent' ? c.label('text.outdent') : 'Join Paragraphs';
    },
    keys: { mac: ['Backspace'], other: ['Backspace'] },
    in: [...TEXT, 'notes'],
    undoable: true,
    enabled: (a) => (inNotes(a) ? notes.canJoinNotesItem(a) : textElements.canJoinBack(a)),
    run: (a) => {
      if (inNotes(a)) return marked(a, () => notes.joinNotesItem(a));
      return textElements.joinKind(a) === 'outdent' ? marked(a, () => textElements.joinBackward(a)) : textElements.joinBackward(a);
    },
  });
  define({ id: 'text.joinForward', label: 'Join Paragraphs', keys: { mac: ['Delete'], other: ['Delete'] }, in: TEXT, undoable: true, enabled: textElements.canJoinAhead, run: textElements.joinForward });

  const onMath = (a: App) => {
    const host = a.hostOf(document.activeElement);
    return host ? host.matches('div.math') : a.selection.elements().some((el) => el.matches('div.math'));
  };
  const format = (name: inline.FormatName, label: string, order: number, keys: Command['keys'], regions = FORMAT) =>
    define({
      id: `text.${name}`,
      label,
      keys,
      in: regions,
      menu: menu('font', order),
      undoable: true,
      enabled: (a) => !onMath(a) && (inline.inlineTargets(a, name === 'bold' || name === 'italic').length > 0 || carry.canFormat(a, name === 'bold' || name === 'italic')),
      checked: (a) => (carry.canFormat(a, true) ? carry.formatOn(a, name) : inline.isOn(a, name)),
      run: (a) => (carry.canFormat(a, true) ? carry.toggleFormat(a, name) : inline.toggle(a, name)),
      ...(name === 'bold' || name === 'italic' ? { context: ['text' as const] } : {}),
    });
  format('bold', 'Bold', 10, { mac: ['Mod+B'], other: ['Mod+B'] }, [...FORMAT, 'notes']);
  format('italic', 'Italic', 11, { mac: ['Mod+I'], other: ['Mod+I'] }, [...FORMAT, 'notes']);
  format('underline', 'Underline', 11.5, { mac: ['Mod+U'], other: ['Mod+U'] });
  format('code', 'Code', 12, {});
  const boxes = (a: App) => a.selection.elements().filter(isShape);
  const words = (a: App, shapes: Element[]) => inline.inlineTargets(a).filter((t) => !shapes.some((el) => el.contains(t.host)));
  inline.TONES.forEach((tone, i) =>
    define({
      id: `text.tone.${tone}`,
      label: TONE_LABELS[tone],
      in: FORMAT,
      menu: menu('tone', tone === 'text' ? 40 : 41 + i, 'Text Color'),
      undoable: true,
      undo: 'Text Color',
      enabled: (a) => (boxes(a).length ? isShapeTone(tone) : inline.inlineTargets(a).length > 0 || carry.canFormat(a)),
      checked: (a) => {
        const shapes = boxes(a), rest = words(a, shapes);
        const on = carry.canFormat(a) ? (carry.toneOf(a) ?? 'text') === tone : rest.length ? (tone === 'text' ? inline.textColored(a, rest) : inline.toneAt(a, rest) === tone) : shapes.length > 0;
        return on && shapes.every((el) => toneOfShape(el) === tone);
      },
      run: (a) => {
        const shapes = boxes(a);
        if (!shapes.length) return carry.canFormat(a) ? carry.chooseTone(a, tone) : inline.setTone(a, tone);
        setShapeTone(a, shapes, tone);
        inline.setTone(a, tone, words(a, shapes));
      },
    }));

  textElements.PARAGRAPH_STYLES.forEach((style, i) =>
    define({
      id: `text.style.${style}`,
      label: STYLE_LABELS[style],
      in: FORMAT,
      menu: menu('style', 50 + i, 'Paragraph Style'),
      undoable: true,
      undo: 'Paragraph Style',
      enabled: (a) => textElements.canStyle(a, style) || carry.canStyle(a),
      why: (a) => textElements.styleWhy(a, STYLE_LABELS[style]) ?? `${STYLE_LABELS[style]} is not available, since a list item takes only Body and Small`,
      checked: (a) => (carry.canStyle(a) ? carry.styleOf(a) : textElements.paragraphStyle(a)) === style,
      run: (a) => (carry.canStyle(a) ? carry.chooseStyle(a, style) : textElements.setStyle(a, style)),
    }));

  (['none', 'ul', 'ol'] as const).forEach((kind, i) =>
    define({
      id: `text.list.${kind}`,
      label: LIST_LABELS[kind],
      in: [...TEXT, 'notes'],
      menu: menu('list', 60 + i, 'List'),
      undoable: true,
      undo: 'List Style',
      enabled: (a) => (notes.notesListKind(a) ? notes.canSetNotesList(a, kind) : textElements.canSetList(a, kind) || carry.canList(a)),
      why: (a) => textElements.listWhy(a, LIST_LABELS[kind]),
      checked: (a) => (notes.notesListKind(a) ?? (carry.canList(a) ? carry.listOf(a) : textElements.listKind(a))) === kind,
      run: async (a) => {
        const kept = a.history.keep(() => flow.mark(a));
        await (notes.notesListKind(a) ? notes.setNotesList(a, kind) : carry.canList(a) ? carry.chooseList(a, kind) : textElements.setList(a, kind));
        kept();
      },
    }));
  (['left', 'center'] as const).forEach((align, i) =>
    define({
      id: `text.align.${align}`,
      label: align === 'left' ? 'Align Left' : 'Center',
      ...(align === 'center' ? { keys: { mac: ['Mod+Shift+|'] } } : {}),
      in: FORMAT,
      menu: menu('align', 65 + i, 'Alignment'),
      undoable: true,
      undo: 'Alignment',
      enabled: (a) => alignTargets(a).length > 0,
      checked: (a) => {
        const els = alignTargets(a);
        return els.length > 0 && els.every((el) => centered(el) === (align === 'center'));
      },
      run: (a) => setCenter(a, align === 'center'),
    }));
  define({ id: 'text.renameSection', label: 'Rename Section', undoable: true, enabled: (a) => !!a.pairing, run: (a, arg) => renameSection(a, arg) });
  define({ id: 'text.list.start', label: 'Start At', in: TEXT, undoable: true, enabled: (a) => !!textElements.startList(a), run: (a, arg) => textElements.setStart(a, Number((arg as { start?: unknown } | undefined)?.start)) });
  define({ id: 'text.indent', label: 'Increase Indent Level', keys: { mac: ['Mod+]', 'Tab'], other: ['Tab', 'Mod+]'] }, in: TEXT, menu: menu('list', 70, 'List'), undoable: true, enabled: (a) => textElements.inList(a) || flow.canLevel(a), run: (a) => marked(a, () => flow.level(a, true)) });
  define({ id: 'text.outdent', label: 'Decrease Indent Level', keys: { mac: ['Mod+[', 'Shift+Tab'], other: ['Shift+Tab', 'Mod+['] }, in: TEXT, menu: menu('list', 71, 'List'), undoable: true, enabled: (a) => textElements.inList(a) || flow.canLevel(a), run: (a) => marked(a, () => flow.level(a, false)) });
  for (const back of [false, true]) {
    const key = back ? 'Shift+Tab' : 'Tab';
    define({ id: back ? 'text.tabBack' : 'text.tab', label: key, keys: { mac: [key], other: [key] }, in: TEXT, enabled: (a) => !document.activeElement?.closest('td, th') && !textElements.inList(a) && !flow.canLevel(a), run: (a) => tabIn(a, back) });
  }

  define({
    id: 'text.link',
    label: (a) => (inline.linkAt(a) ? 'Edit Link…' : 'Add Link…'),
    keys: { mac: ['Mod+K'], other: ['Mod+K'] },
    in: FORMAT,
    menu: menu('link', 80),
    context: ['text'],
    enabled: inline.canLink,
    run: (a, arg) => {
      const { href, kind } = (arg ?? {}) as { href?: unknown; kind?: LinkKind };
      return typeof href === 'string' ? applyLink(a, href) : openLink(a, kind);
    },
  });
  define({
    id: 'text.removeLink',
    label: 'Remove Link',
    in: FORMAT,
    menu: menu('link', 81),
    undoable: true,
    enabled: (a) => inline.linkAt(a) !== null,
    run: inline.removeLink,
  });

  const smart = (kind: Smart, label: string, order: number) =>
    define({
      id: `text.smart.${kind}`,
      label,
      menu: { bar: 'Edit', group: 'substitutions', order, submenu: 'Substitutions' },
      checked: () => isSmart(kind),
      run: () => setSmart(kind, !isSmart(kind)),
    });
  smart('quotes', 'Smart Quotes', 90);
  smart('dashes', 'Smart Dashes', 91);
  smart('links', 'Smart Web and Email Links', 92);
  smart('markdown', 'Markdown Formatting', 93);
  smart('tex', 'TeX Formulas', 94);

  define({
    id: 'text.clear',
    label: 'Clear Formatting',
    keys: { mac: ['Mod+\\'], other: ['Mod+Space', 'Mod+\\'] },
    in: [...FORMAT, 'notes'],
    menu: menu('link', 90),
    context: ['text'],
    undoable: true,
    enabled: (a) => inline.inlineTargets(a, true).length > 0,
    run: inline.clearFormatting,
  });

  type Arg = { el?: Element; value?: string };
  const target = (a: App, arg?: unknown) => {
    const el = (arg as Arg | undefined)?.el;
    return el?.isConnected && el.matches('p.theorem') ? el : theoremOf(a);
  };
  const theoremAttr = (id: string, label: string, name: string, now: (el: Element) => string) =>
    define({
      id,
      label,
      undoable: true,
      enabled: (a) => !!theoremOf(a),
      run: (a, arg) => {
        const el = target(a, arg);
        const value = ((arg as Arg | undefined)?.value ?? '').trim();
        if (!el || value === now(el)) return;
        a.doc.setTag(el, { attrs: { [name]: value || null } }, label);
        a.invalidate('content');
      },
    });
  theoremAttr('theorem.kind', 'Theorem Kind', 'data-kind', (el) => el.getAttribute('data-kind') || 'theorem');
  theoremAttr('theorem.name', 'Theorem Name', 'data-name', (el) => el.getAttribute('data-name') ?? '');
}
