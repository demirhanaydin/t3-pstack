// Every Claude Code, Codex, Kiro, OpenCode, and Pi home the installer serves:
// the Claude Code, Codex, and Pi defaults, OpenCode's config folder, the
// shell's CLAUDE_CONFIG_DIR, CODEX_HOME, KIRO_HOME, and PI_CODING_AGENT_DIR,
// each claudeAgent, codex, kiro, and pi instance in T3's settings, enabled or
// not, and the homes named by flag. Each antigravity instance adds the
// Antigravity profile T3 keeps for it.
// An instance's home resolves as T3 resolves it (apps/server
// Drivers/ClaudeHome.ts and Drivers/CodexHomeLayout.ts): `config.homePath`,
// else the instance's CLAUDE_CONFIG_DIR or CODEX_HOME, else the default. T3
// expands a leading `~` in the first two and in `config.binaryPath`
// (provider-core pathExpansion.ts). Kiro settings have no home path
// (packages/provider-kiro/src/settings.ts), and T3 passes a kiro instance's
// KIRO_HOME as written, over T3's own (provider-core instanceEnvironment.ts),
// so its home is the one kiro-cli makes of the instance's value, else of the
// installer's: the value when it is absolute and does not hold the home
// folder, else ~/.kiro. T3 runs its `config.binaryPath`, else kiro-cli
// (packages/provider-kiro/src/server/acpSupport.ts and driver.ts).
// Pi settings have no home path either (packages/provider-pi/src/settings.ts),
// and Pi reads its packages from the agent dir its PI_CODING_AGENT_DIR names,
// with a leading `~` expanded against the home the instance runs in, its HOME
// (USERPROFILE on Windows) else the server's, else that home's `.pi/agent`
// (packages/provider-pi/src/server/usage.ts, piHome and
// resolvePiSessionsDir). T3 runs its `config.binaryPath`, else pi.
import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";

import { expandHome as expand, readJsonText } from "./common.mjs";

const DRIVERS = { claudeAgent: "claude", codex: "codex", antigravity: "antigravity", kiro: "kiro", pi: "pi" };
const HARNESSES = {
  claude: { env: "CLAUDE_CONFIG_DIR", home: ".claude", cli: "claude" },
  codex: { env: "CODEX_HOME", home: ".codex", cli: "codex" },
  kiro: { env: "KIRO_HOME", home: ".kiro", cli: "kiro-cli" },
  pi: { env: "PI_CODING_AGENT_DIR", home: ".pi/agent", cli: "pi" },
};

// T3 keeps its state in `${T3CODE_HOME:-~/.t3}/userdata` (apps/server os-jank.ts and config.ts).
export function t3SettingsPath(env, home) {
  const base = env.T3CODE_HOME?.trim() ? resolve(expand(env.T3CODE_HOME.trim(), home)) : join(home, ".t3");
  return join(base, "userdata", "settings.json");
}

function readT3Settings(path) {
  try {
    const settings = JSON.parse(readJsonText(path));
    return { instances: settings.providerInstances ?? {}, overrides: settings.projectSettingsOverrides ?? {} };
  } catch (err) {
    // JSON.parse's message quotes the text around the fault, which can hold a token.
    return { instances: {}, overrides: {}, error: err.code === "ENOENT" ? "not found" : err instanceof SyntaxError ? "invalid JSON" : err.message };
  }
}

// T3 names an Antigravity instance's profile by the SHA-256 of its ID
// (apps/server antigravityAuthSupport.ts resolveAntigravityInstanceDirectories).
export const antigravityProfile = (settingsPath, id) =>
  join(dirname(settingsPath), "providers", "antigravity", createHash("sha256").update(id).digest("hex"));

// The environment variable that moves a harness's home, for the settings check
// that names the one an instance keeps secret.
export const homeVariable = (harness) => HARNESSES[harness].env;

const trimmed = (text) => text?.trim() || undefined;
const real = (path) => (existsSync(path) ? realpathSync(path) : resolve(path));

// kiro-cli collapses `.` and `..`, then resolves symlinks, before it compares
// the paths, and logs "ignoring KIRO_HOME" when it falls back to ~/.kiro.
function kiroHome(value, home) {
  const dir = trimmed(value);
  const fallback = join(home, HARNESSES.kiro.home);
  if (!dir) return { dir: fallback };
  if (!isAbsolute(dir) || join(real(home), sep).startsWith(join(real(resolve(dir)), sep))) return { dir: fallback, ignored: dir };
  return { dir: resolve(dir) };
}

// Pi reads a relative PI_CODING_AGENT_DIR from the directory each session
// starts in (dist/config.js getAgentDir), which no installer can name, so the
// instance gets the default home and a warning. An absolute path and a leading
// `~` resolve, the `~` against the home Pi runs in.
function piHome(value, home) {
  const dir = trimmed(value);
  const at = dir ? expand(dir, home) : undefined;
  if (!at) return { dir: join(home, HARNESSES.pi.home) };
  return isAbsolute(at) ? { dir: resolve(at) } : { dir: join(home, HARNESSES.pi.home), ignored: dir };
}

const variableOf = (instance, harness) => (instance.environment ?? []).findLast((v) => v.name === HARNESSES[harness].env);
const isSecret = (variable) => variable?.secret || variable?.valueRedacted === true;
const binaryOf = (instance, home) => {
  const bin = trimmed(instance.config?.binaryPath);
  return { bin: bin && expand(bin, home) };
};

// T3 keeps a secret variable's value out of settings.json and resolves it only
// to start the CLI (apps/server/src/serverSettings.ts persistSettingsSecrets).
// An instance with no variable of its own inherits the installer's, since T3
// starts the instance with the instance's environment over T3's own.
function kiroInstanceHome(instance, home, env) {
  const variable = variableOf(instance, "kiro");
  if (isSecret(variable)) return { secret: true };
  return { ...kiroHome(variable ? variable.value : env[HARNESSES.kiro.env], home), ...binaryOf(instance, home) };
}

function piInstanceHome(instance, home, env) {
  const variable = variableOf(instance, "pi");
  if (isSecret(variable)) return { secret: true };
  // The home Pi expands `~` against: the instance's HOME (USERPROFILE on Windows), else the installer's.
  const instanceEnv = Object.fromEntries((instance.environment ?? []).map((v) => [v.name, v.value ?? ""]));
  const launchHome = (process.platform === "win32" ? instanceEnv.USERPROFILE : instanceEnv.HOME) || home;
  return { ...piHome(variable ? variable.value : env[HARNESSES.pi.env], launchHome), ...binaryOf(instance, home) };
}

// How each harness reads a home variable as written. The others resolve it.
const HOME_OF = { kiro: kiroHome, pi: piHome };
const ofVariable = (harness, value, home) => (HOME_OF[harness] ? HOME_OF[harness](value, home) : { dir: resolve(value) });

function instanceHome(instance, harness, home, env) {
  if (harness === "kiro") return kiroInstanceHome(instance, home, env);
  if (harness === "pi") return piInstanceHome(instance, home, env);
  const config = instance.config ?? {};
  const instanceEnv = Object.fromEntries((instance.environment ?? []).map((v) => [v.name, v.value ?? ""]));
  const dir = trimmed(config.homePath) ?? trimmed(instanceEnv[HARNESSES[harness].env]);
  const bin = trimmed(config.binaryPath);
  const shadow = trimmed(config.shadowHomePath);
  return {
    dir: dir ? resolve(expand(dir, home)) : join(home, HARNESSES[harness].home),
    bin: bin && expand(bin, home),
    shadow: shadow && resolve(expand(shadow, home)),
  };
}

function settingsHomes({ instances, overrides }, settingsPath, home, env) {
  const found = [];
  for (const [id, instance] of Object.entries(instances)) {
    const harness = DRIVERS[instance.driver];
    if (!harness) continue;
    const disabled = instance.enabled === false || instance.config?.enabled === false;
    const from = `T3 instance ${id}${disabled ? " (disabled)" : ""}`;
    const at = harness === "antigravity" ? { dir: antigravityProfile(settingsPath, id) } : instanceHome(instance, harness, home, env);
    found.push({ harness, from, ...at });
  }
  // T3's built-in kiro instance runs unconfigured wherever a project turns it
  // on (apps/server ProviderInstanceRegistryHydration.ts deriveProviderInstanceConfigMap).
  if (!("kiro" in instances) && Object.values(overrides).some((project) => project?.providerInstances?.kiro?.enabled === true)) {
    found.push({ harness: "kiro", from: "T3 instance kiro (on in a project)", ...kiroHome(env[HARNESSES.kiro.env], home) });
  }
  return found;
}

// Returns `{ homes, settings }`. A home is `{ harness, dir, from, bin }`:
// `from` lists where it was found, and `bin` is the CLI T3 runs for it, or
// null for an Antigravity profile, which the installer writes without one.
export function discoverHomes({ env, home, claudeHomes = [], codexHomes = [], kiroHomes = [], piHomes = [] }) {
  const homes = new Map();
  const add = ({ harness, dir, from, bin, ignored }) => {
    const key = `${harness}\0${real(dir)}`;
    const cli = HARNESSES[harness]?.cli ?? null;
    const entry = homes.get(key) ?? { harness, dir, from: [], bin: cli };
    entry.from.push(from);
    if (bin && entry.bin === cli) entry.bin = bin;
    if (ignored) (entry.ignored ??= []).push({ value: ignored, from });
    homes.set(key, entry);
  };

  // Every Pi session reads one agent dir, so the default is always listed, as
  // OpenCode's config folder is.
  for (const harness of ["claude", "codex", "pi"]) add({ harness, dir: join(home, HARNESSES[harness].home), from: "default" });
  // Every OpenCode session reads one config folder, T3's included.
  const xdg = trimmed(env.XDG_CONFIG_HOME);
  add({ harness: "opencode", dir: join(xdg ? resolve(xdg) : join(home, ".config"), "opencode"), from: xdg ? "XDG_CONFIG_HOME" : "default", bin: "opencode" });

  const settingsPath = t3SettingsPath(env, home);
  const settings = readT3Settings(settingsPath);
  const found = settingsHomes(settings, settingsPath, home, env);
  const secrets = found.filter((at) => at.secret).map(({ harness, from }) => ({ harness, from }));
  found.filter((at) => !at.secret).forEach(add);
  // A Codex shadow home is T3's auth overlay: its config.toml, plugins, and
  // skills are symlinks into the shared home, which is the one to install into.
  const shadows = new Set(found.map(({ shadow }) => shadow).filter(Boolean));
  for (const [harness, { env: variable }] of Object.entries(HARNESSES)) {
    const value = trimmed(env[variable]);
    if (!value) continue;
    const at = ofVariable(harness, value, home);
    if (!shadows.has(at.dir)) add({ harness, from: variable, ...at });
  }
  const flagged = { claude: claudeHomes, codex: codexHomes, kiro: kiroHomes, pi: piHomes };
  for (const [harness, dirs] of Object.entries(flagged)) {
    for (const dir of dirs) add({ harness, dir: resolve(expand(dir, home)), from: `--${harness}-home` });
  }

  const counted = Object.values(settings.instances).filter((instance) => DRIVERS[instance.driver]).length;
  return { homes: [...homes.values()], settings: { path: settingsPath, instances: counted, error: settings.error, secrets } };
}
