---
name: refine-slides
description: Use when someone wants existing slides tightened, shortened, cleaned up, polished, fixed, or reviewed.
---

# Refine existing slides

Run `npm run check`, then read the steps sheets `check/steps-dark-NN.png` and `check/steps-light-NN.png` of each slide, since the check does not see text that overlaps a figure, the footnote, or the running head.

First list the problems, slide by slide, before you change anything. Look for text cut off or close to a figure, a figure invisible or boxed in one mode, a figure without a caption, formulas in red, a repeated heading, more than about 50 words, and hand-written `style` attributes. Fix them with the classes `for-dark`, `for-light`, `white-figure`, `invert`, `narrow`, `wide`, `figure`, and `split`.

When the talk is too long, move the slides that the main point does not need behind the closing slide as backup slides. Do not change a number, claim, or formula, and write each changed sentence in the active voice of the `c-slides` skill.

End with `npm run check`. Then report, per slide, what you changed, what you moved, and what the speaker still decides.
