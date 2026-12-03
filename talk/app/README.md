# Slides Web App

`app/` is an isolated workspace for the multi-user web app of `beeson-group/slides`. Keep `theme/` and `src/editor/` free of React and Convex dependencies so deck bundles stay small on slow machines.

## Local development

Install dependencies inside `app/`, build the Progressive Web App (PWA) client, and start the server with local development sign-in enabled.

```sh
npm --prefix app ci
npm --prefix app run build
SLIDES_DEV_AUTH=1 SLIDES_ADMIN_LOGINS=you npm --prefix app run dev:server
```

Open `http://127.0.0.1:8787` to sign in and create a project. Every deployment setting is read from environment variables or Convex. See `app/ops/env.example` for a deployment example with caps for idle project eviction, export concurrency, warm Chrome tabs, upload and export sizes, and project size warnings, and read `app/server/config.ts` for all optional variables.

## Deployment on macOS

1. Install app dependencies and build the web client (`npm --prefix app ci && npm --prefix app run build`).
2. Install TinyTeX without root privileges so the server can run sandboxed TikZ compilation.

```sh
bash app/ops/install-tinytex.sh
```

3. Install `convex-local-backend` (e.g. with Homebrew or the Convex release binary under `/opt/homebrew/bin/convex-local-backend`) and start it against `--local-storage /path/to/slides-data/convex/storage /path/to/slides-data/convex/db.sqlite3` on port `3210`, or let the LaunchAgent start it in step 6.
4. Create a mode-600 settings file outside the repository by copying `app/ops/env.example` and setting `SLIDES_DATA_DIR`, `SLIDES_PUBLIC_URL`, `SLIDES_INTERNAL_SECRET`, GitHub Open Authorization (OAuth) keys, GitHub App credentials, and backup targets (`SLIDES_RESTIC_REPOSITORY`, `SLIDES_BACKUP_SSH_TARGET`, `SLIDES_BACKUP_GITHUB_REPO`). Name the admins in `SLIDES_ADMIN_EXTERNAL_IDS` as `github:<numeric id>`, the `id` of `https://api.github.com/users/<login>`, rather than in `SLIDES_ADMIN_LOGINS`. A login can be renamed and then taken by someone else, and the numeric id cannot.
5. Isolate served decks on a second origin by setting `SLIDES_DECK_PORT` and `SLIDES_DECK_ORIGIN`, and public show links on a third by setting `SLIDES_SHOW_PORT` and `SLIDES_SHOW_ORIGIN`. Every project shares the deck origin, hence a project cookie lasts 1 h, and the deck origin refuses show links once a show origin is set. Without a show origin, show links are served from the deck origin. With Tailscale Funnel, the dashboard is on `:8443`, the decks on `:10000`, and the show links on `:443`. When only a single hostname and port can be exposed, set `SLIDES_ALLOW_SHARED_DECK_ORIGIN=1` explicitly, though opened decks then share an origin with the dashboard and with each other.

```sh
tailscale funnel --bg --https=8443 http://127.0.0.1:8787
tailscale funnel --bg --https=10000 http://127.0.0.1:8788
tailscale funnel --bg --https=443 http://127.0.0.1:8789
```
6. Generate the LaunchAgents for the local Convex backend, the Node server, and the nightly backup job, load them with `launchctl`, set `CONVEX_SELF_HOSTED_URL` and `CONVEX_SELF_HOSTED_ADMIN_KEY` to deploy the Convex functions and `SLIDES_INTERNAL_SECRET`, and check `/api/health`.

```sh
node app/ops/install-launchagents.mjs --data-dir /path/to/slides-data --env-file /path/to/server.env --write
launchctl bootstrap "gui/$(id -u)" ~/Library/LaunchAgents/org.beeson.slides-convex.plist
(cd app && export CONVEX_SELF_HOSTED_URL=http://127.0.0.1:3210 CONVEX_SELF_HOSTED_ADMIN_KEY=YOUR_CONVEX_ADMIN_KEY && npx convex deploy --yes && npx convex env set SLIDES_INTERNAL_SECRET YOUR_INTERNAL_SECRET)
launchctl bootstrap "gui/$(id -u)" ~/Library/LaunchAgents/org.beeson.slides-server.plist
launchctl bootstrap "gui/$(id -u)" ~/Library/LaunchAgents/org.beeson.slides-backup.plist
curl -fsS http://127.0.0.1:8787/api/health
```

## Offline copies

A project saved for offline use is kept in the browser, in a cache of the signed-in account. Since a session cannot be checked while the browser is offline, these copies can be read by anyone with the same browser profile. They are deleted at a sign-out, at the sign-in of another account, when the project is refused by the server, and when four newer projects are saved. At a sign-out in one tab, the other open tabs of the app are sent to the sign-in page.

## Migrating existing talks

Prepare a content-only project folder outside `SLIDES_DATA_DIR/projects` from an existing talk repository while preserving its git history and keeping customized files outside the template. Unmodified template files matching blob hashes of the template are stripped, while customized files under `theme/` or `brand/` trigger a shadowed-file warning so you can move them into `styles/`, `figures/`, or `media/` and update `index.html`. The source repository is not modified, and you can pass `--commit` once satisfied. While a symbolic link or a submodule is left in the migrated folder, nothing is committed and the command exits with an error, since both are refused by the web app at a pull. Replace each reported link with the file it points to, and each submodule with its files, then commit.

```sh
node --experimental-strip-types app/ops/migrate-talks.mjs --source /path/to/talk --dest /path/to/migrated-talk --theme-version 0.9.0-beta.2 --commit
```

Push the migrated branch to GitHub, create a project in the web app, link the repository in the Git drawer, and pull. Pull before you edit the new project, since its files are replaced with the remote branch only while they are unchanged since the project was created. Otherwise, the files are saved on a conflict branch, and the remote branch is not taken.

## Laptop CLI for coding agents

The command-line interface (CLI) in `app/cli/slides.mjs` needs only Node.js 20 or later with zero external dependencies. Pass your personal token on standard input with `--token-stdin`, or set `SLIDES_CLI_TOKEN` in the environment, rather than putting the secret on the command line.

```sh
printf '%s\n' YOUR_CLI_TOKEN | node app/cli/slides.mjs login --server https://your-server:8443 --token-stdin
node app/cli/slides.mjs list
node app/cli/slides.mjs open my-talk
node app/cli/slides.mjs sync
node app/cli/slides.mjs check --changed
```
