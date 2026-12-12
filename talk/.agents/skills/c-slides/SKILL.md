---
name: c-slides
description: Use when someone wants new slides, a new talk, or an older deck converted into a talk, and when you write or change the slides of a Tycho Talk deck.
---

# Write slides

## Plan and write

- Ask the speaker for the length in minutes (one slide per minute), the audience, the one point to take home, and the papers, figures, or older deck to start from.
- Show an outline with one line per slide (heading, figure, steps), and write the deck `index.html` only after the speaker agrees.
- For a slide whose design is not obvious, offer two or three sketches with their steps, and write the one the speaker picks.
- Brainstorm each explanation with the speaker first, and make it intuitive and visual, one small step at a time.
- Use one `h2` per slide and an `h1` on title slides. Keep text columns under 66 characters per line.
- Design the complete slide first, then assign its steps. Give each step one new visual idea, such as a term, a color, or an arrow.
- Show a worked example before the general formula, with its symbols. Define on a slide each term that the next slide uses.
- Reuse the symbols of the deck and of its main paper. Do not coin notation.
- Write a claim only when a paper in the bibliography `references.bib` states it, cite it with `<cite data-key="key"></cite>`, and give its page in the hand-over.
- Write each callout as one plain sentence that a first-year graduate student can read.
- Split a slide with two ideas or about 50 words into two slides. Do not shrink the type or set widths to make text fit.
- Write nothing that is not part of the talk, such as a placeholder or a note to the speaker. List what is missing in the hand-over.
- Use active voice, with a person as the subject, in headings too: "We continue the family through the fold", not "The method tracks the fold". "Figure 3 shows" is fine.
- Do not write semicolons, em dashes, or bold labels in front of list items.
- Put the speaker notes in `aside.notes`, at no more than 40 words. Write only what the slide does not show: numbers, answers to likely questions, and lines to say. Never retell the slide step by step.

## Layout and color

- Take every color from a tone, as `<span class="tone-accent">` with `tone-violet`, `tone-blue`, `tone-red`, `tone-subtle`, or `tone-muted`.
- Color stable directions, manifolds, and eigenvalues violet, unstable ones orange, and center ones blue, on every slide and figure. Keep one color for one quantity across slides.
- Fill the arrowhead of a flow line or a trajectory, and place it at the middle of the line.
- Do not add title bars, rules under headings, all-caps labels, or eyebrows. Leave each heading where the theme puts it, and fit the content under it.
- Set `width` in px in a `style` only on headings, paragraphs, lists, `math` divs, captions, the top-row cells of tables, images, QR codes, viewers, shapes, and backdrops. Set `height` only on shapes, backdrops, table rows, and media with a width.
- Give each figure a version for each mode with `for-dark` and `for-light`, or the class `white-figure` or `invert`. Scale raster figures to at most 3840 px across, and save photographs as JPEG.
- Write a PDF figure as `img` elements with `data-pdf`, one per mode. Run `npm run tex` after you add or change one, and commit the renders.
- Write each TikZ figure as a lone `tikzpicture` in the file `figures/name.tex`, with the colors of the LaTeX style `styles/beeson-tikz.sty`. Place it as `<div class="tikz" data-figure="name">` with a width and a height in px. `npm run tex` compiles it into `figures/name.js`, and you commit the output.
- Write macros used on several slides into the file `preamble.tex`, and papers into the bibliography `references.bib`. Run `npm run tex` after you change either file.
- Write a theorem as `<p class="theorem" data-kind="lemma" data-name="...">`, with the kind `theorem`, `lemma`, `proposition`, `corollary`, `definition`, `example`, `remark`, or `proof`.
- Write a QR code as `<div class="qr" data-qr="URL">` with a short URL. On a closing slide it is 200 px wide, so a code that must be read from the back of a large hall needs a larger width.
- Write a code box as a `pre` with a `code` of class `language-python`, and number its lines with `data-line-numbers="1-3|4|5-7"` for one group per step.
- Write a line as an inline `svg` with class `line`, and a shape as `div class="shape rounded"`, or `ellipse`, `triangle`, `arrow`, `arrow-both`, `brace`, `plus`, or `equals`.
- In a table, use `rule-below` on the cells that need a thin rule, `span class="small"` for a second line in a cell, and `span class="boxed"` for framed words.

## Steps and media

- Content that replaces other content in the same place, such as the next form of a formula, is a stack: a `div` with one child per form. Each child but the first is a fragment with an increasing `data-fragment-index`. Never write `current-visible`, `fade-out`, or `fade-in-then-out` on such elements.
- Write an element shown at several steps once, and change it in place with `data-highlight`. Copies per step flicker, and jump when their widths differ.
- Color a symbol at a later step by wrapping it in `\class{name}{...}` in the TeX, and give a later fragment `data-highlight="name"`. Add `data-tone="violet"`, `"blue"`, or `"red"` for another color. Orange is the default, and `data-unhighlight="name"` takes the color off.
- An earlier fragment dims to 45 percent once a later one is shown. Use `data-final` to show a fragment without an index at the last step. Use `data-keep` to keep a display through the next step, and `data-focus` to keep every fragment at full opacity from its step on.
- Hide a slide with `data-visibility="hidden"`. Never write `data-moves-on`, which the theme sets when the deck starts.
- Give each video a `poster`, and set `muted`. Start it at a step with `class="fragment play"` and a `data-fragment-index`, or play it while its slide is shown with `data-autoplay`. Put two clips side by side in a `plate row`, with the same index.
- Set a backdrop with `data-backdrop` to `tubes`, `wideRibbon`, `poincare`, `tori`, `saddle`, or `normalForm`, or name a file of polylines in `data-trajectories`. Set its window with `data-cx`, `data-cy`, and `data-half`, and its length with `data-duration`. Label a point with `<span class="label" data-at="L1">`.
- Embed a TyCHO viewer with `build_embed` of pytycho, and paste the `tycho-viewer` element into the slide. Add `class="fragment play"` to start it at a step, and `data-keep-theme` to keep its theme through a change of mode.
- Write an animated plot as a `div` with class `plot` and `data-plot` set to the id of a JSON script. Fragments may carry `data-plot-show`, `data-plot-tab`, `data-plot-once`, and `data-plot-play`.
- Set a surface with `data-function`, its state with `data-surface-state` on a fragment, and the points that stay bright with `data-surface-points`. Color them with `data-surface-accent` and `data-surface-violet`.

## Convert and check

- To convert a PowerPoint deck, extract its text, images, and notes with the Python library `python-pptx` into a scratch folder outside the talk, and write each slide again with the theme's layouts. For a Beamer deck, put its figures on slides as PDF figures, and take its formulas from its TeX source.
- Rename each old class or attribute to the name in the Terms table of `AGENTS.md`, e.g. `zone` to `figure-box`.
- `npm run check` fails on notes of more than 40 words, on a heading off its layout place, and on an element copied or moved between two steps. Allow a named problem on one slide only with `data-allow`, e.g. `data-allow="heading"`.
- It does not fail on overlaps. Read the images `check/steps-dark-NN.png` and `check/steps-light-NN.png` of each changed slide.
- Review the deck with the `refine-slides` skill. Then give the speaker the page of each claim and the list of what is missing.
