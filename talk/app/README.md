# Slides Web App

This isolated workspace provides the multi-user web app for `beeson-group/slides`. Keep `theme/` and `src/editor/` free of React and Convex dependencies so deck bundles stay small on slow machines.

## Local development

Install dependencies inside `app/`, build the Progressive Web App (PWA) client, and start the server with local development login enabled.

```sh
npm --prefix app ci
npm --prefix app run build
SLIDES_DEV_AUTH=1 SLIDES_ADMIN_LOGINS=you npm --prefix app run dev:server
```

Open `http://127.0.0.1:8787` to sign in and create a project. Every deployment setting is read from environment variables or Convex. See `app/ops/env.example` for all supported variables, including resource caps for idle project eviction, export concurrency, warm Chrome tabs, upload limits, and project size warnings.

## Deployment on macOS

Install TinyTeX for server-side TikZ compilation without root privileges.

```sh
bash app/ops/install-tinytex.sh
```

Copy `app/ops/env.example` to a mode-600 environment file outside the repository, fill in GitHub Open Authorization (OAuth) credentials, GitHub App credentials, and backup targets, then generate the LaunchAgents for the local Convex backend, the Node server, and the nightly backup job.

```sh
node app/ops/install-launchagents.mjs --data-dir /path/to/slides-data --env-file /path/to/server.env --write
```

## Migrating existing talks

Prepare a clean-cut content-only project folder from an existing talk repository while preserving git history.

```sh
node app/ops/migrate-talks.mjs --source /path/to/talk --dest /path/to/slides-data/projects/PROJECT_ID --theme-version 0.9.0-beta.2 --commit
```

Verify the resulting commit before pushing it to GitHub.

## Laptop CLI for coding agents

The command-line interface (CLI) in `app/cli/slides.mjs` needs only Node.js 20 or later with zero external dependencies.

```sh
node app/cli/slides.mjs login --server https://your-server:8443 --token YOUR_CLI_TOKEN
node app/cli/slides.mjs list
node app/cli/slides.mjs open my-talk
node app/cli/slides.mjs sync
node app/cli/slides.mjs check --changed
```
