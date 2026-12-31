import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = new URL('.', import.meta.url);
const { version } = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));

const common = {
  bundle: true,
  format: 'iife',
  target: 'es2020',
  minifyWhitespace: true,
  minifyIdentifiers: true,
  sourcemap: false,
  legalComments: 'none',
  define: { __VERSION__: JSON.stringify(version) },
};

await build({
  ...common,
  entryPoints: [fileURLToPath(new URL('src/main.ts', root))],
  outfile: fileURLToPath(new URL('theme/beeson.js', root)),
  banner: {
    js: `/*! beeson.js ${version}, the reveal.js theme of the Beeson Group. AGPL-3.0 license, https://github.com/beeson-group/tycho/tree/main/talk. The orbit engine is ported from src/lib/orbits.ts of https://github.com/ClouD-161803/ClouD-161803.github.io (MIT). */`,
  },
});

await build({
  ...common,
  entryPoints: [fileURLToPath(new URL('src/live-show.ts', root))],
  outfile: fileURLToPath(new URL('theme/live-show.js', root)),
  banner: {
    js: `/*! live-show.js ${version}, live show sync for the beeson slides web app. AGPL-3.0 license, https://github.com/beeson-group/tycho/tree/main/talk. */`,
  },
});

const editor = await build({
  ...common,
  absWorkingDir: fileURLToPath(root),
  entryPoints: ['src/editor/main.ts'],
  outfile: fileURLToPath(new URL('theme/editor.js', root)),
  metafile: true,
  minifySyntax: true,
  legalComments: 'eof',
  banner: { js: `/*! editor.js ${version}, the in-place editor of the beeson theme. AGPL-3.0 license, https://github.com/beeson-group/tycho/tree/main/talk. Most icons are taken from Lucide, https://lucide.dev (ISC), and the house icon from Tabler Icons, https://tabler.io/icons (MIT), whose licenses are at the end of this file. */` },
});

await build({
  ...common,
  entryPoints: [fileURLToPath(new URL('src/editor/places.ts', root))],
  outfile: fileURLToPath(new URL('theme/editor-places.js', root)),
  banner: { js: `/*! editor-places.js ${version}, the places of the parts of the beeson editor before it is loaded. AGPL-3.0 license, https://github.com/beeson-group/tycho/tree/main/talk. */` },
});

await build({
  ...common,
  entryPoints: [fileURLToPath(new URL('src/editor/tex/sheets.ts', root))],
  outfile: fileURLToPath(new URL('theme/editor-tex.js', root)),
  banner: { js: `/*! editor-tex.js ${version}, the sheets of the preamble and the bibliography of the beeson editor. AGPL-3.0 license, https://github.com/beeson-group/tycho/tree/main/talk. */` },
});

await build({
  ...common,
  entryPoints: [fileURLToPath(new URL('src/editor/pdf/render.ts', root))],
  outfile: fileURLToPath(new URL('theme/editor-pdf.js', root)),
  banner: { js: `/*! editor-pdf.js ${version}, the renders of the PDF figures of the beeson editor and of npm run tex. AGPL-3.0 license, https://github.com/beeson-group/tycho/tree/main/talk. */` },
});

await build({
  ...common,
  entryPoints: [fileURLToPath(new URL('src/edit/main.ts', root))],
  outfile: fileURLToPath(new URL('theme/edit.mjs', root)),
  platform: 'node',
  format: 'esm',
  target: 'node20',
  banner: { js: `/*! edit.mjs ${version}, the edit command of the synchronous editor of the beeson theme. AGPL-3.0 license, https://github.com/beeson-group/tycho/tree/main/talk. */` },
});

const realPathIgnoringCase = (path) => {
  try {
    return realpathSync.native(fileURLToPath(new URL(path, root))).toLowerCase();
  } catch {
    return path.toLowerCase();
  }
};
const inputsOf = (result) => new Set(Object.keys(result.metafile.inputs).map(realPathIgnoringCase));
const editorInputs = inputsOf(editor);

function writeApart(result, file, { from = editorInputs, shared = [], under = null, allowed, write = true }) {
  const inputs = result.metafile.inputs;
  const keep = new Set(shared.map(realPathIgnoringCase));
  const folder = under && realPathIgnoringCase(under) + (process.platform === 'win32' ? '\\' : '/');
  const stray = Object.keys(inputs).filter((path) => {
    const r = realPathIgnoringCase(path);
    return from.has(r) && !keep.has(r) && !(folder && r.startsWith(folder));
  });
  if (stray.length) {
    const by = (path) => Object.keys(inputs).filter((from) => inputs[from].imports.some((i) => i.path === path));
    const lines = stray.map((path) => `  ${path}, imported by ${by(path).join(', ')}`);
    throw new Error(`${file} ${allowed}, and a type with import type:\n${lines.join('\n')}`);
  }
  if (!write) return;
  for (const out of result.outputFiles) {
    mkdirSync(dirname(out.path), { recursive: true });
    writeFileSync(out.path, out.contents);
  }
}

const engine = await build({
  ...common,
  absWorkingDir: fileURLToPath(root),
  entryPoints: ['src/editor/session/entry.ts'],
  outfile: fileURLToPath(new URL('theme/editor-session.js', root)),
  metafile: true,
  write: false,
  banner: { js: `/*! editor-session.js ${version}, the engine of the port of a session of the beeson editor. AGPL-3.0 license, https://github.com/beeson-group/tycho/tree/main/talk. */` },
});
writeApart(engine, 'theme/editor-session.js', { allowed: 'may share no module with theme/editor.js, whose values it takes from src/editor/session/host.ts' });

const sessionToEditor = { shared: ['src/editor/merge.ts', 'src/editor/tokens.ts', 'src/media-bust.ts', 'src/qr.ts'], under: 'src/session', allowed: 'may share with theme/editor.js only src/editor/merge.ts, src/editor/tokens.ts, src/media-bust.ts, src/qr.ts, and src/session/ as values' };

const session = await build({
  ...common,
  absWorkingDir: fileURLToPath(root),
  entryPoints: ['src/session/client/main.ts'],
  outfile: fileURLToPath(new URL('theme/session.js', root)),
  minifySyntax: true,
  metafile: true,
  write: false,
  banner: { js: `/*! session.js ${version}, the client of the synchronous editor of the beeson theme. AGPL-3.0 license, https://github.com/beeson-group/tycho/tree/main/talk. */` },
});
writeApart(session, 'theme/session.js', sessionToEditor);

const history = await build({
  ...common,
  absWorkingDir: fileURLToPath(root),
  entryPoints: ['src/session/client/history-pane.ts'],
  outfile: fileURLToPath(new URL('theme/session-history.js', root)),
  minifySyntax: true,
  metafile: true,
  write: false,
  banner: { js: `/*! session-history.js ${version}, the Version History of the synchronous editor of the beeson theme. AGPL-3.0 license, https://github.com/beeson-group/tycho/tree/main/talk. */` },
});
writeApart(history, 'theme/session-history.js', { from: inputsOf(session), shared: ['src/editor/tokens.ts', 'src/session/protocol.ts', 'src/session/slides.ts', 'src/session/client/dom.ts', 'src/session/client/labels.ts'], allowed: 'may share with theme/session.js only modules without state of their own, and takes the others from src/session/client/history.ts', write: false });
writeApart(history, 'theme/session-history.js', sessionToEditor);

const git = await build({
  ...common,
  absWorkingDir: fileURLToPath(root),
  entryPoints: ['src/session/client/git-pane.ts'],
  outfile: fileURLToPath(new URL('theme/session-git.js', root)),
  minifySyntax: true,
  metafile: true,
  write: false,
  banner: { js: `/*! session-git.js ${version}, the Git and GitHub pane of the synchronous editor of the beeson theme in the web app. AGPL-3.0 license, https://github.com/beeson-group/tycho/tree/main/talk. */` },
});
writeApart(git, 'theme/session-git.js', { from: inputsOf(session), shared: ['src/session/client/dom.ts'], allowed: 'may share with theme/session.js only src/session/client/dom.ts, and reaches the app only through the host that src/session/client/embed.ts gives it', write: false });
writeApart(git, 'theme/session-git.js', sessionToEditor);

const files = await build({
  ...common,
  absWorkingDir: fileURLToPath(root),
  entryPoints: ['src/session/client/files-pane.ts'],
  outfile: fileURLToPath(new URL('theme/session-files.js', root)),
  minifySyntax: true,
  metafile: true,
  write: false,
  banner: { js: `/*! session-files.js ${version}, the File Tree of the synchronous editor of the beeson theme. AGPL-3.0 license, https://github.com/beeson-group/tycho/tree/main/talk. The table icon is taken from Lucide, https://lucide.dev (ISC). */` },
});
const PURE = ['src/layout.mjs', 'src/shared-icons.ts', '../web/src/runtime/icons.ts'];
writeApart(files, 'theme/session-files.js', { from: inputsOf(session), shared: [...PURE, 'src/session/client/dom.ts'], allowed: 'may share with theme/session.js only modules without state of their own, and takes the others from src/session/client/files.ts', write: false });
writeApart(files, 'theme/session-files.js', { ...sessionToEditor, shared: [...sessionToEditor.shared, ...PURE] });
