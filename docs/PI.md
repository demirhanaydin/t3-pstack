# Pi as a host

A T3 thread that runs on Pi got no t3-pstack. It had none of the skills and none of the routing text, so every pstack subagent it started went through a tool T3 cannot see, or did not start at all. This record holds what was measured on Pi, the route it takes, why that route is `delegate_task` and not an agent tool of its own, the design as built, the sessions that prove it, and how to rerun the checks.

## Versions and method

Run on 2026-12-10 on a Linux host:

- Pi `1.8.0`, the npm package `@earendil-works/pi-coding-agent`. `pi --version` prints `1.8.0`.
- T3 Code `0.1.16-nightly.20261208.5905`, the build this host's T3 service runs.

Evidence labels:

- **measured**: ran here, on the versions above, and the output is quoted.
- **spike**: measured in the investigation that led to this record, against a live T3 thread. It was not rerun for this record, and the test suite cannot rerun it.
- **source**: read in Pi's shipped code (`dist/` of the npm package) or in T3's source, at the path named.
- **inferred**: follows from the above.

Every run used a temporary agent dir (`pi --agent-dir <tmp>`), a temporary `HOME`, and a whole environment of its own, so no marker from the shell that ran it leaked in. The real `~/.pi/agent` and `~/.t3` were not written. Each session ran in rpc mode, the mode T3 starts Pi in, against a stand-in provider served by the test (`tests/fixtures/pi-probe.mjs`). The provider records each request body and streams one reply, so a finding about a session reads the exact system prompt and tool list the session sent.

## Results

| Id | Question | Answer | Evidence |
| --- | --- | --- | --- |
| E1 | What T3 sets on a Pi process | `T3CODE_THREAD_ID`, the thread's ID | source, [section 1](#1-what-t3-sets-on-a-pi-process) |
| E2 | How T3 starts Pi | `pi --mode rpc --session <path> --extension <T3 bridge>` | spike, section 1 |
| S1 | The hook's gate on Pi | The existing gate in `session-start.sh` reads `T3CODE_THREAD_ID`, so it needs no new marker | inferred, section 1 |
| P1 | This repository as a Pi package | `pi install <dir>` loads its skills and its extension | measured, [section 2](#2-the-repository-as-a-pi-package) |
| P2 | The routing text | Present as one section in a session T3 started with the hook on. Absent under an off sheet and outside T3 | measured, [section 6](#6-proof-on-real-sessions) |
| P3 | How often the hook runs | Once per process, at the session's first run. A second run keeps the first text while the sheet changes under it | measured, [section 2](#2-the-repository-as-a-pi-package) |
| G1 | A Git source in a session | `pi install git:github.com/<owner>/t3-pstack@<branch>` clones the branch, and a T3 session gets the section with that clone's `plugins/pstack` as the plugin root | measured, [section 6](#6-proof-on-real-sessions) |
| G2 | A configured package with no clone | A session that starts on an agent dir holding only the entry clones the package before its first run, and that run's request holds the section | measured, section 6 |
| K1 | The skill's name | `poteto-mode` for a package installed from a local path and for one installed from Git. Its command is `skill:poteto-mode` | measured, [section 3](#3-skills-names-and-collisions) |
| K2 | A prefix on a Git-installed pstack | `pstack:poteto-mode` in a live T3 session. The Git source is not the cause, and the cause was not found | spike, section 3 |
| C1 | Two packages with a same-named skill | The first package's skill loads. The other is dropped, and rpc mode prints nothing | measured, section 3 |
| F1 | How Pi writes settings.json | Two-space JSON with no final newline, each package a string | measured, section 2 |
| R1 | A relative `PI_CODING_AGENT_DIR` | Pi resolves it from the directory the session starts in | measured, [section 5](#5-the-installer) |
| U1 | `pi update --extensions` | Moves a clone to its branch head. Leaves a pinned ref where it is | source, section 5 |
| I1 | `doctor` on a real clone | It reads the clone's version, and fails an entry this run does not trust with the `pi remove` command, naming the entry as written | measured, section 5 |
| S2 | Pi's source spellings | Pi reads `user@host:path` alone as a local path, and knows a Git package by its host, owner, and repo alone, however the source was written and whatever it pins | measured, section 5 |

## 1. What T3 sets on a Pi process

T3 starts each `pi` instance as `<config.binaryPath || pi> --mode rpc --session <path> --extension <its bridge>`, with the instance's environment over T3's own (source: `packages/provider-pi/src/server/adapter.ts`, about line 553, `environment: { ...options.environment, T3CODE_THREAD_ID: input.threadId }`). So the thread's ID is in Pi's environment, and the host gate in `hooks/session-start.sh` already reads it (E1, S1).

T3's own bridge puts its orchestration instructions in the system prompt through the `before_agent_start` event, as `sections.t3_code_orchestration`, unless another extension set `forceSystemPrompt` (source: `packages/provider-pi/src/server/mcpExtensionSource.ts`). The t3-pstack extension does the same with its own section.

T3's Pi settings carry only `binaryPath` and `launchArgs` (source: `packages/provider-pi/src/settings.ts`). No home path reaches Pi that way.

## 2. The repository as a Pi package

A Pi package is an ordinary directory with a `pi` key in its `package.json` (source: `dist/core/pi-manifest.js`, and Pi's `docs/packages.md`). The root `package.json` of this repository now carries:

```json
"pi": {
  "skills": ["./plugins/pstack/skills"],
  "extensions": ["./plugins/pstack/pi/index.ts"],
  "changelogPath": ""
}
```

- **It loads.** `pi --agent-dir <tmp> install <this checkout>` printed `Installed <this checkout>`, and wrote `"packages": ["<relative path>"]` into `<tmp>/settings.json`. The next session's request listed every skill under `<checkout>/plugins/pstack/skills/<name>/SKILL.md`, and offered no tool beyond Pi's own (measured: `read`, `bash`, `edit`, `write`, the same list as a session with no package).
- **The settings file.** Pi writes the entry as a string, a path relative to the agent dir, and the file as `JSON.stringify(settings, null, 2)` with no final newline (measured, and source: `dist/core/settings-manager.js`). The installer writes the file the same way.
- **The extension.** `plugins/pstack/pi/index.ts` registers no tool, command, or flag. At a session's first run it runs `sh hooks/session-start.sh pi <plugin root>`, or `session-start.ps1 pi` on Windows, once per process, and puts the text in `sections.t3_pstack`. One rpc process ran two prompts while the sheet's role line changed between them. The second request's section equaled the first, byte for byte (measured, P3).
- **The hook's `pi` case.** It reads the machine sheet, as the other hosts without a home sheet do, and prints one paragraph after the context that names the plugin root, since Pi has no skill tool and a skill is loaded by the path its entry gives (measured: the paragraph ends with `<plugin root>` is `<checkout>/plugins/pstack`).

Pi 1.8.0 reads a `CHANGELOG.md` at a package's root and shows its new entries after an update, unless the manifest's `changelogPath` is empty (source: `dist/core/package-manager.js` `resolvePackageChangelogPath`). This repository's file is `CHANGES.md`, which a filesystem that folds case would hand to that lookup. So the manifest sets `"changelogPath": ""`, and Pi reads no changelog from this package on any filesystem. rpc mode shows no changelog either way.

## 3. Skills, names, and collisions

- **Names.** For a package installed from a local path, the available-skills list in the request named the skill `poteto-mode`, at the path above (measured, K1). The skills also register slash commands, named `skill:<name>`: `get_commands` over rpc returned 69 commands, with `skill:poteto-mode` and `skill:poteto-help` among them, each with `source: "skill"` and `origin: "package"` (measured).
- **The prefix on a Git-installed pstack.** This repository installed from Git listed its skill as `poteto-mode` too (measured, section 6). A live T3 session on a Git-installed pstack listed `pstack:poteto-mode` (spike, K2). So the Git source is not the cause of that prefix, and the cause was not found. Pi 1.8.0's loader takes a skill's name from its frontmatter with no namespace (source: `dist/core/skills.js`). So no text in this repository promises a naming scheme. The routing text says "such as `poteto-mode`", and tells the chat to find the skill in the list it has.
- **Collisions.** Two packages in one agent dir that hold a same-named skill: the request listed one `poteto-mode`, from the package listed first in `settings.json`, and the other package's skill of another name. Swapping the two entries moved `poteto-mode` to the other package (measured, C1). Nothing in the rpc output or on stderr named the collision. Pi keeps the first skill per name and records the rest as a `collision` diagnostic that rpc mode does not print (source: `dist/core/skills.js`). So another pstack package beside this one hides skills, and `doctor` warns of it. An entry in Pi's object form with `skills: []` loads none of its skills, so it hides none, and `doctor` does not warn of it.

## 4. The decision: why every subagent is `delegate_task`

T3's Pi adapter knows two kinds of subagents (source: `packages/provider-pi/src/server/adapter.ts`, its `subagents` capabilities and `emitSubagentTasks`). A `delegate_task` child is a full child thread. A tool call named `subagent`, from Pi's example extension, is shown as a provider-native subagent with no child thread, which T3 can neither wait on nor close. A `delegate_task` call made from a Pi thread on this host returned a `childThreadId` and ran on the `pi` provider with a `thinking` option (spike).

| | A. `delegate_task` | B. An `agent` tool of the package |
| --- | --- | --- |
| What T3 shows | A child thread | Nothing. The agent is a process only the extension knows |
| Model and reasoning level | The role's line in the model sheet, through `target` | What the tool's caller passes, with no T3 target |
| The model sheet | Read as on every host. `tests/t3-sheet.test.mjs` already parses `pi/openai-codex/gpt-6.1-sol thinking=medium` | Not used |
| Change outside this repo | None | None |
| What a chat must do | Call `delegate_task`, as on the other five hosts | Learn a tool that exists on Pi alone |

**Chosen: A.** The package registers no tool. The routing text already sends every subagent through `delegate_task`, and a child is a T3 thread whatever provider the parent runs on. So Pi needs no text of its own for dispatch, and no model sheet change.

An `agent` tool from another package, such as pstack's own Pi form, still starts agents T3 cannot see. When the routing text is present and such a tool is loaded, the extension warns once per session on the UI channel, which rpc mode delivers as an `extension_ui_request` notification. The warning names `delegate_task` and `pi remove`. The package never registers an `agent` tool itself, so the plain Pi form of pstack and this one are not a supported pair in one agent dir.

## 5. The installer

Pi reads its packages from `<agent dir>/settings.json`. The installer finds each agent dir the way T3's own code resolves it (source: `packages/provider-pi/src/server/usage.ts`, `piHome` and `resolvePiSessionsDir`):

- `~/.pi/agent`, always, since a `pi` instance with no `PI_CODING_AGENT_DIR` reads that one, whatever T3 settings it has.
- The `PI_CODING_AGENT_DIR` of each `pi` instance in T3's settings, disabled ones included. Pi expands a leading `~` against the home it runs in, the instance's `HOME` (`USERPROFILE` on Windows), else the server's.
- The shell's `PI_CODING_AGENT_DIR`, and each `--pi-home <dir>`.

A relative `PI_CODING_AGENT_DIR` is not ignored, as a relative `KIRO_HOME` is by kiro-cli. Pi 1.8.0 takes the value as written (source: `dist/config.js` `getAgentDir`), so `PI_CODING_AGENT_DIR=rel-agent pi install <pkg>` wrote `<cwd>/rel-agent/settings.json`, and `pi list` in another directory printed `No packages installed` (measured, R1). No installer can name a home that moves with each session's directory, so the installer fills `~/.pi/agent` in its place and `doctor` warns with the value and where it came from.

The installer adds this run's source to `packages`, as `pi install` does: `git:github.com/<owner/repo>` for a GitHub source, a URL with a scheme as given, a `user@host:path` source behind Pi's `git:` prefix, and the absolute path for a directory. Pi reads `user@host:path` alone as a local path, since `isLocalPath` in `dist/utils/paths.js` returns true for `git@github.com:chhoumann/t3-pstack`, and its `parseGitUrl` reads `git:github.com/<owner>/<repo>`, `git:github.com:<owner>/<repo>`, `git:git@github.com:<owner>/<repo>`, and a bare URL alike, down to one host, owner, and repo (measured, S2). So the installer keys a Git entry by those, and an entry of this run's source counts as trusted under each spelling and whatever ref it pins. It never adds a second entry and never switches a source, and `doctor` reports each case with the `pi remove` command that moves it. A Git source is cloned by Pi into `<agent dir>/git/<host>/<owner>/<repo>` when a session next starts, and `doctor` reads the version there, or reports that Pi has not cloned it yet. `pi update --extensions` fetches a clone's branch and resets to its head, while a ref pinned with `@` stays where it is (source: `dist/core/package-manager.js` `installGit` and `getLocalGitUpdateTarget`, U1). A local source loads from its path as it is, so there the checkout itself must hold the `pi` key and `plugins/pstack/pi/index.ts`.

On a real clone, `doctor` run with `--source demirhanaydin/t3-pstack` passed `package` and read `2.11.0` for `installed` (I1). Run with no `--source`, it failed `package` with `demirhanaydin/t3-pstack, which is neither chhoumann/t3-pstack nor --source`, and its fix named `pi --agent-dir <tmp> remove git:github.com/demirhanaydin/t3-pstack@pi-runtime`, the entry as written (measured).

## 6. Proof on real sessions

`tests/pi-e2e.test.mjs` installs this checkout with `pi --agent-dir <tmp> install` and runs rpc sessions against the stand-in provider. With `T3_PSTACK_E2E=1` and `pi` on PATH it passed 5 of 5 on Pi 1.8.0, three times (measured):

| Session | Sheet | T3 marker | `t3_pstack` section | `poteto-mode` listed | Tools |
| --- | --- | --- | --- | --- | --- |
| T3 session, role line | on | yes | mandate, sheet lines, plugin root | yes | the same as with no package |
| T3 session | off | yes | none | yes | |
| plain terminal | none | no | none | yes | |
| T3 session, another package's `agent` tool | none | yes | present | yes | Pi's own and `agent`, one warning in the rpc output |
| plain terminal, another package's `agent` tool | none | no | none | yes | Pi's own and `agent`, no warning |

The same file's suite in `tests/install-e2e.test.mjs` runs the installer into an isolated `HOME` whose T3 settings hold a `pi` instance with `PI_CODING_AGENT_DIR`. Both agent dirs get the entry, a second install changes nothing, `doctor` passes, an entry for pstack-claude draws the warning, and a T3 session on the instance's agent dir gets the routing text.

A Git source went through two sessions by hand, since the e2e installs from a local path (G1). `pi --agent-dir <tmp> install git:github.com/demirhanaydin/t3-pstack@pi-runtime` recorded the entry as written and cloned the branch to `<tmp>/git/github.com/demirhanaydin/t3-pstack`, with no ref in the path. The T3 session's request held the section, with that clone's `plugins/pstack` as the plugin root, and listed `poteto-mode` from it. The plain session's request held no section and listed the same skill. Both offered `read`, `bash`, `edit`, `write`, and nothing else.

The installer leaves only an entry in `settings.json`, so the same two sessions ran on an agent dir that held the entry and no clone (G2). Pi 1.8.0 cloned the branch at the session's start, to `<tmp>/git/github.com/demirhanaydin/t3-pstack`, and ran `npm install` there. Within 40 seconds the clone held 747 files. The first run's request then held the section, with the mandate, the `delegate_task` rule, and the clone's `plugins/pstack` as the plugin root, and offered `read`, `bash`, `edit`, `write`, and nothing else.

## Not checked

- Windows. The extension's PowerShell branch and the `pi` case of `session-start.ps1` run only in CI's Windows job (`tests/session-hook-windows.test.mjs`), and no Windows host ran Pi itself. On Linux, `tests/pi-extension.test.mjs` checks the arguments the extension hands `powershell.exe` against a stand-in.
- A real model. Every session used the stand-in provider.
- A Git source in the e2e. It installs from a local path, and the Git source above was checked by hand on a branch pinned with `@`. `pi update --extensions` on a clone (U1) was not run.
- Why a Git-installed pstack lists its skill as `pstack:poteto-mode` (K2), and the empty `changelogPath` on a filesystem that folds case.
- macOS and T3's desktop app.
- Whether a T3 thread compacts its session in a way that drops the section. The text is one prompt section, as T3's own instructions are, and Pi diffs the sections at each run.
- A `--agent-dir` inside a Pi instance's `launchArgs`. It overrides `PI_CODING_AGENT_DIR` (source: Pi's `docs/cli.md`), and neither T3's session lookup nor this installer reads it.

## Rerunning the checks

```shell
# The extension against a stand-in for Pi's API
npx -y bun test tests/pi-extension.test.mjs
# The package in the real pi on PATH
T3_PSTACK_E2E=1 GIT_CONFIG_GLOBAL=/dev/null npx -y bun test tests/pi-e2e.test.mjs --timeout 120000
# The installer, with its Pi suite
T3_PSTACK_E2E=1 GIT_CONFIG_GLOBAL=/dev/null npx -y bun test tests/install-e2e.test.mjs --timeout 300000
```

`bun` is not installed globally on the machine this was written on, so each command goes through `npx -y bun`.
