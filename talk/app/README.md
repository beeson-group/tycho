# Tycho Talk

`app/` is an isolated workspace for the multi-user web app of Tycho Talk, in `talk/` of `beeson-group/tycho`. Keep `theme/` and `src/editor/` free of React and Convex dependencies so deck bundles stay small on slow machines.

## Local development

Install dependencies inside `app/`, build the Progressive Web App (PWA) client, and start the server with local development sign-in enabled.

```sh
npm --prefix app ci
npm --prefix app run build
TYCHO_TALK_DEV_AUTH=1 TYCHO_TALK_ADMIN_LOGINS=you npm --prefix app run dev:server
```

Open `http://127.0.0.1:8787` to sign in and create a project. Every deployment setting is read from environment variables or Convex. See `app/ops/env.example` for a deployment example with caps for idle project eviction, export concurrency, warm Chrome tabs, upload and export sizes, and project size warnings, and read `app/server/config.ts` for all optional variables. The tile of a talk on the dashboard shows its first slide, drawn in a warm Chrome tab after each change of a file of the talk. A failed drawing is tried again after 30 s, and the dashboard asks for the tile every 3 s for a minute, then every 30 s until it is drawn. In Share, a person invited is listed as Invited until the invitation is accepted or declined, and the list is read again every 3 s while one is. Remove asks before it takes a person off the talk.

## Deployment on macOS

1. In `talk/` of a clone of `beeson-group/tycho`, build the theme and the web client (`npm ci && npm run vendor && npm run build && npm --prefix app ci && npm --prefix app run build`).
2. Install TinyTeX without root privileges so the server can run sandboxed TikZ compilation.

```sh
bash app/ops/install-tinytex.sh
```

3. Without `TYCHO_TALK_CONVEX_URL` in the settings file of step 4, the accounts and the projects are kept in `store.json` of the data folder, and this step is skipped. To keep them in Convex instead, install `convex-local-backend` (e.g. with Homebrew or the Convex release binary under `/opt/homebrew/bin/convex-local-backend`) and start it against `--local-storage /path/to/tycho-talk-data/convex/storage /path/to/tycho-talk-data/convex/db.sqlite3` on port `3210`, or let the LaunchAgent start it in step 6.
4. Create a mode-600 settings file outside the repository by copying `app/ops/env.example` and setting `TYCHO_TALK_DATA_DIR`, `TYCHO_TALK_PUBLIC_URL`, `TYCHO_TALK_INTERNAL_SECRET`, GitHub Open Authorization (OAuth) keys, GitHub App credentials, and backup targets (`TYCHO_TALK_RESTIC_REPOSITORY`, `TYCHO_TALK_BACKUP_SSH_TARGET`, `TYCHO_TALK_BACKUP_GITHUB_REPO`), as described under Backup and restore. Name the admins in `TYCHO_TALK_ADMIN_EXTERNAL_IDS` as `github:<numeric id>`, the `id` of `https://api.github.com/users/<login>`, rather than in `TYCHO_TALK_ADMIN_LOGINS`. A login can be renamed and then taken by someone else, and the numeric id cannot.
5. Isolate served decks on a second origin by setting `TYCHO_TALK_DECK_PORT` and `TYCHO_TALK_DECK_ORIGIN`, and public show links on a third by setting `TYCHO_TALK_SHOW_PORT` and `TYCHO_TALK_SHOW_ORIGIN`. Every project shares the deck origin, hence a project cookie lasts 1 h, and an editor open in the app is given a new one when its cookie has expired. The deck origin refuses show links once a show origin is set. Without a show origin, show links are served from the deck origin. With Tailscale Funnel, the dashboard is on `:8443`, the decks on `:10000`, and the show links on `:443`. When only a single hostname and port can be exposed, set `TYCHO_TALK_ALLOW_SHARED_DECK_ORIGIN=1` explicitly, though opened decks then share an origin with the dashboard and with each other.

```sh
tailscale funnel --bg --https=8443 http://127.0.0.1:8787
tailscale funnel --bg --https=10000 http://127.0.0.1:8788
tailscale funnel --bg --https=443 http://127.0.0.1:8789
```
6. Generate the LaunchAgents for the Node server and the nightly backup job with the first command below. When `TYCHO_TALK_CONVEX_URL` is set in the settings file, a LaunchAgent for the local Convex backend is generated as well. Load this LaunchAgent first, with the second block, in which `CONVEX_SELF_HOSTED_URL` and `CONVEX_SELF_HOSTED_ADMIN_KEY` are set to deploy the Convex functions and `TYCHO_TALK_INTERNAL_SECRET`. Then load the other two with `launchctl`, and check `/api/health`.

```sh
node app/ops/install-launchagents.mjs --data-dir /path/to/tycho-talk-data --env-file /path/to/server.env --write
```

```sh
launchctl bootstrap "gui/$(id -u)" ~/Library/LaunchAgents/org.beeson.tycho-talk-convex.plist
(cd app && export CONVEX_SELF_HOSTED_URL=http://127.0.0.1:3210 CONVEX_SELF_HOSTED_ADMIN_KEY=YOUR_CONVEX_ADMIN_KEY && npx convex deploy --yes && npx convex env set TYCHO_TALK_INTERNAL_SECRET YOUR_INTERNAL_SECRET)
```

```sh
launchctl bootstrap "gui/$(id -u)" ~/Library/LaunchAgents/org.beeson.tycho-talk-server.plist
launchctl bootstrap "gui/$(id -u)" ~/Library/LaunchAgents/org.beeson.tycho-talk-backup.plist
curl -fsS http://127.0.0.1:8787/api/health
```

To update the server, pull the clone and run `node app/ops/deploy.mjs` in its `talk/` folder, or `node app/ops/deploy.mjs --dry-run` to print the steps without a change. The clone is then built, its LaunchAgents are written, and those already loaded are reloaded. The data folder and the settings file are read from the installed LaunchAgent of the server, and the deploy stops when `--data-dir` or `--env-file` names another path. When `/api/health` does not answer with the theme version of the clone within 60 s after a move from another clone, the LaunchAgents of the other clone are written back and reloaded. After an update in place, there is no other clone to go back to, hence the failure is only reported. The theme of the version served until then is kept as a release in `TYCHO_TALK_THEMES_DIR`, by default `themes/` in the data folder, for the projects pinned to it. To move the server from another clone, run the same command in the new clone, and the clone named in the installed LaunchAgent of the server is taken as the previous one.

A LaunchAgent of Convex that is left on a server without `TYCHO_TALK_CONVEX_URL` is booted out and removed at a deploy.

## Backup and restore

Each night at 03:15, `app/ops/backup.mjs` is run with the settings file from the LaunchAgent of the backup. The data folder is then copied to each target that is set in the settings file.

| Setting | Target | Left out |
| --- | --- | --- |
| `TYCHO_TALK_RESTIC_REPOSITORY` | A restic repository, with one snapshot per night | `exports/` |
| `TYCHO_TALK_BACKUP_SSH_TARGET` | A folder of another machine, copied with rsync over SSH | `exports/` |
| `TYCHO_TALK_BACKUP_GITHUB_REPO` | A GitHub repository, with one commit per night | `exports/`, videos, files over 5 MiB, and the `.git` folders of the talks |

The files of `exports/` are written again on demand. The Convex database is copied as a snapshot taken with `sqlite3`, never as the live file. The report of each run is written to `~/Library/Logs/tycho-talk-backup.log`, and the run exits with status 1 when a target failed.

A restic repository is created once with `restic init`. Write the variables that restic reads, e.g. `RESTIC_PASSWORD_FILE`, into the settings file as well. Keep a copy of the password of the repository outside the server, since the repository cannot be read without it. The settings file and the keys named in it are not part of a backup.

To restore, run the command below with the path of a new or empty folder. The newest snapshot of the restic repository is written into this folder, whatever the path of the data folder was on the machine of the backup.

```sh
node --env-file=/path/to/server.env app/ops/backup.mjs --restore /path/to/restored-data
```

To serve the restored data, boot out the LaunchAgent of the server, move the restored folder to the path of `TYCHO_TALK_DATA_DIR`, and bootstrap the LaunchAgent again.

## Offline editing

The app keeps only its own page in the browser, and nothing of a project or of an account. Offline, the message that the server cannot be reached is shown. At a sign-out in one tab, the other open tabs of the app are sent to the sign-in page.

To edit a project offline, download it with the CLI described below while you are online:

```sh
node app/cli/tycho-talk.mjs open my-talk
```

Name the project by its slug, as `tycho-talk list` prints it, by its title, or by its slug without the code at its end, e.g. `my-talk` for `my-talk-3f9a1c`. When the name fits several projects, or none, the slugs of the candidates are printed.

`tycho-talk open` writes every file of a commit of the project, apart from videos over 10 MB. The same files are listed in the Files drawer of the app. `tycho-talk open` also writes `theme/` and `brand/` of the theme version of the project, and `styles/beeson-tikz.sty`, which is needed to compile TikZ figures. The three are listed in the `.gitignore` of the folder, and `tycho-talk sync` leaves them out, as it leaves out `tex.js`, which the editor writes. Offline, run `node theme/edit.mjs` in the folder, and edit and present the deck as in any talk folder. Back online, run `tycho-talk sync` in the folder.

At each sync, a copy of each text file is kept in `.slides-sync/base/`. A file changed only in the folder is uploaded, and a file changed only in the app is downloaded. A new file of the folder is uploaded when it is in a folder of the project, e.g. `figures/`, `media/`, or `demo/`. A file changed in both is merged line by line against this copy, and every byte outside the changed lines is kept. When the two changed different lines, the merge is uploaded. When they changed the same lines in a project linked to a repository, you are asked for the name of a new branch, by default the last word of your name and `/offline`, e.g. `vestini/offline`. The files of the app are then committed and pushed to the linked branch, as with Commit and Push in the Git drawer. Your files are committed onto the new branch from the commit of the project at the last sync, and pushed as well. The files of the app are then written into the folder. Merge the new branch into the linked branch in the repository, e.g. in a pull request on GitHub, and resolve the conflicts there. Then press Pull in the Git drawer of the app. When the files of the app cannot be pushed, e.g. after commits were pushed to the repository that the app has not pulled, a branch is not made, and the files are left as they are. Press Pull and Push in the Git drawer, then run `tycho-talk sync` again. Without a terminal, pass the name with `tycho-talk sync --branch NAME`, and until then the files are left as they are. In a project without a repository, your files are set aside in `.slides-sync/conflicts/`, and you copy your edits into the deck by hand.

`tycho-talk sync` exits with status 2 while you still have something to do, i.e. when it pushed a branch for you to merge, set files aside, left them for `--branch`, or could not reach the server. It exits with status 1 on an error.

## Migrating existing talks

Prepare a content-only project folder outside `TYCHO_TALK_DATA_DIR/projects` from an existing talk repository while preserving its git history and keeping customized files outside the template. Unmodified template files matching blob hashes of the template are stripped, while customized files under `theme/` or `brand/` trigger a shadowed-file warning so you can move them into `styles/`, `figures/`, or `media/` and update `index.html`. The source repository is not modified, and you can pass `--commit` once satisfied. While a symbolic link or a submodule is left in the migrated folder, nothing is committed and the command exits with an error, since both are refused by the web app at a pull. Replace each reported link with the file it points to, and each submodule with its files, then commit.

```sh
node --experimental-strip-types app/ops/migrate-talks.mjs --source /path/to/talk --dest /path/to/migrated-talk --theme-version 0.9.0-beta.2 --commit
```

Push the migrated branch to GitHub, create a project in the web app, link the repository in the Git drawer, and pull. Pull before you edit the new project, since its files are replaced with the remote branch only while they are unchanged since the project was created. Otherwise, the files are saved on a conflict branch, and the remote branch is not taken.

## Laptop CLI for coding agents

The command-line interface (CLI) in `app/cli/tycho-talk.mjs` needs only Node.js 20 or later with zero external dependencies. Create your token with CLI tokens… in the menu of your account, on the dashboard or in Admin. Pass your personal token on standard input with `--token-stdin`, or set `TYCHO_TALK_CLI_TOKEN` in the environment, rather than putting the secret on the command line.

```sh
printf '%s\n' YOUR_CLI_TOKEN | node app/cli/tycho-talk.mjs login --server https://your-server:8443 --token-stdin
node app/cli/tycho-talk.mjs list
node app/cli/tycho-talk.mjs open my-talk
node app/cli/tycho-talk.mjs sync
node app/cli/tycho-talk.mjs check --changed
```
