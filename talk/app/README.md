# Slides Web App

`app/` is an isolated workspace for the multi-user web app of `beeson-group/slides`. Keep `theme/` and `src/editor/` free of React and Convex dependencies so deck bundles stay small on slow machines.

## Local development

Install dependencies inside `app/`, build the Progressive Web App (PWA) client, and start the server with local development sign-in enabled.

```sh
npm --prefix app ci
npm --prefix app run build
SLIDES_DEV_AUTH=1 SLIDES_ADMIN_LOGINS=you npm --prefix app run dev:server
```

Open `http://127.0.0.1:8787` to sign in and create a project. Every deployment setting is read from environment variables or Convex. See `app/ops/env.example` for all variables, including caps for idle project eviction, export concurrency, warm Chrome tabs, upload and export sizes, and project size warnings.

## Deployment on macOS

1. Install app dependencies and build the web client (`npm --prefix app ci && npm --prefix app run build`).
2. Install TinyTeX without root privileges so the server can run sandboxed TikZ compilation.

```sh
bash app/ops/install-tinytex.sh
```

3. Install `convex-local-backend` (e.g. with Homebrew or the Convex release binary under `/opt/homebrew/bin/convex-local-backend`) and start it against `--local-storage /path/to/slides-data/convex/storage /path/to/slides-data/convex/db.sqlite3` on port `3210`, or let the LaunchAgent start it in step 6.
4. Create a mode-600 settings file outside the repository by copying `app/ops/env.example` and setting `SLIDES_DATA_DIR`, `SLIDES_PUBLIC_URL`, `SLIDES_INTERNAL_SECRET`, GitHub Open Authorization (OAuth) keys, GitHub App credentials, and backup targets (`SLIDES_RESTIC_REPOSITORY`, `SLIDES_BACKUP_SSH_TARGET`, `SLIDES_BACKUP_GITHUB_REPO`).
5. Isolate served decks on a second origin by setting `SLIDES_DECK_PORT` and `SLIDES_DECK_ORIGIN` (e.g. Tailscale Funnel forwarding `:8443` to `127.0.0.1:8787` and `:10000` to `127.0.0.1:8788`). When only a single hostname and port can be exposed, set `SLIDES_ALLOW_SHARED_DECK_ORIGIN=1` explicitly, though opened decks then share an origin with the dashboard and with each other.
6. Generate the LaunchAgents for the local Convex backend, the Node server, and the nightly backup job, load them with `launchctl`, deploy the Convex functions and `SLIDES_INTERNAL_SECRET`, and check `/api/health`.

```sh
node app/ops/install-launchagents.mjs --data-dir /path/to/slides-data --env-file /path/to/server.env --write
launchctl bootstrap "gui/$(id -u)" ~/Library/LaunchAgents/org.beeson.slides-convex.plist
(cd app && npx convex deploy --url http://127.0.0.1:3210 --yes && npx convex env set --url http://127.0.0.1:3210 SLIDES_INTERNAL_SECRET YOUR_INTERNAL_SECRET)
launchctl bootstrap "gui/$(id -u)" ~/Library/LaunchAgents/org.beeson.slides-server.plist
launchctl bootstrap "gui/$(id -u)" ~/Library/LaunchAgents/org.beeson.slides-backup.plist
curl -fsS http://127.0.0.1:8787/api/health
```

## Migrating existing talks

Prepare a content-only project folder from an existing talk repository while preserving its git history and keeping custom files outside the template such as project backdrops. The source repository is not modified, and you can also pass `--commit` once satisfied.

```sh
node app/ops/migrate-talks.mjs --source /path/to/talk --dest /path/to/slides-data/projects/PROJECT_ID --theme-version 0.9.0-beta.2 --commit
```

Verify the resulting commit before pushing it to GitHub.

## Laptop CLI for coding agents

The command-line interface (CLI) in `app/cli/slides.mjs` needs only Node.js 20 or later with zero external dependencies. Pass your personal token on standard input with `--token-stdin`, or set `SLIDES_CLI_TOKEN` in the environment, rather than putting the secret on the command line.

```sh
printf '%s\n' YOUR_CLI_TOKEN | node app/cli/slides.mjs login --server https://your-server:8443 --token-stdin
node app/cli/slides.mjs list
node app/cli/slides.mjs open my-talk
node app/cli/slides.mjs sync
node app/cli/slides.mjs check --changed
```
