// plugins/pstack/pi/index.ts as Pi runs it, through a stand-in for the
// ExtensionAPI: the package registers nothing, adds the hook's text as one
// system prompt section at a session's first run, and warns once when another
// package registers a tool named `agent`. tests/pi-e2e.test.mjs runs the
// package in the real `pi`.
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

import t3pstack from "../plugins/pstack/pi/index.ts";
import { piParagraph, t3Env } from "./session-hook-hosts.mjs";

// The extension derives its plugin root from its own file, with no trailing slash.
const pluginRoot = fileURLToPath(new URL("../plugins/pstack", import.meta.url));
const SECTION = "t3_pstack";

const scratch = [];
const tmp = () => {
  const dir = mkdtempSync(join(tmpdir(), "t3-pstack-pi-"));
  scratch.push(dir);
  return dir;
};
afterEach(() => {
  while (scratch.length) rmSync(scratch.pop(), { recursive: true, force: true });
});

// The extension runs the hook in a child that inherits this process's
// environment, and the shell that runs this suite may carry T3's own markers,
// so each case sets the variables the hook reads and restores them after.
const READ = ["PATH", "HOME", "XDG_CONFIG_HOME", ...new Set(Object.values(t3Env).flatMap(Object.keys))];
function withEnv(env, run) {
  const saved = Object.fromEntries(READ.map((name) => [name, process.env[name]]));
  for (const name of READ) delete process.env[name];
  Object.assign(process.env, env);
  try {
    return run();
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

// The environment of a session T3 started, and of a plain terminal, each in a
// home with no model sheet, so the hook stays on.
const t3 = (home) => ({ PATH: process.env.PATH, HOME: home, T3CODE_THREAD_ID: "thread-1" });
const terminal = (home) => ({ PATH: process.env.PATH, HOME: home });

// What the hook prints under an environment, run the way the extension runs it.
const hookText = (env) => spawnSync("sh", [join(pluginRoot, "hooks/session-start.sh"), "pi", pluginRoot], { env, encoding: "utf8" }).stdout;

// Pi's ExtensionAPI as far as the extension uses it. Each registration throws,
// so a tool, command, or flag the package adds fails the test. `events` names
// what it subscribes to, and `tools` is the list `getAllTools` returns, the
// same list each time, as Pi holds it.
function session({ tools = [], hasTools = true, hasUI = true } = {}) {
  const events = new Map();
  const refuse = (what) => () => {
    throw new Error(`the package registered a ${what}`);
  };
  t3pstack({
    on: (event, handler) => events.set(event, handler),
    registerTool: refuse("tool"),
    registerCommand: refuse("command"),
    registerFlag: refuse("flag"),
    ...(hasTools && { getAllTools: () => tools }),
  });
  const notices = [];
  const ctx = { hasUI, ui: { notify: (message, type) => notices.push({ message, type }) } };
  // One run's `before_agent_start`, as Pi calls it. Returns the options.
  const run = (options = { sections: {} }) => {
    events.get("before_agent_start")({ systemPrompt: "", systemPromptOptions: options }, ctx);
    return options;
  };
  return { events, notices, run };
}

// A tool as `getAllTools` reports it. `sourceInfo.path` is the file that
// registered it, or `builtin:<name>` for a shipped tool.
const tool = (name, path) => ({ name, description: `${name} tool`, parameters: { type: "object" }, sourceInfo: { path, source: "extension", scope: "user", origin: "package" } });
const shipped = () => [tool("read", "builtin:read"), tool("bash", "builtin:bash")];
const foreignAgent = () => tool("agent", join(tmpdir(), "pstack/extensions/agent.ts"));

describe("the Pi extension", () => {
  test("subscribes to before_agent_start alone, and registers no tool, command, or flag", () => {
    expect([...session().events.keys()]).toEqual(["before_agent_start"]);
  });

  test("adds the hook's output as one section in a session T3 started", () => {
    const home = tmp();
    withEnv(t3(home), () => {
      const options = session(shipped()).run({ sections: { existing: "kept" } });
      expect(options.sections).toEqual({ existing: "kept", [SECTION]: hookText(t3(home)) });
      expect(options.sections[SECTION]).toContain("You have t3-pstack, pstack for T3 Code.");
      expect(options.sections[SECTION].endsWith(`\n${piParagraph(pluginRoot)}\n`)).toBe(true);
    });
  });

  test("adds no section outside T3, and leaves the other sections as they were", () => {
    const home = tmp();
    withEnv(terminal(home), () => {
      expect(session(shipped()).run({ sections: { existing: "kept" } }).sections).toEqual({ existing: "kept" });
    });
  });

  test("adds no section when the machine sheet turns the hook off", () => {
    const home = tmp();
    mkdirSync(join(home, "xdg/t3-pstack"), { recursive: true });
    writeFileSync(join(home, "xdg/t3-pstack/models.md"), "bug-fix: configured-model\nsession hook: off\n");
    withEnv({ ...t3(home), XDG_CONFIG_HOME: join(home, "xdg") }, () => {
      expect(session().run().sections).toEqual({});
    });
  });

  test("leaves the sections alone when another extension forces the system prompt", () => {
    const home = tmp();
    withEnv(t3(home), () => {
      const options = session().run({ sections: {}, forceSystemPrompt: "my prompt" });
      expect(options.sections).toEqual({});
      expect(options.forceSystemPrompt).toBe("my prompt");
    });
  });

  test("a session keeps the text of its first run while the environment changes under it", () => {
    const home = tmp();
    withEnv(t3(home), () => {
      const at = session();
      const text = at.run().sections[SECTION];
      expect(text).toBe(hookText(t3(home)));
      withEnv(terminal(home), () => expect(at.run().sections).toEqual({ [SECTION]: text }));
    });
  });

  test("a hook that fails adds no text and says so on stderr", () => {
    const home = tmp();
    const empty = join(home, "no-sh-on-this-path");
    mkdirSync(empty);
    const error = spyOn(console, "error").mockImplementation(() => {});
    let lines;
    try {
      withEnv({ ...t3(home), PATH: empty }, () => expect(session().run().sections).toEqual({}));
      lines = error.mock.calls.map(([line]) => line);
    } finally {
      error.mockRestore();
    }
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^t3-pstack: the session-start hook failed: /);
  });

  // The PowerShell script finds the plugin root from its own folder, so on
  // Windows the extension passes `pi` and no root.
  test("on Windows it runs session-start.ps1 with `pi` and no plugin root", () => {
    const home = tmp();
    const bin = join(home, "bin");
    const args = join(home, "args.txt");
    mkdirSync(bin);
    writeFileSync(join(bin, "powershell.exe"), `#!/bin/sh\nprintf '%s\\n' "$@" > "${args}"\nprintf 'windows text'\n`);
    chmodSync(join(bin, "powershell.exe"), 0o755);
    const platform = process.platform;
    Object.defineProperty(process, "platform", { value: "win32", configurable: true });
    try {
      withEnv({ ...t3(home), PATH: `${bin}${delimiter}${process.env.PATH}` }, () => {
        expect(session().run().sections).toEqual({ [SECTION]: "windows text" });
      });
    } finally {
      Object.defineProperty(process, "platform", { value: platform, configurable: true });
    }
    expect(readFileSync(args, "utf8").split("\n")).toEqual(["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(pluginRoot, "hooks/session-start.ps1"), "pi", ""]);
  });
});

describe("the warning about another package's agent tool", () => {
  const warning = { message: expect.stringContaining("T3 cannot see the agents it starts"), type: "warning" };

  test("it fires once per session, however many runs see the tool", () => {
    const home = tmp();
    withEnv(t3(home), () => {
      const at = session({ tools: [...shipped(), foreignAgent()] });
      at.run();
      at.run();
      at.run();
      expect(at.notices).toEqual([warning]);
      expect(at.notices[0].message).toContain("Use delegate_task here");
      expect(at.notices[0].message).toContain("pi remove");
    });
  });

  test("it fires on the run that first sees the tool, also when it registers after the first run", () => {
    const home = tmp();
    withEnv(t3(home), () => {
      const tools = shipped();
      const at = session({ tools });
      at.run();
      expect(at.notices).toEqual([]);
      tools.push(foreignAgent());
      at.run();
      at.run();
      expect(at.notices).toEqual([warning]);
    });
  });

  test("it never fires for a shipped tool, a tool of another name, or an agent tool from this package", () => {
    const home = tmp();
    withEnv(t3(home), () => {
      for (const tools of [shipped(), [...shipped(), tool("subagent", join(home, "subagent/index.ts"))], [...shipped(), tool("agent", join(pluginRoot, "pi/index.ts"))]]) {
        const at = session({ tools });
        at.run();
        at.run();
        expect(at.notices).toEqual([]);
      }
    });
  });

  test("it never fires outside T3, where that tool is how a chat dispatches", () => {
    const home = tmp();
    withEnv(terminal(home), () => {
      const at = session({ tools: [...shipped(), foreignAgent()] });
      at.run();
      expect(at.notices).toEqual([]);
    });
  });

  // Print mode has no UI, and an older Pi may lack getAllTools. The section is
  // added either way.
  test("it needs a UI and a tool list to read, and adds the section without either", () => {
    const home = tmp();
    withEnv(t3(home), () => {
      const noUi = session({ tools: [...shipped(), foreignAgent()], hasUI: false });
      expect(noUi.run().sections[SECTION]).toBeDefined();
      expect(noUi.notices).toEqual([]);
      const noTools = session({ hasTools: false });
      expect(noTools.run().sections[SECTION]).toBeDefined();
      expect(noTools.notices).toEqual([]);
    });
  });
});
