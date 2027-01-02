import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { deckFigures, figureScript, figureState, figureStates, insideReader, parseFigure, rehashed } from '../../scripts/figures.mjs';
import { pdfSlug, renderTail } from '../files/tree.ts';
import { folderRefusal, inLayout, outsideLayout, ROLE_FOLDERS } from '../layout.mjs';
import { figureName, follow, followBack, movedPath, movesBack, refers, type Move } from '../references.ts';
import type { Authority } from '../session/authority.ts';
import { apply } from '../session/patch.ts';
import { meterOf, renameRetried } from './disk.ts';
import { meteredReader } from './figures.ts';
import { assertSafeProjectPath, changedFolder, creatable, editablePath, failure, listProjectTree, ProjectPathError, submitDeck, writeNoFollow, writtenFile, type Failure, type Told } from './files.ts';

type Renamed = { ok: true; from: string; to: string } | Failure;
export type By = { person: string; within?: <T>(work: () => T) => T };
type Current = { name: string; box: { width: number | null; height: number | null }; state: string };
type Figure = { hash: string; inputs?: string[]; dark: string; light: string };

const TEXT_MAX = 16 * 1024 * 1024;
const DECK = 'index.html';
const RENAMES_KEPT = 100;
const renames = new WeakMap<Authority, { key: string; n: number; texts: Map<string, string> }[]>();
const outputOf = (name: string): string => `${ROLE_FOLDERS.tikz}/${name}.js`;

function companionsOf(root: string, moves: readonly Move[], paths: string[]): Move[] {
  const out: Move[] = [];
  const taken = (path: string) => existsSync(join(root, path)) || movedPath(path, moves) !== null;
  for (const { from, to, folder } of moves) {
    if (folder) continue;
    const [name, next] = [figureName(from), figureName(to)];
    if (name && next && movedPath(outputOf(name), moves) === null && existsSync(join(root, outputOf(name))) && !taken(outputOf(next))) out.push({ from: outputOf(name), to: outputOf(next) });
    if (!/\.pdf$/i.test(from) || !/\.pdf$/i.test(to)) continue;
    const [slug, renamed] = [pdfSlug(from), pdfSlug(to)];
    if (!renamed || slug === renamed || paths.some((path) => path !== from && path !== to && /\.pdf$/i.test(path) && pdfSlug(path) === slug)) continue;
    const renders = paths.flatMap((path) => {
      const tail = movedPath(path, moves) === null ? renderTail(path, new Set([slug])) : null;
      return tail === null ? [] : [{ from: path, to: `${ROLE_FOLDERS.image}/${renamed}${tail}` }];
    });
    if (!renders.some((render) => taken(render.to))) out.push(...renders);
  }
  return out;
}

export async function followMoves(root: string, moves: Move[], session: Told, by: By, onDisk = false): Promise<Move[]> {
  const real = realpathSync.native(root);
  const paths = (await listProjectTree(real, writtenFile)).files.filter((f) => f.size <= TEXT_MAX || !refers(f.path)).map((f) => f.path);
  const companions = companionsOf(real, moves, paths);
  const all = [...moves, ...companions];
  const pending = onDisk ? companions : all;
  const undo: (() => Promise<void>)[] = [];
  const write = async (path: string, text: string) => {
    const full = join(real, path);
    const before = await readFile(full);
    undo.push(() => writeNoFollow(full, before));
    await writeNoFollow(full, text);
  };
  const meter = meterOf(session.authority.check);
  const reader = meteredReader(insideReader(real), meter);
  const textOf = (path: string) => reader(join(real, path)) as string | Buffer | null as string | null;
  const wasReader = (file: string, encoding?: string) => {
    const path = relative(real, file).split(sep).join('/');
    return reader(join(real, movedPath(path, all) ?? path), encoding);
  };
  const kept = renames.get(session.authority) ?? [];
  const mine = { key: JSON.stringify(moves), n: session.authority.n, texts: new Map<string, string>() };
  const undone = [...kept].reverse().find((rename) => rename.key === JSON.stringify(movesBack(moves)));
  const patchesOf = (text: string, path: string, was?: string | null) => (was == null ? follow(text, path, all) : followBack(text, path, all, was));
  let tex = false;
  try {
    for (const { from, to } of pending) {
      if (!companions.some((c) => c.to === to) && existsSync(join(real, to))) throw new ProjectPathError(409, `${to} exists`);
      await renameRetried(join(real, from), join(real, to));
      undo.push(() => renameRetried(join(real, to), join(real, from)));
    }
    const states = figureStates(real, session.authority.text, (figure: Current) => figureState(real, figure, wasReader)) as Current[];
    const figures = states.filter((figure) => figure.state === 'current');
    const back = movesBack(all);
    for (const listed of paths) {
      const path = movedPath(listed, pending) ?? listed;
      if (path === DECK || !refers(path)) continue;
      const bytes = await readFile(join(real, path));
      meter(bytes.length);
      const text = bytes.toString('utf8');
      const old = movedPath(path, back) ?? path;
      const patches = patchesOf(text, old, undone?.texts.get(path));
      if (!patches.length || !Buffer.from(text).equals(bytes)) continue;
      mine.texts.set(old, text);
      await write(path, apply(text, patches));
      tex ||= /\.(tex|sty|cls)$/i.test(path);
    }
    const outputs = new Set(figures.map((figure) => figure.name));
    for (const { from } of all) {
      const name = /^tikz\/([\w-]+)\.js$/.exec(from)?.[1];
      if (name) outputs.add(name);
    }
    for (const name of outputs) {
      const next = figureName(movedPath(`${ROLE_FOLDERS.tikz}/${name}.tex`, all) ?? '') ?? name;
      const old = textOf(outputOf(next));
      const figure = old === null ? null : (parseFigure(old, name) as Figure | null);
      if (!figure) continue;
      const current = figures.find((f) => f.name === name);
      const inputs = figure.inputs?.map((input) => movedPath(input, all) ?? input);
      const source = textOf(`${ROLE_FOLDERS.tikz}/${next}.tex`);
      const made = current && source !== null ? rehashed(figure, { dir: real, source, box: current.box, inputs, reader }) : figure;
      const ids = (mode: 'dark' | 'light') => figure[mode].replaceAll(`tikz-${name}-${mode}-`, `tikz-${next}-${mode}-`);
      const text = figureScript(next, { ...made, ...(inputs ? { inputs } : {}), dark: ids('dark'), light: ids('light') });
      if (text !== old) await write(outputOf(next), text);
    }
    const deck = session.authority.text;
    const patches = patchesOf(deck, DECK, undone && session.authority.textAt(undone.n));
    const refused = (by.within ?? ((work) => work()))(() => submitDeck(session, patches, by.person, all));
    if (refused) throw new ProjectPathError(refused.status, refused.error);
    renames.set(session.authority, [...kept.filter((rename) => rename !== undone), mine].slice(-RENAMES_KEPT));
    return all;
  } catch (e) {
    for (const step of undo.reverse()) await step().catch(() => {});
    throw e;
  } finally {
    if (tex) session.tex.sourceWritten();
    session.figures.changed();
    session.mediaWatcher.refresh();
  }
}

async function checkedFile(root: string, fromPath: string, toPath: string, session: Told): Promise<Move> {
  const from = editablePath(fromPath);
  const to = editablePath(toPath);
  if (!from || !to) throw new ProjectPathError(400, 'invalid file path');
  if (!from.includes('/') || !to.includes('/')) throw new ProjectPathError(400, 'root deck files cannot be renamed');
  if (!inLayout(to)) throw new ProjectPathError(400, outsideLayout(to));
  if (!lstatSync(assertSafeProjectPath(root, from).full).isFile()) throw new ProjectPathError(404, 'source file not found');
  if (assertSafeProjectPath(root, to, { allowCreate: true }).exists) throw new ProjectPathError(409, 'destination file already exists');
  const name = figureName(from);
  if (name && !figureName(to) && deckFigures(session.authority.text).some((figure: { name: string | null }) => figure.name === name)) {
    throw new ProjectPathError(400, `${from} is on a slide, hence it stays in tikz/, with a name of letters, digits, - and _`);
  }
  const next = figureName(to);
  if (next && existsSync(join(root, outputOf(next)))) throw new ProjectPathError(409, `${outputOf(next)} exists`);
  if (existsSync(await creatable(root, to))) throw new ProjectPathError(409, 'destination file already exists');
  return { from, to };
}

async function checkedFolder(root: string, fromPath: string, toPath: string): Promise<Move> {
  const from = changedFolder(root, fromPath).rel;
  const to = editablePath(toPath);
  const refused = folderRefusal(to ?? toPath);
  if (!to || refused) throw new ProjectPathError(400, refused ?? 'invalid file path');
  if (to === from || to.startsWith(`${from}/`)) throw new ProjectPathError(400, `${from} cannot be moved into itself`);
  const target = assertSafeProjectPath(root, to, { allowCreate: true });
  if (target.exists) throw new ProjectPathError(409, `${to} exists`);
  await mkdir(dirname(target.full), { recursive: true });
  if (assertSafeProjectPath(root, to, { allowCreate: true }).exists) throw new ProjectPathError(409, `${to} exists`);
  return { from, to, folder: true };
}

const checked = (root: string, move: Move, session: Told): Promise<Move> => (move.folder ? checkedFolder(root, move.from, move.to) : checkedFile(root, move.from, move.to, session));

export async function renameInProject(root: string, move: Move, session: Told, by: By = { person: 'file' }): Promise<Renamed> {
  try {
    const { from, to, folder } = await checked(root, move, session);
    await followMoves(root, [{ from, to, folder }], session, by);
    return { ok: true, from, to };
  } catch (e) {
    return failure(e);
  }
}

export async function renameAllInProject(root: string, wanted: Move[], session: Told, by: By): Promise<{ ok: true; moves: Move[]; refused: (Move & { error: string })[] } | Failure> {
  const moves: Move[] = [];
  const refused: (Move & { error: string })[] = [];
  try {
    for (const move of wanted) {
      try {
        moves.push(await checked(root, move, session));
      } catch (e) {
        const { ok, ...why } = failure(e);
        refused.push({ ...move, ...why });
      }
    }
    return { ok: true, moves: moves.length ? await followMoves(root, moves, session, by) : [], refused };
  } catch (e) {
    return failure(e);
  }
}
