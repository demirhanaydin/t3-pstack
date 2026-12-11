// Pi: T3 starts each pi instance as `<config.binaryPath || pi> --mode rpc
// --session <path> --extension <its bridge>`, with the instance's environment
// over its own (packages/provider-pi/src/server/adapter.ts), and Pi loads the
// packages that `<agent dir>/settings.json` lists. This repository's package
// manifest names the plugin's skills and plugins/pstack/pi/index.ts, which runs
// the session-start hook at a session's first run (docs/PI.md). So the
// installer adds this run's source to `packages`, as `pi install` does, and
// leaves every other key as Pi wrote it. Pi clones a Git source and installs
// its dependencies when a session next starts, and loads a local source from
// its path. Uninstalling is `pi remove <source>`.
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";

import { check, directory, expandHome, github, marketplaceCheck, readJson, writeAtomic } from "./common.mjs";

const T3_PSTACK = "t3-pstack";
// Every pstack whose skills carry the same names as this plugin's. Pi keeps
// one skill per name (dist/core/skills.js), so beside t3-pstack one of the two
// does not load.
const PSTACK = new Set([T3_PSTACK, "pstack", "pstack-claude", "orca-pstack"]);
// What Pi reads as something other than a local path (dist/utils/paths.js isLocalPath).
const NOT_A_PATH = /^(npm:|git:|github:|https?:|ssh:|builtin:)/;
// The hosts hosted-git-info reads as `<owner>/<repo>`, whatever follows the
// repository in the path (dist/utils/git.js parseGitUrl).
const HOSTED = /^(github|gitlab|bitbucket)\.(com|org)$/i;

// The string Pi records for a source, as `pi install` writes it into
// settings.json: a GitHub repository in Pi's own spelling when it was given as
// `owner/repo`, a URL with a scheme as it was given, and a local directory by
// its path.
export function piPackageSource(source) {
  if (source.local) return source.local;
  // parseSource keeps a repository given by URL as the URL in its label.
  if (source.repo && source.label === source.repo) return `git:github.com/${source.repo}`;
  // Pi reads `user@host:path` alone as a local path (dist/utils/paths.js isLocalPath), so that form goes behind its `git:` prefix.
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(source.arg) ? source.arg : `git:${source.arg}`;
}

// `repo`, a source without its ref, and `ref`, as Pi splits them
// (dist/utils/git.js splitRef): the part after the first `@` of the path.
function splitRef(url) {
  const scp = url.match(/^git@([^:]+):(.+)$/);
  if (scp) {
    const at = scp[2].indexOf("@");
    return at < 0 ? { repo: url } : { repo: `git@${scp[1]}:${scp[2].slice(0, at)}`, ref: scp[2].slice(at + 1) };
  }
  if (url.includes("://")) {
    const parsed = new URL(url);
    const at = parsed.pathname.indexOf("@");
    if (at < 0) return { repo: url };
    const ref = parsed.pathname.slice(at + 1);
    parsed.pathname = parsed.pathname.slice(0, at);
    return { repo: parsed.toString().replace(/\/$/, ""), ref };
  }
  const slash = url.indexOf("/");
  const at = url.indexOf("@", slash + 1);
  return slash < 0 || at < 0 ? { repo: url } : { repo: url.slice(0, at), ref: url.slice(at + 1) };
}

// A Git source as Pi reads it: the `host`, the `path` as `owner/repo` with its
// `.git` dropped, and the `ref` a trailing `@<ref>` pins. Returns undefined for
// a text that is no Git source.
function gitSource(text) {
  const url = text.startsWith("git:") ? text.slice(4).trim() : text;
  const { repo, ref } = splitRef(url);
  const scp = repo.match(/^git@([^:]+):(.+)$/);
  let host;
  let path;
  if (scp) {
    host = scp[1];
    path = scp[2];
  } else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(repo)) {
    const { hostname, pathname } = new URL(repo);
    host = hostname;
    path = pathname.replace(/^\/+/, "");
  } else {
    // `host/owner/repo`, or `host:owner/repo`, which Pi's parseGitUrl reads the same way.
    const slash = repo.indexOf("/");
    const colon = repo.indexOf(":");
    if (colon !== -1 && (slash === -1 || colon < slash)) {
      host = repo.slice(0, colon);
      path = repo.slice(colon + 1);
    } else {
      if (slash < 0) return undefined;
      host = repo.slice(0, slash);
      path = repo.slice(slash + 1);
    }
    // A host with no dot is the start of a relative path, which Pi reads as local.
    if (!host.includes(".") && host !== "localhost") return undefined;
  }
  const segments = path.replace(/\.git$/, "").split("/").filter(Boolean);
  const location = (HOSTED.test(host) ? segments.slice(0, 2) : segments).join("/");
  if (!host || !location.includes("/")) return undefined;
  return { kind: "git", host: host.toLowerCase(), path: location, name: location.split("/").at(-1), ...(ref && { ref }) };
}

const npmName = (spec) => (spec.startsWith("@") ? spec.replace(/@[^/]+$/, "") : spec.split("@")[0]);
const packageName = (dir) => {
  try {
    return readJson(join(dir, "package.json")).name;
  } catch {
    return undefined;
  }
};

// The source of one entry of settings.json's `packages`, as Pi reads it
// (dist/core/package-manager.js parseSource): `npm:<spec>`, a Git source, or a
// local path, which a relative spelling resolves from the agent dir and a
// leading `~` from `home` (docs/packages.md). A GitHub entry carries the key
// parseSource in common.mjs gives a GitHub source. Any other Git entry is keyed
// by its host, owner, and repo, which is all Pi knows a package by, and
// runSource keys this run's source the same way. `arg` is the entry as written,
// which `pi remove` takes. Returns undefined for an entry with no source it can
// read.
export function parsePiPackage(entry, agentDir, home) {
  const arg = typeof entry === "string" ? entry : typeof entry?.source === "string" ? entry.source : undefined;
  if (arg === undefined || !arg.trim()) return undefined;
  const text = arg.trim();
  if (text.startsWith("npm:")) {
    const name = npmName(text.slice(4).trim());
    return { kind: "npm", name, key: `npm:${name}`, label: text, arg };
  }
  if (NOT_A_PATH.test(text)) {
    const source = gitSource(text);
    if (!source) return undefined;
    // Pi knows a Git package by its host, owner, and repo alone, however it was
    // written and whatever ref it pins. A GitHub one keys as parseSource keys it.
    const onGithub = source.host === "github.com";
    return { ...source, key: onGithub ? github(source.path).key : `git:${source.host}/${source.path}`, label: onGithub ? source.path : text, arg };
  }
  const dir = resolve(agentDir, expandHome(text, home));
  return { kind: "local", path: dir, ...directory(dir), arg };
}

// The names a source gives its package: a repository's, a local directory's own
// name and the `name` in its package.json, or an npm package's. GitHub names a
// repository without regard to case.
const names = (source) =>
  source.kind === "local" ? [basename(source.path), packageName(source.path)].filter(Boolean) : [source.host === "github.com" ? source.name.toLowerCase() : source.name];

// Whether a package is this plugin, whatever spelling or ref its source
// carries. An npm package of the same name is not, since no installer adds it.
export const isT3Pstack = (source) => source !== undefined && source.kind !== "npm" && names(source).includes(T3_PSTACK);

// An entry in Pi's object form may load none of a package's skills, `skills: []`
// (docs/packages.md), so it collides with no other package.
const loadsSkills = (entry) => !(typeof entry === "object" && entry !== null && Array.isArray(entry.skills) && entry.skills.length === 0);

const settingsPath = (home) => join(home.dir, "settings.json");

// settings.json as Pi keeps it. A missing file is empty. Invalid JSON throws,
// so the run's check fails and the file stays as it is.
function readSettings(home) {
  const path = settingsPath(home);
  if (!existsSync(path)) return { settings: {} };
  const settings = readJson(path);
  if (typeof settings !== "object" || settings === null || Array.isArray(settings)) throw new Error(`${path}: not a JSON object`);
  if (settings.packages !== undefined && !Array.isArray(settings.packages)) throw new Error(`${path}: "packages" is not a list`);
  return { settings };
}

const entriesOf = (settings, home) =>
  (settings.packages ?? []).map((entry) => ({ entry, source: parsePiPackage(entry, home.dir, homedir()) })).filter(({ source }) => source);
// The entries that are this plugin: one that names it, or one from a source
// this run trusts, which a local directory of any name may be.
const oursAmong = (entries, trusted) => entries.filter(({ source }) => isT3Pstack(source) || trusted.has(source.key));

// This run's source as Pi names it, so an entry of it counts as trusted under
// each of Pi's spellings and whatever ref it pins.
function runSource(source) {
  const parsed = parsePiPackage(piPackageSource(source), source.local ?? "/", homedir());
  return { ...source, key: parsed.key, label: parsed.label };
}

const trustedKeys = (source, trusted) => new Set([...trusted, runSource(source).key]);

export function installPi(home, { source, trusted }) {
  const { settings } = readSettings(home);
  // A run never switches a source and never adds a second entry, so an entry
  // of this plugin from any source leaves the file alone, and doctor names it.
  if (oursAmong(entriesOf(settings, home), trustedKeys(source, trusted)).length) return [];
  const added = piPackageSource(source);
  mkdirSync(home.dir, { recursive: true });
  // Pi writes the file as two-space JSON with no final newline (dist/core/settings-manager.js).
  writeAtomic(settingsPath(home), JSON.stringify({ ...settings, packages: [...(settings.packages ?? []), added] }, null, 2));
  // Nothing is installed yet: Pi clones a Git source, or reads a local one, when a session next starts.
  return [`added ${added} to ${settingsPath(home)}`, "Pi loads it when a session next starts"];
}

const removeEach = (home, sources) => sources.map((source) => `pi --agent-dir ${home.dir} remove ${source.arg}`).join(", then ");

const ignoredCheck = (ignored, hint) =>
  check(
    "PI_CODING_AGENT_DIR",
    false,
    `Pi resolves a relative agent dir from the directory each session starts in, so it may not read this home: ${ignored.map(({ value, from }) => `"${value}" from ${from}`).join(", ")}`,
    `make PI_CODING_AGENT_DIR an absolute path, or unset it, then ${hint}`,
    true,
  );

// Where a source loads from. Pi clones a Git source into
// `<agent dir>/git/<host>/<owner>/<repo>` when a session next starts. A local
// source loads from its path as it is, so there the checkout itself must be
// this plugin's Pi package.
function installedCheck(home, source, { version, hint }) {
  const root = source.kind === "git" ? join(home.dir, "git", source.host, source.path) : source.path;
  const manifest = join(root, "package.json");
  const pkg = existsSync(manifest) ? readJson(manifest) : {};
  if (source.kind === "git") {
    if (pkg.version === undefined) return check("installed", true, `${source.label}: Pi installs the package at its next start`);
    // `pi update` moves a clone to its branch head, and leaves a pinned ref where it is (docs/packages.md).
    const fix = source.ref ? `remove the pin with \`pi --agent-dir ${home.dir} remove ${source.arg}\`, then ${hint}` : `\`pi --agent-dir ${home.dir} update --extensions\``;
    const current = pkg.version === version;
    const found = source.ref ? `${pkg.version} at ${source.ref}` : pkg.version;
    return check("installed", current, current ? pkg.version : `${found}, expected ${version}`, fix, !current);
  }
  const loads = typeof pkg.pi === "object" && pkg.pi !== null && existsSync(join(root, "plugins/pstack/pi/index.ts"));
  return check(
    "installed",
    loads,
    loads ? pkg.version : `${source.path} at ${pkg.version ?? "no version"} is not a Pi package: it needs a "pi" key in package.json and plugins/pstack/pi/index.ts`,
    `update that checkout to a release that ships the Pi package, then ${hint}`,
  );
}

export function doctorPi(home, { source, trusted, hint, version }) {
  const { settings } = readSettings(home);
  const keys = trustedKeys(source, trusted);
  const entries = entriesOf(settings, home);
  const ours = oursAmong(entries, keys);
  const sources = ours.map(({ source: at }) => at);
  // A switch takes away the entries this run does not trust, or else every
  // entry of this plugin when they name a source that is not this run's.
  const untrusted = sources.filter((at) => !keys.has(at.key));
  const remove = removeEach(home, untrusted.length ? untrusted : sources);
  const others = entries.filter(({ entry, source: at }) => loadsSkills(entry) && at !== ours[0]?.source && names(at).some((name) => PSTACK.has(name)));
  return [
    ...(home.ignored ? [ignoredCheck(home.ignored, hint)] : []),
    marketplaceCheck(sources, { source: runSource(source), trusted: keys }, remove, "package"),
    ...(others.length
      ? [
          check(
            "other pstack package",
            false,
            `${others.map(({ source: at }) => at.arg).join(", ")} carries skills with the same names as t3-pstack's, and Pi keeps one skill per name`,
            removeEach(
              home,
              others.map(({ source: at }) => at),
            ),
            true,
          ),
        ]
      : []),
    ...(ours.length ? [installedCheck(home, ours[0].source, { version, hint })] : []),
  ];
}
