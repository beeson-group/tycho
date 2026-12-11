# AGENTS.md

With TyCHO, users turn trajectories computed by other libraries into pages. A page is one HTML file with an animated, interactive picture of them. Users write scenes from NumPy arrays with pytycho (Python, in `src/`). pytycho writes each scene into a page together with the runtime (TypeScript, in `web/`, published on npm as `@beeson-group/tycho`), which draws it in the browser. The two packages are released together at one version.

<!-- shared:begin -->
## Hard invariants

Hard invariants are never traded away for other goals. When a change would break one, stop and ask the person you work for. Conventions may be argued with.

1. Phones are supported.
2. Great performance on slow machines is always an objective.
3. The best part is no part. Complexity is never favored when a simpler solution exists.
<!-- shared:end -->
4. Pages are single files that work offline. The data and the runtime are embedded, and nothing is fetched while a Page is viewed. A tool of the site is not a Page: the runtime and the catalog are fetched from the site.
5. Dependencies are not added to the runtime beyond three.js and mp4-muxer.
6. Every feature is supported in all browsers. Pages can be viewed and presented, and every control can be used, in current Chrome, Firefox, and Safari, on desktops and phones. Extras such as the video export may be missing in one browser. The user is then told so in a message.
7. Parts of the viewer and of a page stay in place. When a control is used, when the clock is played or paused, or when the data or the units are changed, the other parts are not moved. Parts may be moved only when something is shown or hidden on purpose, e.g. when a menu or a section that is closed at first is opened. Every number is shown with a fixed count of digits, padded with zeros, e.g. 0.5000 in place of 0.5. Numbers are set in tabular figures with a place kept for the sign, so that only their digits change. The text of a readout or a label is not wrapped onto another line when a value changes. Each control or readout whose text, width, or presence can change is covered by a test in which the places of the other parts are compared before and after the change.
8. There is one source of truth for every part and every value. A part that is shown on more than one page, such as a slider, a legend, a table, or a readout, is implemented once, in the runtime. This implementation is used on every page, with one design and one placement. Each value is stored once, and this one copy is read for every part on which the value is shown.

## Where things are

- The built runtime, `src/pytycho/_static/tycho.js`, is gitignored and shipped in the wheel. pytycho cannot write pages until you build it. Rebuild it after every change in `web/`.
- `web/src/scene.gen.ts` is generated from `spec/scene.schema.json`. Never edit it by hand. A test fails when it differs from the generated types.
- The JSON Schema and the conformance corpus are kept in `spec/`, and the rules of the format in `docs/format.md`. Each corpus scene is stored with the answers that the evaluator of the runtime, in `web/src/evaluate/`, must give. pytycho does not have an evaluator. It keeps the frame tree in `src/pytycho/_frames.py` for its checks and for `thin`.
- The inputs of the Broucke and manifolds examples are gitignored and attached to each GitHub Release. How to download them is described in the `README.md` of each example. Example tests are skipped while their inputs are missing. Hence the examples may be broken even when `uv run pytest` is green.
- The skill in `skills/tycho/` is written for pytycho users. It is shipped through the plugin manifests in `.claude-plugin/`. Skills for work on this repository are kept in `.agents/skills/`.

## Features and their tests

- The viewer is the custom element `<tycho-viewer>`, defined in `web/src/runtime/element.ts`. Try a change live with `npm --prefix web run build:dev` and `web/dev/index.html`.
- The places of the parts of the viewer before and after each control or readout changes (hard invariant 7) are compared in `web/test/layout-shift-page.test.ts`, also at the sizes of phones.
- The layout on phones is tested in `web/test/phone-landscape-page.test.ts` and `web/test/picker-phone.test.ts`.
- The themes and the palettes of the controls are tested in `web/test/chrome.test.ts`, and the camera controls in `web/test/controls.test.ts`.
- The answers of the evaluator are compared with the conformance corpus in `web/test/conformance.test.ts`.
- In `web/test/architecture.test.ts`, the modules imported by the evaluator are checked to be outside `web/src/runtime/`, to import no package, and to use neither the DOM nor timers. In the same test, each timer of `web/src/` that is kept is checked to be cleared, and each interval to be kept.
- The bytes, the draw calls, and the frame time of the Solar system page are compared with `site/record.json` in the workflow of the site, as described in `site/README.md`.
- The decks and the editor of Tycho Talk are described in `talk/AGENTS.md`.

## Commands

```sh
npm --prefix web ci && npm --prefix web run build   # the runtime, into web/dist and src/pytycho/_static
npm --prefix web run typecheck                      # the fast check of a change in web/
npm --prefix web test                               # every test of the runtime, which is run in CI on each pull request
npm --prefix web run test:site                      # the tests of the runtime in which a path into site/ is written
npm --prefix web run gen:types                      # web/src/scene.gen.ts, after a change of the schema
uv run pytest
uvx pre-commit run --all-files                      # every hook of .pre-commit-config.yaml
uvx nox -s docs                                     # the site, into docs/_build/html
uvx nox -s build                                    # the sdist and the wheel, into dist/
python3 .github/check_versions.py                   # the four version fields agree
node web/scripts/frame-profile.mjs <page.html>      # the cost of playback, in headless Chrome
npm --prefix web run build:dev                      # web/dist/tycho.dev.js, for web/dev/index.html served from the root of the checkout
npm --prefix web run fuzz -- 60s                    # Bombadil on web/dev/index.html, at a desktop and a phone size, for 60 s each
npm --prefix web run fuzz -- 30s site               # the same on the catalog, Single object, Solar system, and Surface maps pages of site/_build
```

Start Chrome only with `Chrome.launch` of `web/test/chrome-driver.ts` or with the scripts in `web/scripts/`, and never end it with `kill` or `pkill`. On macOS, a Chrome that is started without the arguments of `chromeArgs` in `web/scripts/chrome.mjs` copies its app into a temp folder, and this copy is left behind when Chrome is ended by a signal. Chrome reads only the last `--disable-features` of its arguments, hence a further feature is added after a comma to the one in `chromeArgs`.

The fuzz run is not part of `npm --prefix web test`. Run it after a change of the controls of the viewer. The properties that hold on every page are kept in `web/scripts/fuzz-spec.mjs`, and those of one page in `web/scripts/fuzz-spec-<page>.mjs`. It fails when Chrome leaves a code-sign clone behind.

## Before you hand work over

Verify: `npm --prefix web run typecheck`

The line above is the fast check of a change in `web/`. The list below is the full check on your machine.

- Run `uvx pre-commit run --all-files`, `uv run pytest`, `npm --prefix web run typecheck`, and the test files of the code you changed, e.g. `npx vitest run test/controls.test.ts` from `web/`. Hand work over only when all four pass.
- Leave `npm --prefix web test` to CI, where it is run on the pull request. A Chrome is started in about 70 of its test files, and a local run is therefore limited to 4 workers.
- On a pull request that changes `site/` and no other path that the tests of the runtime read, only `npm --prefix web run test:site` is run in CI.
- Also run `uvx nox -s docs` when you change `docs/`, `spec/`, or docstrings. Run `uv run --python 3.10 --resolution lowest-direct pytest` when you change a lower bound in `pyproject.toml`.
- NEVER assume the failure was there before your change.

## Modes

A change is developed in one of two modes, a night shift or a dev loop. A night shift is the default. Nobody tests by hand in it, hence every rule of this file is followed, and a change is merged only when its checks are green. Work in a dev loop only when you were asked for one by the person you work for. This person then tests each change by hand on a preview. Where a rule of this section differs from a rule of a later section, follow the rule of this section.

In a dev loop, follow these rules.

- Make each change as one commit on one branch. An issue per change is not needed.
- Build and serve the site of the branch with `uv run python site/preview.py`, as described in `site/README.md`. Give the person you work for the two addresses that are printed, one for this machine and one for the tailnet. Run the command again after each fix, and stop the preview with `--stop` after the merge.
- Run `uvx pre-commit run --all-files`, the fast check, and the test files of the code you changed. Do not check the UI yourself, and do not wait for the review of `pr-agent`.
- The person you work for answers each change with ship, fix, or drop. Remove a dropped change from the branch.
- Once every change that is left has the answer ship, open one pull request for the branch. Take its before and after images from the preview.
- The answer ship is the instruction to merge. Merge once `All checks pass` and `Build the site` are green, and never while a check is red.
- As an admin of the repository, the person you work for may merge without the approval of a second person. Otherwise stop at the green checks and ask an admin to merge.

In a night shift, follow these rules as well.

- Check each change of the UI yourself in the preview, at the widths of a desktop and of a phone, in the light and the dark theme.
- A night shift that an admin started is the instruction to merge each of its pull requests once `All checks pass` and `Build the site` are green. Never merge while a check is red.
- A night shift that another person started ends with green pull requests, which an admin merges.
- An issue that is written from the answers of the person you work for in an interview is filed without the attribution line, since each of its lines is a decision of this person.

<!-- shared:begin -->
## Issues and branches

- Before you start a change, search the open issues, the open PRs, and the remote branches for the same work, and report what you find to the person you work for.
- Start changes from GitHub issues. Issues are not needed for changes under about 20 lines, documentation-only changes, or dependency bumps.
- Extend an existing issue when the change belongs to it, rather than opening a new one. Open separate issues for bugs that reproduce on `main`.
- The issue type is `Bug` for a crash, a regression, or unintended behavior, `Feature` for behavior that the repository does not have yet, and `Task` for a refactor or performance improvement without new behavior.
- Write a `Bug` under the headings Expected behavior, Actual behavior, Reproduction on `main`, and Version and browser.
- Write feature issues under the headings Idea, Hard requirements, and Soft requirements.
- Name your branch `<surname>/<N>-<two-or-three-words>` in lowercase, where the surname is the one of the person you work for and `N` is the number of the issue. Leave `<N>-` out when the change does not have an issue.
<!-- shared:end -->

## Commits and PRs

- Conventional commit titles, plain language: `fix(web): new threads no longer spike CPU`.
<!-- shared:begin -->
- Open GitHub descriptions and comments with the line `:robot: Generated by <harness>:<model>, not yet reviewed by the author :robot:`, where `<harness>` is the name of your harness and `<model>` is the id of your model.
- Write `Closes #N` on the line below the attribution line, and NEVER repeat the text of the issue in the description.
- Show every UI change in the description of the PR, not in a comment, as one image with the state before on the left and the state after on the right. Show motion or timing as one short video with both states side by side. Write the video alone in its paragraph, so that it is played in place.
- Take the images and videos yourself, and upload them without asking. Write each into the body file as `![alt](./file.png)`, and name the file with `--attach` of `gh pr create` or `gh pr edit`, in `gh` 2.99 or later. Keep each file under 10 MB, and a video in H.264 as MP4.
- Never commit PR-only screenshots or assets such as `.github/pr-assets/`, and never upload them anywhere but GitHub.
- Mark a PR as ready for review only when every check is green and the person you work for agrees.
- If you think CI itself is broken, say so in the description but DO NOT change CI unless explicitly instructed to do so.
- Watch CI until everything is green. DO NOT hand over until you have fixed all CI problems, and addressed `pr-agent` code reviews.
- Merge a PR only when you are told to by the person you work for.
<!-- shared:end -->
- Add a line for every user-visible change under `## [Unreleased]` in `CHANGELOG.md`, in the sections of Keep a Changelog (Added, Changed, Deprecated, Removed, Fixed, and Security).

<!-- shared:begin -->
## Reviewing a PR

PR-Agent reviews PRs in the workflow `pr-agent`. A person needs effective write access to start a review. Authorized commands review any PR, one opened by a bot included.

- Treat the hard invariants above as the review criteria, and name the invariant that a finding breaks. A change that breaks one is a finding to fix before the PR is merged, not a suggestion.
<!-- shared:end -->
- Do not suggest changes in `web/src/scene.gen.ts`. It is generated from `spec/scene.schema.json`. Review the schema instead.
- Changes to expected answers in the conformance corpus are right only together with the change that justifies them.

## Conventions

- Python lines run to 140 columns and are formatted with ruff. TypeScript lines run to 160 columns and use single quotes. In the hooks, TypeScript is checked with prettier but not rewritten. Apply fixes with `npx prettier --write <file>` from `web/`.
- Start scene-format changes in `spec/scene.schema.json` and `docs/format.md`, with a conformance case that the runtime passes.
- Bump the version in `src/pytycho/__init__.py`, `web/package.json`, `.claude-plugin/plugin.json`, and `.claude-plugin/marketplace.json` together. `python3 .github/check_versions.py` fails while the four disagree.
- Write a unit in square brackets after its label, as in `Period, T [TU]`. Write a value before its unit without brackets.

## Pages

Follow these rules on every page that is built around the viewer, i.e. on the pages in `examples/` and on host pages in other repositories.

- Show labels and numbers only. Explain only what cannot be read from a label.
- Write each explanation as the tooltip of an info icon, i.e. a circled "i", beside the label. Open the tooltip by a hover over the icon, by the focus of the keyboard, and by a tap. Never open it from the label or the control.
- The tooltip of a mark of a chart, such as the marker of a bifurcation, may be opened from the mark itself.
- Open the settings of the display, such as the units and the coloring, from a button that shows only a cog icon.
- Place the cog at the top right of the page, at the right end of its header. Open the settings below the cog, aligned to its right edge.
- Take both icons from the runtime, as `tycho.icon('info')` and `tycho.icon('settings')`.
- Show a magnification factor as its number with the lens icon, `tycho.icon('magnifier')`, beside it, as in "🔍 ×8".
- Keep a control that does not apply in its place, and disable it, so that the other parts stay in place (hard invariant 7).
- Never let two labels overlap.

## Documentation and writing

- Renderer changes are not written into `spec/` or `docs/format.md`.
- Write each fact in one place, and link to it from the others.
- In `spec/` and `docs/`, put each sentence on its own line.
- `README.md` is hand-written for human readers by the maintainers, in their voice. If you have to edit it, keep this voice, and do not restyle it to the rules below.
- In docs and docstrings, write for readers who have only the text. Name each thing at its first mention.
- Write complete sentences with one claim each. Do not use semicolons or em dashes. Use American spelling and the serial comma.
- Describe the current state. Leave its history to the commits and the changelog.
- Do not write code comments. A test in `web/test/comments.test.ts` fails on any comment in a tracked file. It allows only the docstrings of the public names of pytycho, the TSDoc of the symbols that `web/src/index.ts` exports, license notices, and the pragmas of zizmor. Put a reason into a name, a test name, `spec/`, `docs/`, or this file instead. Fix a workaround rather than explain it.

## Terms

- Words with a narrower meaning than usual are defined in `GLOSSARY.md`.
- Before you coin a word, use the word that astrodynamics, NumPy, matplotlib, Plotly, or everyday English already has.
- Give narrowed and coined words an entry in `GLOSSARY.md` as soon as they are settled. Name things in the code after the glossary.
- Keep one meaning per word across pytycho, the runtime, the schema, and the docs.

## Releasing

To release, follow the skill in `.agents/skills/release/SKILL.md`.

## Tycho Talk

Tycho Talk, in `talk/`, is the group's tool for talks as HTML slides. A TyCHO viewer can be put on one of its slides. Tycho Talk is a second work with a license of its own, as described in `LICENSING.md`. Read `talk/AGENTS.md` before you change a file in `talk/`. Talks are made from the template in `https://github.com/beeson-group/tycho-talk.git`.
