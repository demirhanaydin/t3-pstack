// The Pi package end to end, on the real `pi` on PATH (Pi 1.8.0 when this was
// written). It runs when T3_PSTACK_E2E=1. The installer is not involved: `pi
// --agent-dir <tmp> install <this checkout>` loads the package the way a user's
// does. Each session runs in rpc mode, the mode T3 starts Pi in, against a
// stand-in provider the test serves (fixtures/pi-probe.mjs), so a test reads the
// exact system prompt and tool list a session sent. Every session gets a whole
// environment of its own, since the shell that runs this suite may carry T3's
// own markers.
//
//   T3_PSTACK_E2E=1 GIT_CONFIG_GLOBAL=/dev/null bun test tests/pi-e2e.test.mjs --timeout 120000
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { resolveCli } from "../tools/install/common.mjs";
import { ROUTING, notificationsOf, sectionOf, serve, session, sessionEnv, systemOf, toolsOf } from "./fixtures/pi-probe.mjs";
import { piParagraph } from "./session-hook-hosts.mjs";

const repoRoot = realpathSync(fileURLToPath(new URL("..", import.meta.url)));
const pluginRoot = join(repoRoot, "plugins/pstack");
const enabled = process.env.T3_PSTACK_E2E === "1";
const pi = enabled ? resolveCli("pi") : undefined;

let state;
let server;
let root;
let home;
const agentDir = () => join(root, "agent");
const sheet = () => join(home, ".config/t3-pstack/models.md");
const writeSheet = (text) => {
  mkdirSync(join(home, ".config/t3-pstack"), { recursive: true });
  writeFileSync(sheet(), text);
};
// The environment of a session T3 started, or of a plain terminal.
const envOf = (t3, extra = {}) => sessionEnv(server.port, { HOME: home, ...(t3 && { T3CODE_THREAD_ID: "thread-1" }), ...extra });
const listsSkill = (system) => system.includes(`<location>${join(pluginRoot, "skills/poteto-mode/SKILL.md")}</location>`);

describe.skipIf(!enabled || !pi)("the Pi package, end to end", () => {
  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "t3-pstack-pi-e2e-")));
    home = join(root, "home");
    for (const dir of [home, join(root, "bare"), join(root, "work")]) mkdirSync(dir, { recursive: true });
    state = { requests: [] };
    server = serve(state);
    const install = spawnSync(pi, ["--agent-dir", agentDir(), "install", repoRoot], { cwd: root, env: envOf(false), encoding: "utf8" });
    expect({ status: install.status, stderr: install.stderr }).toEqual({ status: 0, stderr: "" });
  });

  afterAll(() => {
    server?.stop(true);
    if (root) rmSync(root, { recursive: true, force: true });
  });

  // A session on an agent dir with no package at all: what Pi offers without t3-pstack.
  async function bare(t3 = true) {
    state.requests = [];
    const run = await session(pi, { agentDir: join(root, "bare"), cwd: join(root, "work"), env: envOf(t3), state });
    expect(run.code, run.stderr).toBe(0);
    expect(run.request).toBeDefined();
    return run;
  }

  async function packaged(t3 = true, options = {}) {
    state.requests = [];
    const run = await session(pi, { agentDir: agentDir(), cwd: join(root, "work"), env: envOf(t3), state, ...options });
    expect(run.code, run.stderr).toBe(0);
    expect(run.request).toBeDefined();
    return run;
  }

  test("`pi install` records this checkout as the agent dir's one package, and loads it from there", async () => {
    const settings = JSON.parse(readFileSync(join(agentDir(), "settings.json"), "utf8"));
    expect(settings.packages.map((entry) => resolve(agentDir(), entry))).toEqual([repoRoot]);
    const { request } = await packaged(false);
    expect(listsSkill(systemOf(request))).toBe(true);
  });

  test("a session T3 started gets the mandate, the sheet's role lines, and the plugin root, and the package adds no tool", async () => {
    writeSheet("# defaults: 1\nbug-fix: probe/probe/probe-chat\nsession hook: on\n");
    const { request, stdout } = await packaged(true);
    const section = sectionOf(systemOf(request));
    expect(section).toContain(ROUTING);
    expect(section).toContain(`Model sheet (${sheet()}):\n# defaults: 1\nbug-fix: probe/probe/probe-chat\n`);
    // The paragraph sits between the mandate and the sheet's lines.
    const paragraph = section.indexOf(piParagraph(pluginRoot));
    expect(paragraph).toBeGreaterThan(section.indexOf(ROUTING));
    expect(paragraph).toBeLessThan(section.indexOf("Model sheet ("));
    expect(listsSkill(systemOf(request))).toBe(true);
    expect(toolsOf(request)).toEqual(toolsOf((await bare()).request));
    expect(notificationsOf(stdout)).toEqual([]);
  });

  test("an off sheet keeps the skills and drops the section", async () => {
    writeSheet("bug-fix: probe/probe/probe-chat\nsession hook: off\n");
    const { request } = await packaged(true);
    expect(sectionOf(systemOf(request))).toBeUndefined();
    expect(listsSkill(systemOf(request))).toBe(true);
    expect(systemOf(request)).not.toContain(ROUTING);
  });

  test("a plain terminal keeps the skills and gets no section", async () => {
    rmSync(sheet(), { force: true });
    const { request } = await packaged(false);
    expect(sectionOf(systemOf(request))).toBeUndefined();
    expect(listsSkill(systemOf(request))).toBe(true);
    expect(systemOf(request)).not.toContain(ROUTING);
  });

  test("another package's agent tool draws one warning in the rpc output of a T3 session, and none elsewhere", async () => {
    const inT3 = await packaged(true, { foreignAgent: true });
    expect(sectionOf(systemOf(inT3.request))).toContain(ROUTING);
    expect(toolsOf(inT3.request)).toEqual([...toolsOf((await bare()).request), "agent"]);
    expect(notificationsOf(inT3.stdout)).toHaveLength(1);
    expect(JSON.parse(notificationsOf(inT3.stdout)[0])).toMatchObject({ type: "extension_ui_request", notifyType: "warning", message: expect.stringContaining("T3 cannot see the agents it starts") });

    const inTerminal = await packaged(false, { foreignAgent: true });
    expect(toolsOf(inTerminal.request)).toContain("agent");
    expect(notificationsOf(inTerminal.stdout)).toEqual([]);
  });
});
