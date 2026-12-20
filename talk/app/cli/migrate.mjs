import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  writeFileSync,
} from "node:fs";
import { join, posix } from "node:path";
import {
  FOLDERS,
  ROLE_FOLDERS,
  ROOT_FILES,
  folderOf,
  inLayout,
  isWritten,
} from "../../src/layout.mjs";

const [FIGURES, VIDEOS, TIKZ, DATA, SRC] = FOLDERS;
const WRITES = {
  figures: ROLE_FOLDERS.image,
  media: ROLE_FOLDERS.image,
  data: ROLE_FOLDERS.table,
  backdrops: ROLE_FOLDERS.backdrop,
  scenes: ROLE_FOLDERS.video,
  videos: ROLE_FOLDERS.video,
};
const DEMO_FOLDERS = new Set(["demo", "demos"]);
const OLD_FOLDERS = new Set([
  ...FOLDERS,
  ...DEMO_FOLDERS,
  ...Object.keys(WRITES),
  "vendor",
  "fonts",
]);
const TEMPLATE_FOLDERS = new Set(["scripts", "test", "node_modules"]);
const SKIPPED = new Set(["node_modules", "__pycache__"]);
const TEMPLATE_FILE =
  /^(readme|license|licence|notice|authors|citation|agents|claude|changelog|contributing)(\.[\w.]+)?$|^(package(-lock)?|tsconfig)\.json$|^(fetch-theme|build)\.mjs$|^run-[\w-]+\.(sh|command|cmd)$|^edit\.(command|cmd|sh)$/i;
const EXPORT = /^slides[\w-]*\.(pdf|pptx)$|\.(pptx|html)$/i;
const GENERATOR = /\.(py|ipynb|jl|m|sh|mjs|ts)$/i;
const DECK_CODE = /^talk\.(css|js)$/i;
const SCENE = /\.(tys|tyd)$/i;
const TEXT = /\.(html|htm|css|js|mjs|cjs|ts|tex|sty|py|sh|jl|m)$/i;
const RELATIVE = /\.(css|tex|sty)$/i;
const TEXT_MAX_BYTES = 16 * 1024 * 1024;
const PATH_TOKEN = /[\w.\-~%@+/!$]+/g;
const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

const stem = (name) => name.replace(/\.[^./]*$/, "");
const top = (path) =>
  path.includes("/") ? path.slice(0, path.indexOf("/")) : "";
const below = (path) =>
  path.includes("/") ? path.slice(path.indexOf("/") + 1) : path;
const parent = (path) =>
  path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
const key = (path) => path.toLowerCase();

function listFiles(root) {
  const out = [];
  const walk = (rel) => {
    for (const name of readdirSync(
      rel ? join(root, ...rel.split("/")) : root,
    ).sort()) {
      const path = rel ? `${rel}/${name}` : name;
      if (name.startsWith(".") || SKIPPED.has(name)) continue;
      const info = lstatSync(join(root, ...path.split("/")));
      if (info.isDirectory()) walk(path);
      else if (info.isFile()) out.push(path);
    }
  };
  walk("");
  return out;
}

function notContent(path) {
  if (isWritten(path)) return true;
  if (!path.includes("/"))
    return (
      !ROOT_FILES.includes(path) &&
      (TEMPLATE_FILE.test(path) || EXPORT.test(path))
    );
  return TEMPLATE_FOLDERS.has(top(path));
}

function readText(root, path) {
  try {
    const full = join(root, ...path.split("/"));
    if (path !== "index.html" && lstatSync(full).size > TEXT_MAX_BYTES)
      return null;
    return UTF8.decode(readFileSync(full));
  } catch {
    return null;
  }
}

function deckPath(value) {
  const raw = value
    .trim()
    .replace(/^\.\//, "")
    .replace(/[?#].*$/, "");
  if (!raw || /^[a-z][\w+.-]*:|^\/|\\/i.test(raw)) return null;
  try {
    return posix.normalize(decodeURIComponent(raw));
  } catch {
    return posix.normalize(raw);
  }
}

function deckRoles(html) {
  const roles = {
    backdrops: new Set(),
    posters: new Set(),
    figures: new Set(),
    scripts: new Set(),
    scenes: new Set(),
  };
  const tags = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(
      /(<(script|style)\b(?:"[^"]*"|'[^']*'|[^'">])*>)[\s\S]*?<\/\2\s*>/gi,
      "$1",
    );
  for (const tag of tags.matchAll(
    /<([a-zA-Z][\w-]*)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*\/?>/g,
  )) {
    const name = tag[1].toLowerCase();
    for (const attr of (tag[2] ?? "").matchAll(
      /([^\s=/>]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/g,
    )) {
      const value = attr[3] ?? attr[4] ?? attr[5] ?? "";
      const at = attr[1].toLowerCase();
      if (at === "data-figure") roles.figures.add(value.trim());
      const path = deckPath(value);
      if (!path) continue;
      if (at === "data-trajectories") roles.backdrops.add(path);
      else if (at === "poster") roles.posters.add(path);
      else if (at === "src" && name === "script") roles.scripts.add(path);
      else if (at === "src" && /\.html?$/i.test(path)) roles.scenes.add(path);
    }
  }
  return roles;
}

function isTikz(root, path, roles) {
  if (!/\.tex$/i.test(path)) return false;
  if (
    top(path) === FIGURES &&
    !below(path).includes("/") &&
    roles.figures.has(stem(below(path)))
  )
    return true;
  return /\\begin\s*\{tikzpicture\}/.test(readText(root, path) ?? "");
}

function isBackdrop(root, path) {
  if (!/\.js$/i.test(path)) return false;
  const head = (readText(root, path) ?? "")
    .slice(0, 4096)
    .replace(/^\uFEFF?(\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*/, "");
  return head.startsWith("Beeson.trajectories(");
}

function demoUnit(path) {
  const parts = path.split("/");
  return DEMO_FOLDERS.has(parts[0]) && parts.length > 2
    ? `${parts[0]}/${parts[1]}`
    : null;
}

function placeOf(root, path, files, roles, videos) {
  const t = top(path);
  const sub = below(path);
  if (ROOT_FILES.includes(path) || t === SRC || t === TIKZ) return path;
  if (t && !OLD_FOLDERS.has(t)) return null;
  if (t === "vendor") return `${ROLE_FOLDERS.vendor}/${sub}`;
  if (t === "fonts") return `${ROLE_FOLDERS.font}/fonts/${sub}`;
  if (
    roles.backdrops.has(path) ||
    isBackdrop(root, path) ||
    (t === "backdrops" && /\.js$/i.test(path))
  )
    return `${ROLE_FOLDERS.backdrop}/${sub}`;
  if (isTikz(root, path, roles)) return `${ROLE_FOLDERS.tikz}/${sub}`;
  if (
    /\.js$/i.test(path) &&
    files.has(`${stem(path)}.tex`) &&
    isTikz(root, `${stem(path)}.tex`, roles)
  )
    return `${ROLE_FOLDERS.tikz}/${sub}`;
  const unit = demoUnit(path);
  if (unit) {
    const loaded = [...roles.scripts].filter(
      (script) => script.startsWith(`${unit}/`) && files.has(script),
    );
    return loaded.length === 1 && loaded[0] === path
      ? `${ROLE_FOLDERS.demo}/${posix.basename(path)}`
      : null;
  }
  if (DECK_CODE.test(posix.basename(path))) return null;
  if (roles.scripts.has(path) && /\.js$/i.test(path))
    return `${ROLE_FOLDERS.demo}/${posix.basename(path)}`;
  if (roles.scenes.has(path) || SCENE.test(path))
    return `${ROLE_FOLDERS.scene}/${sub}`;
  const kind = folderOf(posix.basename(path));
  const poster =
    roles.posters.has(path) || (kind === FIGURES && videos.has(stem(path)));
  if (poster) return t === VIDEOS ? path : `${ROLE_FOLDERS.poster}/${sub}`;
  if (kind === FIGURES)
    return t === VIDEOS ? path : `${ROLE_FOLDERS.image}/${sub}`;
  if (kind === VIDEOS) return `${ROLE_FOLDERS.video}/${sub}`;
  if (kind === DATA) return `${ROLE_FOLDERS.table}/${sub}`;
  if (kind === ROLE_FOLDERS.font) return `${ROLE_FOLDERS.font}/${sub}`;
  if (/\.sty$/i.test(path)) return `${ROLE_FOLDERS.tikz}/${sub}`;
  if (GENERATOR.test(path) && t in WRITES) {
    const written = WRITES[t];
    return `${written.startsWith(`${SRC}/`) ? written : `${SRC}/${written}`}/${sub}`;
  }
  return inLayout(path) ? path : null;
}

export function planMove(root) {
  const all = listFiles(root);
  const content = all.filter((path) => !notContent(path));
  const files = new Set(all);
  const roles = deckRoles(readText(root, "index.html") ?? "");
  const videos = new Set(
    all.filter((path) => folderOf(posix.basename(path)) === VIDEOS).map(stem),
  );
  const wanted = [];
  const unplaced = [];
  for (const path of content) {
    const to = placeOf(root, path, files, roles, videos);
    if (to === null) unplaced.push({ path });
    else if (to !== path) wanted.push({ from: path, to });
  }
  const claims = new Map();
  for (const move of wanted)
    claims.set(key(move.to), (claims.get(key(move.to)) ?? 0) + 1);
  const moves = [];
  for (const move of wanted) {
    const taken = existsSync(join(root, ...move.to.split("/")));
    if (taken || claims.get(key(move.to)) > 1)
      unplaced.push({
        path: move.from,
        taken: move.to,
        why: taken ? `${move.to} exists` : `${move.to} is claimed twice`,
      });
    else moves.push(move);
  }
  unplaced.sort((a, b) => (a.path < b.path ? -1 : 1));
  return { moves, unplaced, content };
}

function groupUnplaced(plan) {
  const left = new Set(
    plan.unplaced.filter((u) => !u.taken).map((u) => u.path),
  );
  const placed = plan.content.filter((path) => !left.has(path));
  const inside = (folder) =>
    plan.content.filter((path) => path.startsWith(`${folder}/`)).length;
  const whole = (folder) =>
    inside(folder) > 1 && !placed.some((path) => path.startsWith(`${folder}/`));
  const lines = [];
  const shown = new Set();
  for (const u of plan.unplaced) {
    if (u.taken) {
      lines.push(`${u.path} (${u.why})`);
      continue;
    }
    const parts = u.path.split("/");
    let folder = null;
    for (let i = 1; i < parts.length && !folder; i++)
      if (whole(parts.slice(0, i).join("/")))
        folder = parts.slice(0, i).join("/");
    if (!folder) lines.push(u.path);
    else if (!shown.has(folder)) {
      shown.add(folder);
      lines.push(`${folder}/ (${inside(folder)} files)`);
    }
  }
  return lines.sort();
}

export function describePlan(plan) {
  const lines = [];
  if (plan.moves.length)
    lines.push("Moves:", ...plan.moves.map((m) => `  ${m.from} → ${m.to}`));
  const left = groupUnplaced(plan);
  if (left.length)
    lines.push("Cannot place:", ...left.map((line) => `  ${line}`));
  return lines;
}

function encodeLike(token, path) {
  return token.includes("%")
    ? path.split("/").map(encodeURIComponent).join("/")
    : path;
}

function rewrite(text, dirBefore, dirAfter, known, moved, rebase) {
  return text.replace(PATH_TOKEN, (token) => {
    const dotted = token.startsWith("./");
    const bare = dotted ? token.slice(2) : token;
    if (!bare || bare.startsWith("/") || !/[./]/.test(bare)) return token;
    let decoded = bare;
    try {
      decoded = decodeURIComponent(bare);
    } catch {}
    const near = dirBefore
      ? posix.normalize(posix.join(dirBefore, decoded))
      : null;
    const relative = near && !near.startsWith("../") && known.has(near);
    const target = relative ? near : posix.normalize(decoded);
    if (!known.has(target) || target.startsWith("../")) return token;
    const now = moved.get(target) ?? target;
    if (!relative)
      return now === target
        ? token
        : `${dotted ? "./" : ""}${encodeLike(bare, now)}`;
    if (now === target && (dirAfter === dirBefore || !rebase)) return token;
    const next = posix.relative(dirAfter, now);
    return `${dotted ? "./" : ""}${encodeLike(bare, next)}`;
  });
}

function pruneEmpty(root, path) {
  for (let dir = parent(path); dir; dir = parent(dir)) {
    const full = join(root, ...dir.split("/"));
    if (FOLDERS.includes(dir) || !existsSync(full) || readdirSync(full).length)
      return;
    rmdirSync(full);
  }
}

export function applyMove(root, plan) {
  const moved = new Map(plan.moves.map((m) => [m.from, m.to]));
  const result = { moved: [], rewritten: [] };
  if (!moved.size) return result;
  for (const { from, to } of plan.moves) {
    if (!existsSync(join(root, ...from.split("/"))))
      throw new Error(`${from} is gone`);
    if (existsSync(join(root, ...to.split("/"))))
      throw new Error(`${to} exists`);
  }
  const all = listFiles(root);
  const known = new Set(all);
  const texts = [];
  for (const path of all) {
    if (!TEXT.test(path) || (notContent(path) && path !== "index.html"))
      continue;
    const text = readText(root, path);
    if (text === null) continue;
    const after = moved.get(path) ?? path;
    const next = rewrite(
      text,
      parent(path),
      parent(after),
      known,
      moved,
      RELATIVE.test(path),
    );
    if (next !== text) texts.push({ path: after, before: text, next });
  }
  const done = [];
  const written = [];
  const made = [];
  try {
    for (const { from, to } of plan.moves) {
      const target = join(root, ...to.split("/"));
      for (let dir = parent(to), missing = []; ; dir = parent(dir)) {
        if (!dir || existsSync(join(root, ...dir.split("/")))) {
          for (const folder of missing.reverse()) {
            mkdirSync(join(root, ...folder.split("/")));
            made.push(folder);
          }
          break;
        }
        missing.push(dir);
      }
      if (existsSync(target)) throw new Error(`${to} exists`);
      renameSync(join(root, ...from.split("/")), target);
      done.push({ from, to });
    }
    for (const t of texts) {
      writeFileSync(join(root, ...t.path.split("/")), t.next, "utf8");
      written.push(t);
    }
  } catch (e) {
    for (const t of written.reverse())
      writeFileSync(join(root, ...t.path.split("/")), t.before, "utf8");
    for (const { from, to } of done.reverse())
      renameSync(join(root, ...to.split("/")), join(root, ...from.split("/")));
    for (const folder of made.reverse())
      rmdirSync(join(root, ...folder.split("/")));
    throw e;
  }
  for (const { from } of plan.moves) pruneEmpty(root, from);
  result.moved = done;
  result.rewritten = texts.map((t) => t.path);
  return result;
}
