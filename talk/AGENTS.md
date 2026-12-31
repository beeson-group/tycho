# AGENTS.md

tycho.talk is the tool of the Beeson Group for talks as HTML slides on reveal.js. Its source is the folder `talk/` of beeson-group/tycho, and a talk is made from the template beeson-group/tycho-talk. The deck of a talk is the page `index.html`, displayed with the theme in the `theme/` folder and edited in the browser with the URL parameter `edit`. This file is downloaded with the theme into every talk, where its path is `theme/AGENTS.md`.

## Hard invariants
When a change would break one of these, stop and ask the person you work for.
1. Talks work without a toolchain. To be edited and shown, a talk needs only Node.js 20 or later. The theme of the version named in the file `project.json` is downloaded by the launcher from a release of TyCHO into the `theme/` folder, which is not committed. This file and the skills are in the same download, and the skills are copied by the launcher into the `.agents/skills/` folder, which is not committed either.
2. Decks do not fetch anything at show time. Everything they load is vendored under `theme/vendor/` with its license.
3. Editor saves keep every byte of `index.html` outside the edited text elements.
4. Nothing in this repository is derived from DyLAN code.
5. Every feature is supported in all browsers. Decks can be viewed and presented, and every control can be used, in current Chrome, Firefox, and Safari, on desktops and phones. Extras such as an export or an editor command may be missing in one browser. The user is then told so in a message.

## Writing a talk
- Write slides with the `c-slides` skill (`.agents/skills/c-slides/SKILL.md`) and tighten them with the `refine-slides` skill (`.agents/skills/refine-slides/SKILL.md`). Each element is shown in the demo deck, `index.html` of the template.
- To move a talk to a newer theme, set the field `themeVersion` in the file `project.json`, run `npm run tex`, and rename each old name in the Avoid column of the Terms table to its term.
- Hand work over only when the check passes without overflow, heading, or overlap errors. In a talk synced with the web app, the check is the command `tycho-talk check --changed`. Read the images `check/steps-dark-NN.png` and `check/steps-light-NN.png` of each changed slide, since overlaps do not fail the check. Never assume a failure was there before your change.
- Start Chrome only with the commands below or with the function `launch()` of the script `theme/scripts/chrome.mjs`, and end it with the `close()` of the browser that it returns, never with `kill` or `pkill`.

Verify: `npm run check`

```sh
npm run tex                                 # tex.js and the TikZ and PDF figures, with Node.js 22.18 or later
npm run edit                                # the editor in a session, in which several people edit the deck at once
npm run check -- --browser firefox          # the check in Firefox, or in Safari with --browser safari
npm run pdf                                 # slides.pdf, one page per step
npm run pptx -- --still                     # slides.pptx without recordings, for a browser without an H.264 encoder
```

## Terms
Name things after the Term column, and do not use a word of the Avoid column. A word is added here only when agents misuse it, and the table has at most 40 rows.

| Term | Meaning | Avoid |
|---|---|---|
| Deck | The page `index.html` of a talk, which contains its slides. | `presentation` |
| Slide | One `section` of the deck, shown one at a time in the show. | |
| Step | The click of a talk at which an element appears, dims, or hides. | |
| Stack | A `div` whose children are displayed in one place, one per step. | `overprint` |
| Hidden slide | A slide kept in the deck and left out of the show. | `skipped slide` |
| Backdrop | Orbits displayed behind the words of a slide or in its figure box. | `drawing`, `data-scene` |
| Figure box | The box of a content slide in which one figure is placed. | `zone` |
| Plate | The figure box over a whole figure slide, behind its heading and caption. | |
| File Tree | The column with the files of a talk, shown in place of the Navigator. | `Files dialog`, `file browser`, `explorer` |
| Text element | An element edited in place, such as a heading, paragraph, list item, or cell. | `block` |
| Text box | A paragraph placed freely on a slide, as in PowerPoint and Keynote. | |
| Formula | A math display or inline formula of a slide, typeset by MathJax. | `equation` |
| Image | A graphic file on a slide, shown as an `img` for one or both modes. | `picture` |
| PDF figure | A page of a PDF on a slide, shown as its render for each mode. | `PDF image`, `embedded PDF` |
| Plot | An animated 2D figure displayed as SVG from a JSON script in the deck. | `chart` |
| Part | A named scope or curve of a TikZ figure shown as a step. | `Figure Part` |
| TikZ figure | A figure in TikZ or pgfplots, compiled by `npm run tex` into `tikz/name.js`. | |
| Surface state | What a surface shows at a step, set by the attribute `data-surface-state`. | `data-surface-stage` |
| Surface point | A named point on a surface, shown, dimmed, or filled at a step. | `data-surface-marks`, `surface mark` |
| Trajectory | One polyline of a file of trajectories, traced over its times. | `data-strands` |
| Shape | A `div` of class `shape`, placed with `translate` and sized in px. | `veil` |
| Label | A short text placed at a point of a backdrop or surface, with `data-at`. | |
| Session | One run of the edit command on a talk folder, with the people who joined. | |
| Edit command | The program that a host runs, `theme/edit.mjs`, started with `npm run edit`. | `daemon` |
| Synchronous editor | The editor while several people edit one deck at once in their browsers. | `co-authoring`, `multiplayer` |
| Host | The person who started a session, on whose machine the edit command runs. | `computer of the host` |
| Guest | A person who has joined a session through its link. | `collaborator`, `peer` |
| Relay | The program through which a guest reaches the edit command of a host. | `hub` |
| Thread | A comment with its replies, on one element or one slide. | `conversation`, `discussion` |
| Comment | A text that a person of a session writes on an element or slide. | `annotation` |
| Badge | The count of open threads of an element, displayed at its upper right corner. | `pin` |
| Boxed text | Words framed by a thin rounded box in their own color. | `pill` |
| Preamble | The LaTeX definitions of a talk, in `preamble.tex` next to the deck. | `macros file`, `style file` |
| Theorem | A paragraph of class `theorem`, headed by its kind, number, and name. | `statement` |
| Late step | An element shown a few seconds after the click of its step. | `delayed step` |
| Speaker notes | The notes of a slide in its `aside.notes`, never shown on the slide. | `presenter notes` |
| Slide Sorter | The editor's grid of slide thumbnails, grouped by section. | `Chapters Table` |
| Navigator | The column at the left of the editor with the slide thumbnails. | `slide list` |
| Object List | The list of the elements of the current slide, from front to back. | `Objects pane` |
| Version | A state of the deck kept by the edit command during a session. | `revision`, `snapshot`, `checkpoint` |

## Changes to tycho.talk
These rules are for changes to `talk/` of beeson-group/tycho, and they do not apply when you write a talk. The `AGENTS.md` at the root of beeson-group/tycho applies to `talk/` as well, with its hard invariants 1 to 3 and its rules for commits, pull requests, and writing.
- Do not append to this file or to a skill.
- Run `npm ci && npm run vendor && npm run build` in a new checkout, for the dependencies, the folder `theme/vendor/`, and the bundles of `theme/`. Run `npm run build` after every change under `src/`.
- In `talk/`, the scripts of the folder `theme/scripts/` of a talk are in the folder `scripts/`.
- Keep the editor out of the file `theme/beeson.js`, so that a deck opened without the URL parameter `edit` does not load any of it. Keep the folders `theme/` and `src/editor/` free of React and decoupled from the web app in `app/`.
- A deck opened from a file cannot load a module script, a worker, or a fetch from its folder. Each generated file that a deck loads is therefore a classic script.
- Keep the file `theme/editor.js` within the size budget in the test `test/build.test.mjs`. The budget is there to catch a library bundled by mistake, hence do not shorten code to fit it.
- Keep the edit command and the relay free of dependencies, since they are run on Node.js 20 and later on Windows, macOS, and Linux.
- Add each new library that decks load to the script `scripts/vendor.mjs` with its license.
- When you rename a class or an attribute, make the theme read only the new name, write the old one in the Avoid column of the Terms table, and add it to the list `OLD` of the pre-commit hook `.github/check_words.mjs`.
- Require a signed-in user and a project role check on every server route.
- Render every frame of the editor and of the desktop app within the frame time of the screen, up to 165 Hz, also on a busy machine. Run typesetting, TeX, saving, syncing, and exports outside the interface. Measure each change of the interface on a 165 Hz screen and with the processor slowed 4 times, give the numbers in the pull request, and fix a late frame in the same pull request, never in a new issue.
- Run `npm run build`, `npm run typecheck`, `npm run check`, and the test files of your change with `npm test -- test/<name>.test.mjs`. Before you call a failure unrelated to your change, run its test file alone on `main`.
