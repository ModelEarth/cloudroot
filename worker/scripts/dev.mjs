// `npm run dev`: runs this Worker locally (wrangler dev, http://localhost:3701)
// with config from the same env file chat/server.mjs and
// automation/sync-config.sh use (automation/paths.yaml `env_file:`), so local
// sign-in works without copying secrets into a .dev.vars file.
//
// Values go to wrangler through the process environment, not a file. As in
// sync-config.sh, the env file's AUTH_POSTGRES_URL is the Worker's
// POSTGRES_URL. A worker/.dev.vars file, if present, is used instead.
//
// The site's static files are the webroot itself (wrangler.toml [assets]),
// but wrangler dev watches its whole assets directory for changes, ignoring
// .assetsignore. Watching the webroot would include chat/ and worker/
// (node_modules, and wrangler's own .wrangler/ output, which reloads it
// endlessly). So locally it's given worker/.wrangler/webroot instead: links to
// the webroot's top-level entries, minus those .assetsignore leaves out whole
// and any Python virtual environments and node_modules folders inside them.
// Edits show up on reload, with no build step. So do added, removed and
// renamed files: see watchWebroot below.

import { spawn } from "node:child_process";
import {
  existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, unlinkSync, utimesSync,
  watch, writeFileSync,
} from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const WORKER_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WEBROOT = resolve(WORKER_DIR, "..");
const AUTOMATION_DIR = resolve(WEBROOT, "automation");
const LINKS_DIR = join(WORKER_DIR, ".wrangler", "webroot");

// The Worker's secrets, as deploy-worker.yml passes them (minus the deploy's
// own Cloudflare credentials).
const KEYS = [
  "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "BETTER_AUTH_SECRET", "BROWSER_ENCRYPTION_PRIVATE_KEY",
  "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET",
  "MICROSOFT_CLIENT_ID", "MICROSOFT_CLIENT_SECRET", "LINKEDIN_CLIENT_ID", "LINKEDIN_CLIENT_SECRET",
  "DISCORD_CLIENT_ID", "DISCORD_CLIENT_SECRET", "FACEBOOK_CLIENT_ID", "FACEBOOK_CLIENT_SECRET",
  "GEMINI_API_KEY", "ARTS_ENGINE_PASSPHRASE", "TEAM_PASSPHRASE", "WEBHOOK_SECRET", "ARCHIVIST_TOKEN",
  "CMS_GITHUB_CLIENT_ID", "CMS_GITHUB_CLIENT_SECRET",
  // The Veil (veil/code, src/veil.js)
  "GAME_STATE_SECRET", "NVIDIA_API_KEY", "NVIDIA_IMAGE_KEY", "NVIDIACosmos", "FAL_KEY", "BLOB_READ_WRITE_TOKEN",
  // The voice widget's GitHub access: reading the site's code, and pull requests on The Veil (src/site-code.js)
  "VEIL_REPO_TOKEN",
];

function envFilePath() {
  const pathsYaml = join(AUTOMATION_DIR, "paths.yaml");
  if (!existsSync(pathsYaml)) return null;
  const match = readFileSync(pathsYaml, "utf8").match(/^env_file:\s*["']?([^"'#\n]+?)["']?\s*(#.*)?$/m);
  return match ? resolve(AUTOMATION_DIR, match[1].trim()) : null;
}

function readEnvFile(path) {
  const values = {};
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const match = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)$/); // NVIDIACosmos has lowercase letters
    if (!match) continue;
    let value = match[2].trim();
    if (/^["']/.test(value)) value = value.slice(1, value.indexOf(value[0], 1));
    else value = value.replace(/\s+#.*$/, "");
    values[match[1]] = value;
  }
  return values;
}

// Top-level entries .assetsignore leaves out whole ("/chat", not "/auth/*").
function leftOutEntries() {
  const ignore = readFileSync(join(WEBROOT, ".assetsignore"), "utf8");
  return new Set([...ignore.matchAll(/^\/([^/*!\s]+)\s*$/gm)].map((match) => match[1]));
}

// Python virtual environments (e.g. data-pipeline's per-node env folders) and
// node_modules folders (e.g. buzz/worldseasons). .assetsignore keeps them off
// the site, but wrangler would still watch their thousands of files, which
// stops it from starting (spawn EBADF).
const UNWATCHED_DIRS = new Set(["env", "venv", ".venv", "node_modules"]);

function hasUnwatchedDir(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === ".git") continue;
    if (UNWATCHED_DIRS.has(entry.name) || hasUnwatchedDir(join(dir, entry.name))) return true;
  }
  return false;
}

// Removes a link, or a folder of links, without touching what the links point to.
function removeLinks(path) {
  if (lstatSync(path).isDirectory()) rmSync(path, { recursive: true, force: true });
  else unlinkSync(path);
}

// Links src at dest, or brings what's already at dest up to date. A folder
// holding a virtual environment or node_modules is recreated with links to
// its other entries instead.
function linkWithoutUnwatchedDirs(src, dest) {
  const stat = statSync(src, { throwIfNoEntry: false });
  const have = lstatSync(dest, { throwIfNoEntry: false });
  if (!stat) {
    if (have) removeLinks(dest);
    return;
  }
  if (!stat.isDirectory() || !hasUnwatchedDir(src)) {
    if (have?.isSymbolicLink()) return;
    if (have) removeLinks(dest);
    symlinkSync(src, dest);
    return;
  }
  if (have && !have.isDirectory()) removeLinks(dest);
  mkdirSync(dest, { recursive: true });
  const names = new Set();
  for (const entry of readdirSync(src, { withFileTypes: true })) {
    if (entry.isDirectory() && UNWATCHED_DIRS.has(entry.name)) continue;
    names.add(entry.name);
    linkWithoutUnwatchedDirs(join(src, entry.name), join(dest, entry.name));
  }
  for (const name of readdirSync(dest)) {
    if (!names.has(name)) removeLinks(join(dest, name));
  }
}

const leftOut = leftOutEntries();

// Whether a top-level entry of the webroot gets a link. _headers is written instead (linkWebroot).
function isLinked(name) {
  return !leftOut.has(name) && name !== "node_modules" && name !== "_headers" && (!name.startsWith(".") || name === ".assetsignore");
}

// Links one top-level entry of the webroot, or brings its links up to date.
function linkEntry(name) {
  if (name !== "auth") {
    linkWithoutUnwatchedDirs(join(WEBROOT, name), join(LINKS_DIR, name));
    return;
  }
  // Only auth/out is published, so auth/node_modules isn't watched.
  mkdirSync(join(LINKS_DIR, "auth"), { recursive: true });
  const out = join(LINKS_DIR, "auth", "out");
  if (existsSync(join(WEBROOT, "auth", "out")) && !lstatSync(out, { throwIfNoEntry: false })) symlinkSync(join(WEBROOT, "auth", "out"), out);
}

function linkWebroot() {
  rmSync(LINKS_DIR, { recursive: true, force: true });
  mkdirSync(LINKS_DIR, { recursive: true });
  for (const name of readdirSync(WEBROOT)) {
    if (isLinked(name)) linkEntry(name);
  }
  if (existsSync(join(WEBROOT, "auth")) && !existsSync(join(WEBROOT, "auth", "out"))) {
    console.log("[dev] auth/out is missing, so /auth/ is empty. Build it: cd auth && pnpm install && pnpm build");
  }
  // Locally, browsers keep nothing. wrangler doesn't see edits behind these links, so a file's etag stays as it
  // was at start while its content changes, and a browser checking its cached copy is told it's current: a page
  // then mixes old and new modules. With no-store each reload gets the files as they are. Restart after editing
  // _headers.
  const headers = existsSync(join(WEBROOT, "_headers")) ? readFileSync(join(WEBROOT, "_headers"), "utf8") : "";
  writeFileSync(join(LINKS_DIR, "_headers"), headers + "\n# Added by worker/scripts/dev.mjs, only locally\n/*\n  Cache-Control: no-store\n");
  return LINKS_DIR;
}

// wrangler lists the site's files once, at start. With a custom build command (wrangler.toml [build]) it doesn't
// list them again when files are added or removed: its assets watcher refreshes a bundle that it only keeps for
// Workers it bundles without one. It does build again, and list the files again, after a change in src/. So the
// webroot is watched here. When a file or folder is added, removed or renamed, the links are brought up to date
// and src/veil-mount.js (written by scripts/veil-mount.mjs, not in git) gets a new modified time, which wrangler
// takes as a change in src/. New pages then load without a restart.

// Names .assetsignore keeps off the site at any depth. Changes inside them aren't watched for.
const notPublished = (name) => name.startsWith(".") || UNWATCHED_DIRS.has(name) || name === "target";

const known = new Set(); // the webroot's files, as paths from the webroot
const watchers = new Map(); // top-level folder name -> its watcher
let pending = new Set();
let pendingTimer;

function listFiles(rel, found = []) {
  let entries;
  try {
    entries = readdirSync(join(WEBROOT, rel), { withFileTypes: true });
  } catch {
    return found; // removed meanwhile
  }
  for (const entry of entries) {
    if (notPublished(entry.name)) continue;
    if (entry.isDirectory()) listFiles(join(rel, entry.name), found);
    else found.push(join(rel, entry.name));
  }
  return found;
}

// Brings `known` up to date for a path that changed. True when files were added or removed, which saving over
// an existing file isn't, even in editors that save by replacing the file.
function updateKnown(rel) {
  const stat = statSync(join(WEBROOT, rel), { throwIfNoEntry: false });
  let changed = false;
  if (!stat?.isFile()) {
    for (const path of known) {
      if ((path === rel || path.startsWith(rel + sep)) && !existsSync(join(WEBROOT, path))) {
        known.delete(path);
        changed = true;
      }
    }
  }
  for (const path of !stat ? [] : stat.isDirectory() ? listFiles(rel) : [rel]) {
    if (!known.has(path)) {
      known.add(path);
      changed = true;
    }
  }
  return changed;
}

function watchEntry(name) {
  const path = join(WEBROOT, name);
  if (!statSync(path, { throwIfNoEntry: false })?.isDirectory()) {
    watchers.get(name)?.close();
    watchers.delete(name);
    return;
  }
  if (watchers.has(name)) return;
  const watcher = watch(path, { recursive: true }, (type, file) => {
    if (type === "rename") changedPath(file ? join(name, file.toString()) : name);
  });
  watcher.on("error", () => {
    watcher.close();
    watchers.delete(name);
  });
  watchers.set(name, watcher);
}

function changedPath(rel) {
  const parts = rel.split(sep);
  if (!isLinked(parts[0]) || parts.some(notPublished)) return;
  pending.add(rel);
  clearTimeout(pendingTimer);
  pendingTimer = setTimeout(listAgain, 300);
}

function listAgain() {
  const paths = [...pending];
  pending = new Set();
  try {
    const changed = paths.filter(updateKnown);
    if (!changed.length) return;
    for (const name of new Set(changed.map((path) => path.split(sep)[0]))) {
      linkEntry(name);
      watchEntry(name);
    }
    const touched = [join(WORKER_DIR, "src", "veil-mount.js"), join(WORKER_DIR, "src", "index.js")].find(existsSync);
    const now = new Date();
    utimesSync(touched, now, now);
    const more = changed.length > 1 ? ` and ${changed.length - 1} more` : "";
    console.log(`[dev] Added or removed: ${changed[0]}${more}. Listing the site's files again.`);
  } catch (err) {
    console.log(`[dev] Couldn't list the site's files again (${err.message}). Restart to see added or removed files.`);
  }
}

function watchWebroot() {
  try {
    for (const name of readdirSync(WEBROOT)) {
      if (!isLinked(name) || notPublished(name)) continue;
      updateKnown(name);
      watchEntry(name);
    }
    // New, removed and renamed top-level entries.
    watch(WEBROOT, (type, file) => {
      if (type === "rename" && file) changedPath(file.toString());
    }).on("error", () => {});
  } catch (err) {
    for (const watcher of watchers.values()) watcher.close();
    watchers.clear();
    console.log(`[dev] Can't watch the webroot for added or removed files (${err.message}), so restart after adding or removing them.`);
  }
}

let env = { ...process.env };
// --local: remote bindings off, so it starts without a Cloudflare login. The AI binding (Workers AI, wrangler.toml)
// is then left out, which only the voice widget's speech to text uses on the deployed site; locally the voice
// bridge does that (engine/server/local-bridge.mjs). `npm run dev -- --remote-bindings` keeps them (after
// `npx wrangler login`), and wrangler's own --remote runs the whole Worker on Cloudflare.
const passed = process.argv.slice(2).filter((a) => a !== "--remote-bindings");
const keepRemote = passed.length < process.argv.length - 2 || passed.some((a) => a === "--remote" || a === "-r");
const args = ["dev", "--assets", linkWebroot(), ...(keepRemote ? [] : ["--local"]), ...passed];

if (existsSync(join(WORKER_DIR, ".dev.vars"))) {
  console.log("[dev] Using worker/.dev.vars");
} else {
  const path = envFilePath();
  if (path && existsSync(path)) {
    const values = readEnvFile(path);
    // wrangler hands every process variable to the Worker, so start from only
    // what it needs to run rather than the whole shell environment.
    env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      ["PATH", "HOME", "USER", "SHELL", "TMPDIR", "LANG", "TERM"].includes(key) || key.startsWith("WRANGLER_")));
    let count = 0;
    for (const key of KEYS) {
      if (values[key]) { env[key] = values[key]; count++; }
    }
    if (values.AUTH_POSTGRES_URL) { env.POSTGRES_URL = values.AUTH_POSTGRES_URL; count++; }
    // Lets wrangler read these from the process environment.
    env.CLOUDFLARE_INCLUDE_PROCESS_ENV = "true";
    console.log(`[dev] ${count} values from ${path}`);
  } else {
    console.log("[dev] No env file found (automation/paths.yaml env_file:) and no worker/.dev.vars; sign-in runs without a database.");
  }
}

const wrangler = join(WORKER_DIR, "node_modules", ".bin", "wrangler");
const child = spawn(wrangler, args, { cwd: WORKER_DIR, env, stdio: "inherit" });
child.on("exit", (code) => process.exit(code ?? 0));
watchWebroot();
