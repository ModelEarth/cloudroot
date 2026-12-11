# CloudRoot Worker

One Cloudflare Worker serves **https://cloud.model.earth**: the website and
its API on the same origin. There is no separate API host.

```
browser ──> cloud.model.earth ──┬─ /api/*      Worker code (src/)
                                └─ everything  static files, straight from
                                   else        the webroot + submodules
```

Pages call `/api/...` on their own origin, so they need no CORS entry.
GitHub Actions builds the sign-in pages, pushes config from GitHub secrets
into the Worker, and deploys on every push to `main`.

## Static files

`wrangler.toml`'s `[assets]` serves the webroot itself (`directory = ".."`),
with the submodules checked out. There's no build step: the files are
uploaded as they are. [`../.assetsignore`](../.assetsignore) (same syntax as
`.gitignore`) leaves out `chat/` (Next.js, deployed to Vercel), servers and
tooling (`worker/`, and most of `tonic/`, `automation/` and `support/`),
dot-files, `node_modules` and key files. The deploy workflow doesn't check
out `chat/` at all.

The `auth` submodule is a Next.js app, so only its **static export**
(`auth/out`, from `pnpm build` in `auth/`) is published, and the Worker
serves it at `/auth/` (`serveAuthExport` in `src/index.js`). Every one of its
pages is a client component calling `/api/auth`, so no Next.js server is
needed.

`run_worker_first` sends `/api/*`, `/ingest/*` and `/auth/*` to the Worker
code; every other path is served straight from the files.

## API

| Path | Purpose | Source |
|---|---|---|
| `POST /api/chat` | LLM proxy (Anthropic, OpenAI), with the team passphrase | `src/chat.js` |
| `POST /api/voice-chat` | The voice widget, with the team passphrase | `engine/worker/voice-chat-api.js` |
| `GET /api/voice-chat/status`, `POST /api/voice-chat/transcribe` | The voice widget's speech to text (Whisper on Workers AI, the `AI` binding) for browsers without their own, such as Brave, with the team passphrase | `engine/worker/voice-chat-api.js` |
| `GET /api/key-status`, `/api/server-keys` | Which provider keys the Worker holds (ids only) | `src/keys.js` |
| `GET /api/public-key` | Public JWK of `BROWSER_ENCRYPTION_PRIVATE_KEY` (404 when unset) | `src/keys.js` |
| `POST /api/validate-key` | Checks a provider key against the provider's API | `src/keys.js` |
| `POST /api/team-passphrase` | Trades the team passphrase for a cookie page scripts can't read (`DELETE` clears it) | `../engine/shared/passphrase.js` |
| `/api/auth/*` | Sign-in (BetterAuth): sign-up, sign-in, sign-out, session, OAuth callbacks | `src/auth/` |
| `GET /api/auth/configured-providers`, `/api/auth/db-status` | Which social providers are set up; database status | `src/auth/` |
| `GET /api/oauth/:provider?redirect=`, `/api/oauth/relay` | Social sign-in by navigation, for pages on other origins | `src/auth/` |
| `GET /api/cms/auth`, `/api/cms/callback` | GitHub sign-in popup for Sveltia CMS and localsite's content tools (needs `CMS_GITHUB_CLIENT_ID`, `CMS_GITHUB_CLIENT_SECRET`) | `src/cms-auth.js` |
| `GET /api/cms/status` | `{"github": true}` once that sign-in is set up; readable from any origin | `src/cms-auth.js` |
| `GET /api/health`, `/api/models`; `POST /api/generate/text`, `image`, `video`, `3d`; `GET /api/generate/video/:id`; `POST /api/upload/tripo`; `GET /api/proxy/model` | Arts Engine API, using the visitor's own keys | `requests/engine/worker/engine.js` |
| `POST /ingest/:WEBHOOK_SECRET` | Transcript webhook from the TranscripTonic extension: opens a PR in `ARCHIVIST_REPO` (needs `WEBHOOK_SECRET`, `ARCHIVIST_TOKEN`) | `tonic/src/` (submodule; only its README page is published) |

`/api/server-keys`, `/api/public-key` and `/api/validate-key`
mirror the routes in `chat/server.mjs`, so the `keys` widget and
`requests/engine` work unchanged. The Arts Engine routes are a JavaScript
port of `requests/engine/rust-api`, kept in the `requests` submodule beside
it; locally the engine page still uses the Rust backend on port 8082.
Unlike rust-api, they don't use the Worker's own keys on their own: each
request carries the visitor's key. The exception is Gemini: typing the
`ARTS_ENGINE_PASSPHRASE` secret (12+ characters) as the Gemini key uses the
Worker's `GEMINI_API_KEY` instead. Both are synced from the env file by
`automation/sync-config.sh`. `/api/save-file` (localsite's Markdown
editor) writes to local disk, so it stays local-only; on Cloudflare it
returns 404 and the editor falls back to copying to the clipboard.

`/api/chat` and `/api/voice-chat` spend the site's own LLM keys, so
each request needs the `TEAM_PASSPHRASE` secret (12+ characters) in the
`X-Team-Passphrase` header (`engine/shared/passphrase.js`). Without it
they reply 401; until the secret is set, 503. The voice widget
(`engine/js/voice-chat.js`) asks for it once and keeps it in the
browser's localStorage as `team-passphrase`, for every tab on that
site, where other pages can read it too. Locally the widget uses the
Claude Code CLI bridge (`engine/server/local-bridge.mjs`) instead.

`/api/voice-chat` answers with Claude, then `GEMINI_API_KEY` when
Claude can't (invalid key, no credits, busy), and says why on the page.
When both fail, or a visitor has no passphrase, the widget uses an AI key
the visitor saved on `/keys/` in that browser (Claude, Gemini, OpenAI,
xAI, Groq, Perplexity or Pollinations, trying the next one if one fails),
sent in the `X-Provider-Name` / `X-Provider-Key` headers. Those requests need no
passphrase, since they don't spend the site's keys. Without a saved key,
the page says one can be added there.

With the passphrase, Claude in the voice widget can also look at the
site's code, which it reads from GitHub since the Worker has no files of
its own to read (`src/site-code.js`). Paths are as on the site:
`veil/...` is the DesktopFolders/veil repo, a submodule's folder is its
repo (from `.gitmodules`), and the rest is CloudRoot. Asked for a change
under `veil/`, it opens a pull request on a new branch of
DesktopFolders/veil, which changes nothing until someone merges it. Both
use the `VEIL_REPO_TOKEN` secret, the token the deploy clones The Veil
with: reading The Veil needs it, and pull requests need it to have
Contents and Pull requests read and write on DesktopFolders/veil.
Without a token, only the public repos can be read, and GitHub allows
60 calls an hour. A visitor using their own Claude key gets the same
tools if they've also entered the passphrase.

The Veil's API gets only the game's own keys (`GAME_ENV` in
`src/veil.js`), not the site's other secrets such as `OPENAI_API_KEY`.

## Sign-in

`src/auth/` runs BetterAuth on the Worker, rebuilt from chat's Next.js
routes (see `auth/PLAN.md`). The sign-in pages are the `auth` submodule at
`/auth/`, and localsite's sign-in widget loads `/auth/js/auth-plugin.js`
(set in `support/site/config.yaml`).

- **Without `POSTGRES_URL`**: BetterAuth runs stateless, keeping the session
  in an encrypted cookie. Social sign-in works; email/password is off.
- **With `POSTGRES_URL`**: users, sessions and accounts are stored in
  Postgres, and email/password is on.

Social providers turn on individually once both `<PROVIDER>_CLIENT_ID` and
`<PROVIDER>_CLIENT_SECRET` are set. Register each OAuth app's callback as
`https://cloud.model.earth/api/auth/callback/<provider>`
(e.g. `.../callback/github`).

### CMS sign-in

`src/cms-auth.js` signs editors in to GitHub for Sveltia CMS and localsite's
content tools (`localsite/edit/`), using the popup handshake Sveltia expects
from an external OAuth client. Point the CMS at it with `auth_base_url` and
`auth_endpoint` in the `cms:` block of `support/site/config.yaml`.

It uses its own GitHub OAuth app, `CMS_GITHUB_CLIENT_ID` /
`CMS_GITHUB_CLIENT_SECRET`, with the callback
`https://cloud.model.earth/api/cms/callback`. GitHub's authorization page
shows that app's name ("Authorize Model Earth CMS"). The token is only posted
to this origin or one in `ALLOWED_ORIGINS`.

`GET /api/cms/status` returns `{"github": true}` once both values are set, and
`false` until then. It sends `Access-Control-Allow-Origin: *`, so
`localsite/edit/` on any site can check it on load and offer its setup steps.

### Password hashing in Postgres

The free Workers plan allows 10 ms of CPU per request, and that counts only
time the Worker spends computing, not time spent waiting on the database. So
passwords are hashed inside Postgres with pgcrypto's bcrypt
(`crypt(password, gen_salt('bf', 10))`): the Worker sends the password, waits
for the result, and continues in the same request (`src/auth/password.js`).

Older chat accounts held BetterAuth's default scrypt hashes. The Worker still
accepts one (checked once with `node:crypto`, then rewritten as bcrypt), but
the Neon database started empty, so it shouldn't hold any. That check is
CPU-heavy and could exceed the free plan's limit.

bcrypt reads only the first 72 bytes of a password.

### Database

`POSTGRES_URL` picks the driver (`src/auth/db.js`):

- **Neon** (`*.neon.tech`): Neon's serverless driver over HTTP. Recommended.
- **Any other Postgres, e.g. Supabase**: postgres.js over a TCP socket, one
  connection per request. For Supabase, use the connection pooler URL
  (port 6543); the direct `db.<project>.supabase.co` host is IPv6-only on
  newer projects.

Setup, once per database: `node automation/setup-neon.mjs` (see
[automation/README.md](../automation/README.md#setup-neonmjs)) does all
three steps. By hand:

1. Create the database (Neon: a new project; copy its connection string).
2. Run `auth/db/0001_create_better_auth_tables.sql`, then
   `auth/db/0002_enable_pgcrypto.sql`.
3. Put the connection string in your env file as `AUTH_POSTGRES_URL` and run
   `./automation/sync-config.sh`, which stores it as the `POSTGRES_URL`
   secret (or use `gh secret set POSTGRES_URL`), then redeploy.

**The Worker's database is the Neon project `cloudroot`, the user
database.** chat signs in against it too, as `AUTH_POSTGRES_URL`, and hashes
passwords the same way (`chat/lib/auth/password.ts`). chat's own data is in
a separate Neon project, `chat`, which chat reads as `CHAT_POSTGRES_URL`
(`automation/setup-neon-chat.mjs`; on Vercel it's duplicated as
`POSTGRES_URL`, the standard name Vercel's Postgres integrations use). In
the env file the user database is `AUTH_POSTGRES_URL`, which
`sync-config.sh` sends as this Worker's `POSTGRES_URL` secret; the env
file's own `POSTGRES_URL` is synced only with `--database`.

## Config

Non-secret settings are in `wrangler.toml` `[vars]`:

- `ALLOWED_ORIGINS`: other origins whose pages may call the API from a
  browser, with cookies (e.g. `https://model.earth`). Same-origin pages need
  no entry.

Secrets come from GitHub secrets, and `deploy-worker.yml` uploads them with
each deploy (`wrangler deploy --secrets-file`). Unset GitHub secrets are
skipped, so a value set directly with `wrangler secret put` isn't
overwritten.

| Worker secret | GitHub secret | Needed for |
|---|---|---|
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` | same | `/api/chat` (`ANTHROPIC_API_KEY` also `/api/voice-chat`) |
| `TEAM_PASSPHRASE` | same | `/api/chat`, `/api/voice-chat` (12+ chars) |
| `BETTER_AUTH_SECRET` | same | all sign-in (min 32 chars), and signing the team passphrase's cookie |
| `POSTGRES_URL` | same | email/password sign-in, stored users |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | `GH_CLIENT_ID`, `GH_CLIENT_SECRET` | GitHub sign-in (GitHub reserves the `GITHUB_` prefix) |
| `GOOGLE_`, `MICROSOFT_`, `LINKEDIN_`, `DISCORD_`, `FACEBOOK_` + `CLIENT_ID` / `CLIENT_SECRET` | same | each social provider |
| `BROWSER_ENCRYPTION_PRIVATE_KEY` | same | `/api/public-key` and opening visitors' encrypted keys. A PKCS#8 PEM: `openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048`. Replacing it makes saved keys unreadable, so visitors must enter them again. |
| `CMS_GITHUB_CLIENT_ID`, `CMS_GITHUB_CLIENT_SECRET` | same | `/api/cms/*`, the CMS's GitHub sign-in |
| `VEIL_REPO_TOKEN` | same | the voice widget reading the site's code and opening pull requests on DesktopFolders/veil (also clones The Veil in the deploy) |

The deploy itself needs `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.
The token needs Workers Scripts edit, plus Workers Routes and DNS edit on the
`model.earth` zone for the `cloud.model.earth` custom domain.
[automation/sync-config.sh](../automation/README.md) copies all of these from
a local env file into GitHub; [automation/manual.md](../automation/manual.md)
covers getting them by hand.

## Local development

```bash
cd auth && pnpm install && pnpm build && cd ..   # sign-in pages (auth/out)
cd worker
npm install
npm run dev                      # http://localhost:3701
```

`npm run dev` serves the static files and the API together, like
production, and page edits show up on reload with no build step. wrangler
watches its whole assets folder for changes, ignoring `.assetsignore`, so
`scripts/dev.mjs` hands it `worker/.wrangler/webroot` in place of the
webroot: links to the webroot's entries, minus `chat/`, `worker/` and the
others `.assetsignore` leaves out whole. wrangler lists the site's files once,
at start, so `scripts/dev.mjs` also watches the webroot: when a file or folder
is added, removed or renamed, it has wrangler list them again, and the new
page loads without a restart. Restart it after editing `.assetsignore` or
`_headers`. It reads config from your env file (`automation/paths.yaml`
`env_file:`, the file `sync-config.sh` uses), passing the env file's
`AUTH_POSTGRES_URL` as `POSTGRES_URL`. To use other values locally, copy
`.dev.vars.example` to `.dev.vars` (git-ignored), which then takes its place.
Production uses the config pushed by the workflow.

It runs wrangler with `--local`, which leaves out remote bindings such as
Workers AI (`[ai]` in `wrangler.toml`), since they'd need a Cloudflare login.
Only the voice widget's speech to text uses it, and locally the voice bridge
does that. `npm run dev -- --remote-bindings` keeps them, after `npx wrangler login`.

The everyday local server is still `PORT=3700 node chat/server.mjs`, which
serves the same paths from the webroot. Run `npm run dev` here alongside it
for sign-in: the widget calls this Worker directly (`api_url_development` in
`support/site/config.yaml`, which also works from any other local static
server), and `chat/server.mjs` passes `/api/auth/*` and `/api/oauth/*` on to
it, so the auth repo's `/auth/` pages and chat use it too. While the Worker
isn't running, those fall back to chat's own sign-in API.
Social sign-in through the local Worker needs OAuth apps whose callback is
`http://localhost:3701/api/auth/callback/<provider>`.

## Testing from a fork

Verified end to end on 22 Aug 2026 against a fork and a personal Cloudflare
account (as `llm-proxy-worker`, this Worker's earlier name).

**The fork's `main` must be current.** GitHub only shows workflows that exist
on the fork's default branch. Push an up-to-date `main` to the fork first:

```bash
git pull upstream main
git push origin main
```

**`sync-config.sh` needs bash.** It won't run in PowerShell without WSL. On
Windows, set values directly instead:

```powershell
$token = (Select-String -Path path\to\docker\.env -Pattern '^CLOUDFLARE_API_TOKEN=' | Select-Object -First 1).Line -replace '^CLOUDFLARE_API_TOKEN=',''
gh secret set CLOUDFLARE_API_TOKEN --repo <owner>/CloudRoot --body $token
```

**Pass `sync-config.sh` both arguments.** Its default path assumes a
`docker` directory that CloudRoot doesn't have.

**Remove the custom domain.** A fork deploying to another Cloudflare account
can't claim `cloud.model.earth`: delete the `routes` line in
`wrangler.toml` and use the `workers.dev` URL.

The Cloudflare credentials alone are enough to deploy. Without
`TEAM_PASSPHRASE`, `/api/chat` returns 503; without LLM keys,
`{"error":"ANTHROPIC_API_KEY not configured"}`; without
`BETTER_AUTH_SECRET`, `/api/auth/*` returns 503.

## Adding more LLM providers

Edit `getModel()` in `src/chat.js`: add a `case` for the provider, wire up
its LangChain chat class, add its key to `PROVIDER_ENV_VARS`, and add the key
to the secret list in `deploy-worker.yml` and as a GitHub secret.

## Files

```
.github/workflows/deploy-worker.yml   CI: build sign-in pages, push secrets, deploy
.assetsignore                         what the webroot leaves out of the site
worker/wrangler.toml                  Worker config: assets, custom domain, vars
worker/scripts/dev.mjs                npm run dev: local config, linked webroot
worker/src/index.js                   router: /api/*, /ingest/*, /auth/*; all else static
worker/src/chat.js                    LLM proxy
worker/src/keys.js                    keys widget endpoints
worker/src/auth/                      sign-in: BetterAuth, database, password hashing
worker/src/cms-auth.js                GitHub sign-in popup for Sveltia CMS
worker/src/http.js                    CORS and response helpers
worker/.dev.vars.example              local dev config template
support/site/config.yaml              tells localsite where sign-in lives
```
