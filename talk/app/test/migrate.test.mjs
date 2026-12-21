import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { applyMove, describePlan, planMove } from "../cli/migrate.mjs";
import {
  loginCommand,
  migrateCommand,
  openProjectCommand,
  syncProjectCommand,
} from "../cli/tycho-talk.mjs";
import { loadConfig } from "../server/config.ts";
import { startAppServer } from "../server/http.ts";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLI = join(REPO_ROOT, "app", "cli", "tycho-talk.mjs");

function scratch(t, name) {
  const root = realpathSync(
    mkdtempSync(join(tmpdir(), `talk-migrate-${name}-`)),
  );
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

const DECK = [
  '\ufeff<!doctype html>\r\n<html lang="it">\r\n<head>\r\n<link rel="stylesheet" href="talk.css">\r\n</head>\r\n<body>\r\n',
  '<section data-backdrop data-trajectories="backdrops/orbits.js"><h2>Città</h2></section>\r\n',
  '<section><img src="media/logos/a.png" alt=""><img src=\'./media/photo.jpg\'><img src="media/halo.png"><img src="figures/halo.png"></section>\r\n',
  '<section><div class="figure-box" data-pdf="media/plot.pdf"></div><div class="theme-logo" style="background:url(media/logos/a.png)"></div></section>\r\n',
  '<section><video src="media/clip.mp4" poster="media/clip-poster.png"></video><video src="demo/run.mp4" poster="demo/run.png"></video></section>\r\n',
  '<section><div data-figure="cr3bp"></div><div class="cr3bp-frame"></div></section>\r\n',
  '<script src="theme/vendor/reveal/reveal.js"></script>\r\n<script src="vendor/tycho/tycho.js"></script>\r\n<script src="cr3bp-frame.js"></script>\r\n',
  '<script src="demos/morph/morph.js"></script>\r\n<script src="demos/map/data.js"></script><script src="demos/map/map.js"></script>\r\n',
  '<script src="frame.js"></script><script src="figures/frame.js"></script>\r\n<script src="talk.js"></script>\r\n</body>\r\n</html>\r\n',
].join("");

const FILES = {
  "index.html": DECK,
  "preamble.tex": "\\newcommand{\\R}{\\mathbb{R}}\n",
  "backdrops/orbits.js": 'Beeson.trajectories({"families":[]});\n',
  "backdrops/orbits.py": 'open("backdrops/orbits.js", "w")\n',
  "media/logos/a.png": "png a",
  "media/photo.jpg": "jpg",
  "media/plot.pdf": "%PDF-1.4",
  "media/clip.mp4": "mp4 clip",
  "media/clip-poster.png": "png poster",
  "media/halo.png": "png halo twice",
  "demo/run.mp4": "mp4 run",
  "demo/run.png": "png run",
  "demo/figure.png": "png figure",
  "figures/halo.png": "png halo",
  "figures/make_halo.py": 'plt.savefig("figures/halo.png")\n',
  "figures/cr3bp.tex":
    "\\begin{tikzpicture}\n\\input{figures/cr3bp-style.sty}\n\\addplot table {figures/cr3bp-points.csv};\n\\end{tikzpicture}\n",
  "figures/cr3bp.js": "window.figure = 1;\n",
  "figures/cr3bp-style.sty": "\\tikzset{}\n",
  "figures/cr3bp-points.csv": "x,y\n0,1\n",
  "figures/sub/axes.tex":
    "\\begin{tikzpicture}\\input{../cr3bp-style.sty}\\node{\\includegraphics{../halo.png}};\\end{tikzpicture}\n",
  "data/orbit.csv": "x,y\n",
  "data/solve.py": 'open("data/orbit.csv")\nopen(HERE / "orbit.csv")\n',
  "media/logos/logos.css":
    ".a { background: url(a.png); }\n.b { background: url(../photo.jpg); }\n.c { background: url(../halo.png); }\n",
  "scenes/intro.py": "class Intro(Scene): pass\n",
  "vendor/tycho/tycho.js": "window.tycho = {};\n",
  "vendor/tycho/LICENSE": "license\n",
  "fonts/serif.woff2": "woff2",
  "fonts/LICENSE": "font license\n",
  "cr3bp-frame.js":
    "// load this file after theme/beeson.js and figures/halo.png\nwindow.frame = 1;\n",
  "demos/morph/morph.js": "window.morph = 1;\n",
  "frame.js": "window.frame = 2;\n",
  "figures/frame.js": "window.frameData = [];\n",
  "demos/map/map.js": "window.map = 1;\n",
  "demos/map/data.js": "window.mapData = [];\n",
  "talk.css":
    '@font-face { src: url("fonts/serif.woff2"); }\n.logo { background: url(media/logos/a.png); }\n',
  "talk.js":
    'const s = document.createElement("script");\ns.src = "media/photo.jpg";\n',
  "tools/build.py": "print(1)\n",
  "tools/notes.txt": "notes\n",
  "videos/ok.mp4": "mp4 ok",
  "src/demos/kept.js": "window.kept = 1;\n",
  "README.md": "see media/photo.jpg\n",
  LICENSE: "license\n",
  "package.json": "{}\n",
  "fetch-theme.mjs": "export {};\n",
  "run-linux.sh": "#!/bin/sh\n",
  ".gitignore": "theme/\n",
  "slides.pdf": "%PDF-1.4",
  "tex.js": "window.beesonTex = {};\n",
  "project.json": '{"kind":"talk","themeVersion":"0.9.0-beta.2"}\n',
  "styles/beeson-tikz.sty": "\\tikzset{}\n",
  "theme/beeson.css": "body {}\n",
  "check/steps-dark-01.png": "png check",
};

const MOVES = [
  ["backdrops/orbits.js", "src/backdrops/orbits.js"],
  ["backdrops/orbits.py", "src/backdrops/orbits.py"],
  ["cr3bp-frame.js", "src/demos/cr3bp-frame.js"],
  ["data/solve.py", "src/data/solve.py"],
  ["demo/figure.png", "figures/figure.png"],
  ["demo/run.mp4", "videos/run.mp4"],
  ["demo/run.png", "videos/run.png"],
  ["demos/morph/morph.js", "src/demos/morph.js"],
  ["figures/cr3bp-points.csv", "data/cr3bp-points.csv"],
  ["figures/cr3bp-style.sty", "tikz/cr3bp-style.sty"],
  ["figures/cr3bp.js", "tikz/cr3bp.js"],
  ["figures/cr3bp.tex", "tikz/cr3bp.tex"],
  ["figures/make_halo.py", "src/figures/make_halo.py"],
  ["figures/sub/axes.tex", "tikz/sub/axes.tex"],
  ["fonts/LICENSE", "src/vendor/fonts/LICENSE"],
  ["fonts/serif.woff2", "src/vendor/fonts/serif.woff2"],
  ["media/clip-poster.png", "videos/clip-poster.png"],
  ["media/clip.mp4", "videos/clip.mp4"],
  ["media/logos/a.png", "figures/logos/a.png"],
  ["media/photo.jpg", "figures/photo.jpg"],
  ["media/plot.pdf", "figures/plot.pdf"],
  ["scenes/intro.py", "src/videos/intro.py"],
  ["vendor/tycho/LICENSE", "src/vendor/tycho/LICENSE"],
  ["vendor/tycho/tycho.js", "src/vendor/tycho/tycho.js"],
];

const UNPLACED = [
  "demos/map/ (2 files)",
  "figures/frame.js (src/demos/frame.js is claimed twice)",
  "frame.js (src/demos/frame.js is claimed twice)",
  "media/halo.png (figures/halo.png exists)",
  "media/logos/logos.css",
  "talk.css",
  "talk.js",
  "tools/ (2 files)",
];

function olderTalk(dir) {
  for (const [rel, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  return dir;
}

function tree(dir) {
  const out = {};
  const walk = (rel) => {
    for (const name of readdirSync(join(dir, rel)).sort()) {
      const path = rel ? `${rel}/${name}` : name;
      if (statSync(join(dir, path)).isDirectory()) walk(path);
      else out[path] = readFileSync(join(dir, path), "utf8");
    }
  };
  walk("");
  return out;
}

const unplacedLines = (plan) =>
  describePlan(plan)
    .filter((line) => !line.includes(" → ") && line.startsWith("  "))
    .map((line) => line.trim());

test("the plan moves each file of an older talk with one clear place, and lists the files it cannot place", (t) => {
  const dir = olderTalk(join(scratch(t, "plan"), "talk"));
  const before = tree(dir);
  const plan = planMove(dir);
  assert.deepEqual(
    plan.moves.map((m) => [m.from, m.to]),
    MOVES,
  );
  assert.deepEqual(unplacedLines(plan), UNPLACED);
  assert.deepEqual(tree(dir), before);
});

test("a move rewrites the paths of the deck and keeps every other byte of index.html", (t) => {
  const dir = olderTalk(join(scratch(t, "apply"), "talk"));
  const result = applyMove(dir, planMove(dir));
  assert.equal(result.moved.length, MOVES.length);
  const expected = Buffer.from(
    DECK.replace("backdrops/orbits.js", "src/backdrops/orbits.js")
      .replaceAll("media/logos/a.png", "figures/logos/a.png")
      .replace("'./media/photo.jpg'", "'./figures/photo.jpg'")
      .replace("media/plot.pdf", "figures/plot.pdf")
      .replace("media/clip.mp4", "videos/clip.mp4")
      .replace("media/clip-poster.png", "videos/clip-poster.png")
      .replace("demo/run.mp4", "videos/run.mp4")
      .replace("demo/run.png", "videos/run.png")
      .replace('"vendor/tycho/tycho.js"', '"src/vendor/tycho/tycho.js"')
      .replace('"cr3bp-frame.js"', '"src/demos/cr3bp-frame.js"')
      .replace("demos/morph/morph.js", "src/demos/morph.js"),
    "utf8",
  );
  assert.deepEqual(readFileSync(join(dir, "index.html")), expected);
  const after = tree(dir);
  for (const [from, to] of MOVES) {
    assert.equal(existsSync(join(dir, from)), false, from);
    assert.ok(to in after, to);
  }
  assert.equal(
    after["talk.css"],
    '@font-face { src: url("src/vendor/fonts/serif.woff2"); }\n.logo { background: url(figures/logos/a.png); }\n',
  );
  assert.equal(
    after["talk.js"],
    'const s = document.createElement("script");\ns.src = "figures/photo.jpg";\n',
  );
  assert.equal(
    after["tikz/cr3bp.tex"],
    "\\begin{tikzpicture}\n\\input{tikz/cr3bp-style.sty}\n\\addplot table {data/cr3bp-points.csv};\n\\end{tikzpicture}\n",
  );
  assert.equal(
    after["src/backdrops/orbits.py"],
    'open("src/backdrops/orbits.js", "w")\n',
  );
  assert.equal(after["src/data/solve.py"], FILES["data/solve.py"]);
  assert.equal(
    after["tikz/sub/axes.tex"],
    "\\begin{tikzpicture}\\input{../cr3bp-style.sty}\\node{\\includegraphics{../../figures/halo.png}};\\end{tikzpicture}\n",
  );
  assert.equal(
    after["media/logos/logos.css"],
    ".a { background: url(../../figures/logos/a.png); }\n.b { background: url(../../figures/photo.jpg); }\n.c { background: url(../halo.png); }\n",
  );
  assert.equal(after["media/halo.png"], "png halo twice");
  assert.equal(after["README.md"], "see media/photo.jpg\n");
  for (const rel of [
    "LICENSE",
    "package.json",
    "fetch-theme.mjs",
    "run-linux.sh",
    ".gitignore",
    "slides.pdf",
    "tex.js",
    "project.json",
    "styles/beeson-tikz.sty",
    "theme/beeson.css",
    "check/steps-dark-01.png",
    "videos/ok.mp4",
    "src/demos/kept.js",
    "data/orbit.csv",
    "figures/halo.png",
  ])
    assert.equal(after[rel], FILES[rel], rel);
  for (const gone of [
    "backdrops",
    "scenes",
    "vendor",
    "fonts",
    "demo",
    "demos/morph",
  ])
    assert.equal(existsSync(join(dir, gone)), false, gone);
});

test("a second plan of a moved talk finds nothing to move", (t) => {
  const dir = olderTalk(join(scratch(t, "again"), "talk"));
  applyMove(dir, planMove(dir));
  const before = tree(dir);
  const plan = planMove(dir);
  assert.deepEqual(plan.moves, []);
  assert.deepEqual(
    unplacedLines(plan),
    ["demos/ (2 files)", ...UNPLACED.slice(1)].sort(),
  );
  assert.deepEqual(applyMove(dir, plan).moved, []);
  assert.deepEqual(tree(dir), before);
});

test("a move that fails leaves the talk as it was", (t) => {
  const dir = olderTalk(join(scratch(t, "fail"), "talk"));
  const plan = planMove(dir);
  writeFileSync(join(dir, "videos", "clip.mp4"), "arrived meanwhile");
  const before = tree(dir);
  assert.throws(() => applyMove(dir, plan), /videos\/clip\.mp4/);
  assert.deepEqual(tree(dir), before);
  rmSync(join(dir, "videos", "clip.mp4"));
  writeFileSync(join(dir, "tikz"), "a file where a folder goes");
  const midway = tree(dir);
  assert.throws(() => applyMove(dir, plan));
  assert.deepEqual(tree(dir), midway);
  assert.deepEqual(readdirSync(join(dir, "figures")).sort(), [
    "cr3bp-points.csv",
    "cr3bp-style.sty",
    "cr3bp.js",
    "cr3bp.tex",
    "frame.js",
    "halo.png",
    "make_halo.py",
    "sub",
  ]);
});

test("tycho-talk migrate asks once before it changes anything", async (t) => {
  const dir = olderTalk(join(scratch(t, "ask"), "talk"));
  const before = tree(dir);
  const lines = [];
  const questions = [];
  const no = await migrateCommand(dir, {
    log: (line) => lines.push(line),
    ask: async (q) => (questions.push(q), false),
  });
  assert.equal(questions.length, 1);
  assert.equal(no.moved.length, 0);
  assert.deepEqual(tree(dir), before);
  assert.ok(
    lines.includes("  media/photo.jpg → figures/photo.jpg"),
    lines.join("\n"),
  );
  assert.ok(lines.includes("  talk.css"), lines.join("\n"));
  const yes = await migrateCommand(dir, {
    log: () => {},
    ask: async (q) => (questions.push(q), true),
  });
  assert.equal(questions.length, 2);
  assert.equal(yes.moved.length, MOVES.length);
  const again = await migrateCommand(dir, {
    log: () => {},
    ask: async (q) => (questions.push(q), true),
  });
  assert.equal(questions.length, 2);
  assert.equal(again.moved.length, 0);
});

test("tycho-talk migrate on a folder without a deck says that index.html is not in it", async (t) => {
  const dir = scratch(t, "empty");
  await assert.rejects(
    migrateCommand(dir, { log: () => {} }),
    (e) => e.message === `index.html is not in ${resolve(dir)}`,
  );
});

test("tycho-talk migrate without a terminal changes nothing, and with --yes moves without a question", (t) => {
  const dir = olderTalk(join(scratch(t, "cli"), "talk"));
  const before = tree(dir);
  const shown = spawnSync(process.execPath, [CLI, "migrate", dir], {
    encoding: "utf8",
    input: "",
  });
  assert.equal(shown.status, 0, shown.stderr);
  assert.match(shown.stdout, /media\/photo\.jpg → figures\/photo\.jpg/);
  assert.match(shown.stdout, /--yes/);
  assert.deepEqual(tree(dir), before);
  const moved = spawnSync(process.execPath, [CLI, "migrate", "--yes", dir], {
    encoding: "utf8",
    input: "",
  });
  assert.equal(moved.status, 0, moved.stderr);
  assert.equal(existsSync(join(dir, "figures", "photo.jpg")), true);
  const again = spawnSync(process.execPath, [CLI, "migrate", dir, "--yes"], {
    encoding: "utf8",
    input: "",
  });
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /^Nothing to move\.$/m);
});

test("a sync after tycho-talk migrate, against a server moved by the same rule, neither loses nor duplicates a file", async (t) => {
  const root = scratch(t, "sync");
  const config = loadConfig(
    {},
    {
      host: "127.0.0.1",
      port: 0,
      dataDir: join(root, "data"),
      repoRoot: REPO_ROOT,
      devAuth: true,
      secureCookies: false,
      adminLogins: ["cv"],
    },
  );
  const srv = await startAppServer(config, { log: () => {} });
  t.after(() => srv.close());
  const post = (cookie, path, body) =>
    fetch(`${srv.url}${path}`, {
      method: "POST",
      headers: {
        Cookie: cookie,
        Origin: srv.url,
        "x-slides-app": "1",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
  const cookie = (
    await post("", "/api/auth/dev-login", {
      login: "cv",
      name: "Claudio Vestini",
    })
  ).headers
    .get("set-cookie")
    .split(";")[0];
  const { token } = await (
    await post(cookie, "/api/auth/cli-tokens", { name: "Laptop" })
  ).json();
  const env = {
    ...process.env,
    TYCHO_TALK_CLI_CONFIG: join(root, "credentials.json"),
    TYCHO_TALK_CLI_TOKEN: "",
  };
  await loginCommand({ serverUrl: srv.url, token }, env);
  const { project } = await (
    await post(cookie, "/api/projects", {
      title: "Older Talk",
      template: "blank",
    })
  ).json();
  await srv.pool.evict(project.id);

  const server = join(root, "data", "projects", project.id);
  const synced = Object.fromEntries(
    Object.entries(FILES).filter(
      ([rel]) =>
        !rel.includes("/") ||
        /^(figures|media|data|demo|demos|backdrops|videos)\//.test(rel),
    ),
  );
  for (const rel of [
    "project.json",
    "tex.js",
    "README.md",
    "LICENSE",
    "package.json",
    "fetch-theme.mjs",
    "run-linux.sh",
    ".gitignore",
    "slides.pdf",
  ])
    delete synced[rel];
  for (const [rel, text] of Object.entries(synced)) {
    mkdirSync(dirname(join(server, rel)), { recursive: true });
    writeFileSync(join(server, rel), text);
  }
  const local = join(root, "local");
  await openProjectCommand(project.slug, local, env);
  for (const rel of Object.keys(synced))
    assert.equal(readFileSync(join(local, rel), "utf8"), synced[rel], rel);
  await srv.pool.evict(project.id);

  applyMove(server, planMove(server));
  const migrated = await migrateCommand(local, {
    log: () => {},
    ask: async () => true,
  });
  assert.ok(migrated.moved.length > 0);
  const res = await syncProjectCommand(local, env);
  assert.deepEqual(res.conflicts, []);
  assert.deepEqual(res.uploaded, []);
  assert.deepEqual(res.downloaded, []);
  const content = (dir) =>
    Object.fromEntries(
      Object.entries(tree(dir)).filter(
        ([rel]) =>
          !rel.startsWith(".") &&
          !rel.startsWith("theme/") &&
          !rel.startsWith("brand/") &&
          !rel.startsWith("styles/") &&
          !["project.json", "tex.js", "AGENTS.md"].includes(rel) &&
          !rel.startsWith(".agents/"),
      ),
    );
  const there = content(server);
  const here = content(local);
  assert.deepEqual(Object.keys(here).sort(), Object.keys(there).sort());
  assert.deepEqual(here, there);
  for (const [from] of MOVES)
    if (from in synced)
      assert.equal(existsSync(join(local, from)), false, from);
});
