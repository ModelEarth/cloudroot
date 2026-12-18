On initial agent usage, invoke a sandbox using steps in support/python/PYTHON.md

Do not execute code external to this CloudRepos webroot.
Do not modify files external to this CloudRepos webroot.
Request permission when accessing externally residing config files.

## Start

"Start", "Start Website" and "Start CloudRoot" all begin here. Ask the user which way to run the site, with these two choices, then follow only the section for their choice:

1. CloudRoot for Cloudflare (recommended) - Port 3701
2. Vercel with older chat repo - Port 3700

If the request already names one (e.g. "Start CloudRoot 3701", "start cloudflare", "start vercel", "start chat"), skip the question and run that one.

Run all commands below from the ../CloudRoot folder.

With either choice, also start the voice bridge on port 3703, which answers the voice widget (engine/js/voice-chat.js) through the Claude Code CLI. On localhost the widget sends its questions to the bridge and not to the site's own port, so without it the widget says it can't reach Claude:

node engine/server/local-bridge.mjs

Check it with `lsof -iTCP:3703 -sTCP:LISTEN`. More details are in engine/README.md.

Once the site responds (e.g. `curl -s -o /dev/null -w "%{http_code}" http://localhost:3701/`), open it in a browser tab at the chosen port. Use Brave when it's installed, otherwise the default browser:

open -a "Brave Browser" http://localhost:3701

When "as kiosk" is requested (e.g. "Start CloudRoot as kiosk"), open it in a full-screen kiosk window instead, with no address bar or tabs:

open -na "Brave Browser" --args --kiosk --user-data-dir="$HOME/brave-kiosk" --no-first-run http://localhost:3701

The separate profile (`--user-data-dir`) lets the kiosk window open while Brave is already running. Cmd+Q closes it. More details are in "Kiosk Mode" in ../desktop/AGENTS.md.

When started from ../desktop/AGENTS.md, follow its browser guidance instead.

### 1. CloudRoot for Cloudflare (recommended) - Port 3701

This matches the cloud.model.earth deployment: one Cloudflare Worker serves the static site and the /api routes on the same origin. It doesn't use the chat submodule, which is too big for free Cloudflare.

cd worker && npm run dev

Site comes up at http://localhost:3701

- There's no build step: the site is served straight from the webroot, minus what .assetsignore leaves out (including chat), so edits show up on reload, and so do added, removed and renamed files and folders. Restart it after editing .assetsignore or _headers.
- The sign-in pages at /auth/ come from auth/out. If it's missing, build it with `cd auth && pnpm install && pnpm build`.
- If worker/node_modules is missing, run `npm install` in worker first.
- `npm run dev` reads secrets from the env file named in automation/paths.yaml (`env_file:`). A worker/.dev.vars file, if present, is used instead.
- As on Cloudflare, /api/save-file (the Markdown editor's save) returns 404.
- More details are in worker/README.md.

### 2. Vercel with older chat repo - Port 3700

This runs the site through the chat submodule's Next.js server, as deployed on Vercel. If chat is empty, run `git submodule update --init chat` and then `cd chat && pnpm install`.

NODE_OPTIONS=--max-old-space-size=8192 PORT=3700 node chat/server.mjs

Site comes up at http://localhost:3700

The Next.js dev server inside grows with each recompile, and with Node's default heap limit (about 4 GB) a long editing session ends in "JavaScript heap out of memory". The larger limit avoids that; restarting the server after a long session also frees the memory.

For sign-in, also run the CloudRoot Worker locally, which serves the sign-in API at http://localhost:3701/api:

cd worker && npm run dev

This is the same Worker as choice 1, so if choice 1 is already running, sign-in already works and the Worker doesn't need starting again.

## Builder bridge

"Start the builder bridge" (also "start bridge" or "start the DreamStudio bridge") starts the bridge that lets the scene builder page (project/builder, option 3 in its Generate 3D Scene section) send its prompt to the Claude Code CLI on this computer. The page shows this request with a Copy button, so the user doesn't have to run the command in another terminal.

First check whether it's already listening, and if so, just say it's ready:

lsof -iTCP:8787 -sTCP:LISTEN

Otherwise start it from the CloudRoot folder as a background process, so it keeps running:

node project/builder/bridge.mjs

Then check it answers (`curl -s -H "X-Scene-Builder: 1" http://localhost:8787/api/health`), and tell the user it's ready: on the builder page (for example http://cloudroot.localhost/project/builder/ or http://localhost:8787), turn on Enable Claude Code under Config and press Check connection. Builds are written to scenes/<topic>/<folder> (the topic is the location's goal, such as water, or the theme), and a new build moves the previous one to scenes/archive/<topic>/<folder><n>. When the scenes folder or a chosen scene isn't here, the bridge gets it from GitHub (ModelEarth/scenes): it clones the repo if it's missing, or pulls it (fast-forward only). The bridge accepts only pages on localhost and *.localhost, and needs the claude command installed and signed in.

"Stop the builder bridge" stops only that process.

## Pull

- **"pull"** or **"pull all"**: pull CloudRoot, every initialized submodule (listed in `.gitmodules`), and every git-ignored clone in this folder (`veil`, `data-pipeline`, `community-data` when present).
- **"pull [name]"**: pull only that repo.

The script's first line, `git pull --ff-only`, pulls CloudRoot itself. That updates the submodule commits CloudRoot records, but not the files checked out in each submodule, so the loop after it updates each submodule separately on its default branch (origin's HEAD on GitHub, usually `main`). Run from the CloudRoot folder; the loop uses `bash -c` since zsh doesn't split unquoted variables:

```bash
git pull --ff-only
bash -c '
for p in $(git config -f .gitmodules --get-regexp "^submodule\..*\.path$" | awk "{print \$2}"); do
  [ -e "$p/.git" ] || { echo "$p: not initialized"; continue; }
  [ -z "$(git -C "$p" status --porcelain)" ] || { echo "$p: uncommitted changes, skipped"; continue; }
  start=$(git -C "$p" rev-parse --short HEAD)
  git -C "$p" fetch -q origin || { echo "$p: fetch failed"; continue; }
  git -C "$p" remote set-head origin -a >/dev/null 2>&1
  def=$(git -C "$p" symbolic-ref --short -q refs/remotes/origin/HEAD); def=${def#origin/}; def=${def:-main}
  branch=$(git -C "$p" symbolic-ref --short -q HEAD)
  if [ -z "$branch" ]; then
    git -C "$p" merge-base --is-ancestor HEAD origin/$def || { echo "$p: detached HEAD has commits not on origin/$def, skipped"; continue; }
    git -C "$p" checkout -q $def
  elif [ "$branch" != "$def" ]; then
    echo "$p: on branch $branch, skipped"; continue
  fi
  git -C "$p" merge --ff-only -q origin/$def || { echo "$p: cannot fast-forward"; continue; }
  end=$(git -C "$p" rev-parse --short HEAD)
  [ "$start" != "$end" ] && echo "$p: $start -> $end ($(git -C "$p" rev-list --count $start..$end) commits)"
done
for p in */; do
  p=${p%/}
  [ -d "$p/.git" ] && git check-ignore -q "$p" && { git -C "$p" pull --ff-only -q && echo "$p: pulled" || echo "$p: pull failed"; }
done
true'
git status --short
```

- Report each submodule that moved, using the commit checked out before the pull and the one after, as the script prints. Don't compare the local branch before and after: it's often older than the detached commit that was checked out.
- Report anything skipped or failed, and ask before resolving it. For a skipped detached HEAD or a failed fast-forward, merge rather than reset, so no local commits are lost.
- Afterwards, `git status` shows ` M <submodule>` for each submodule now newer than the commit CloudRoot records. Don't commit those pointer updates unless asked.
- **Repository not found** on a fetch or pull usually means the wrong `gh` account is active. Run `gh auth status`, switch with `gh auth switch --user <account>` to the account for that repo's owner (e.g. ModelEarth), and retry.

## Push

- Pushing a submodule includes this webroot's pointer to it: when asked to push (or commit and push) changes in a submodule, commit and push them in the submodule first, then commit and push the updated submodule pointer in this repo, unless asked not to update the webroot. Commit only that pointer, not other pending changes here.
- A plain "pull" is different: it leaves pointer updates uncommitted (see Pull above).

## Deploy

Deploying to Cloudflare and to Vercel is simply pushing to `main` on GitHub. GitHub Actions deploys cloud.model.earth (.github/workflows/deploy-worker.yml), and Vercel builds the chat submodule.

Before pushing, show the user what will be committed and confirm, since a push publishes the live site. Don't run `npx wrangler deploy` locally: it skips the secrets the workflow pushes from GitHub. More details are in README.md.

The Veil (veil/, a separate clone of a private repo) also deploys as its own Vercel site. Its setup is in veil/AGENTS.md.

## Git Commits

Never add attribution for Claude or any other AI agent to commits or pull requests: no co-authored-by lines and no "Generated with" text.
