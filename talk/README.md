# tycho.talk

Our tool for talks as HTML slides, built on [reveal.js](https://revealjs.com/).

## Making a talk

Talks are made from our template, [beeson-group/tycho-talk](https://github.com/beeson-group/tycho-talk), which contains your slides and a launcher, without the editor and the theme. This folder is where the editor and the theme themselves are developed.

## Contributing

If you want to help us with improving this tool, here is how you can get set up:

1. Install [git](https://git-scm.com/downloads), [Node.js](https://nodejs.org/) version 22 or later (which comes with npm), and [Google Chrome](https://www.google.com/chrome/) (used by tests and exports).
2. Clone the repository, and move into its `talk/` folder.
   ```sh
   gh repo clone beeson-group/tycho
   cd tycho/talk
   ```
3. Install dependencies. You should run the last command (`npm run build`) again after every change in `src/`.
   ```sh
   npm ci && npm run vendor && npm run build
   ```
4. Typecheck and the test suite.
   ```sh
   npm run typecheck
   npm test -- test/editor-keys.test.mjs
   ```

Before you open a pull request, please also read [AGENTS.md](AGENTS.md) and our group's [contributing guide](https://github.com/beeson-group/.github/blob/main/CONTRIBUTING.md).

## License

The code itself and the `beeson` theme are [AGPL-3.0](LICENSE), copyright of the tycho.talk Authors listed in [AUTHORS](AUTHORS). The slides of a talk made with them are not covered by this license, as written in the exception for talks in [NOTICE](NOTICE). The Princeton and group logo in `brand/` are trademarks and are NOT COVERED by this license. See [brand/NOTICE.md](brand/NOTICE.md) for more information.
