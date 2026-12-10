// The Pi package end to end, on the real `pi` on PATH (Pi 1.8.0 when this was
// written). It runs when T3_PSTACK_E2E=1. The installer is not involved: `pi
// --agent-dir <tmp> install <this checkout>` loads the package the way a user's
// does. Each session runs in rpc mode, the mode T3 starts Pi in, against a
// stand-in provider served here, which records each request, so a test reads the
// exact system prompt and tool list a session sent. Every session gets a whole
// environment of its own, since the shell that runs this suite may carry T3's
// own markers.
//
//   T3_PSTACK_E2E=1 GIT_CONFIG_GLOBAL=/dev/null bun test tests/pi-e2e.test.mjs --timeout 120000
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { resolveCli } from "../tools/install/common.mjs";
import { piParagraph } from "./session-hook-hosts.mjs";

const repoRoot = realpathSync(fileURLToPath(new URL("..", import.meta.url)));
const pluginRoot = join(repoRoot, "plugins/pstack");
const provider = fileURLToPath(new URL("fixtures/pi-provider.ts", import.meta.url));
const ROUTING = "You have t3-pstack, pstack for T3 Code.";
const enabled = process.env.T3_PSTACK_E2E === "1";
const pi = enabled ? resolveCli("pi") : undefined;

// An OpenAI-compatible provider that records each request body and streams one
// reply, so Pi finishes its run with no model.
function serve(state) {
  const chunk = (delta, finish = null) =>
    `data: ${JSON.stringify({ id: "e2e", object: "chat.completion.chunk", created: 0, model: "probe-chat", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
  const usage = `data: ${JSON.stringify({ id: "e2e", object: "chat.completion.chunk", created: 0, model: "probe-chat", choices: [], usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 } })}\n\n`;
  return Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      if (!req.url.includes("/chat/completions")) return new Response("not found", { status: 404 });
      state.requests.push(await req.json());
      return new Response(`${chunk({ role: "assistant", content: "probe reply" })}${chunk({}, "stop")}${usage}data: [DONE]\n\n`, {
        headers: { "content-type": "text/event-stream" },
      });
    },
  });
}

// One Pi rpc session: a prompt, then the end of stdin once the run has ended,
// which makes Pi exit. Returns the request it sent and its rpc output.
function session(agentDir, env, { foreignAgent = false } = {}) {
  return new Promise((done) => {
    const child = spawn(pi, ["--agent-dir", agentDir, "--mode", "rpc", "--no-session", "--no-mcp", "--offline", "--model", "probe/probe-chat", "-e", provider], {
      cwd: join(root, "work"),
      env: { ...env, ...(foreignAgent && { T3_PSTACK_FOREIGN_AGENT: "1" }) },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (data) => {
      stdout += data;
      if (stdout.includes('"agent_end"')) child.stdin.end();
    });
    child.stderr.on("data", (data) => (stderr += data));
    const timer = setTimeout(() => child.kill("SIGKILL"), 60_000);
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ code, stdout, stderr, request: state.requests.at(-1) });
    });
    child.stdin.write(`${JSON.stringify({ id: "p1", type: "prompt", message: "probe" })}\n`);
  });
}

const systemOf = (request) =>
  request.messages
    .filter((message) => message.role === "system")
    .map((message) => (typeof message.content === "string" ? message.content : message.content.map((part) => part.text ?? "").join("")))
    .join("\n");
const sectionOf = (system) => /<t3_pstack>([\s\S]*?)<\/t3_pstack>/.exec(system)?.[1];
const toolsOf = (request) => request.tools.map((tool) => tool.function.name);
const listsSkill = (system) => system.includes(`<location>${join(pluginRoot, "skills/poteto-mode/SKILL.md")}</location>`);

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
// The environment of a session T3 started, or of a plain terminal, each with
// the stand-in provider as its only model.
const envOf = (t3, extra = {}) => ({ PATH: process.env.PATH, HOME: home, T3_PSTACK_PROBE_URL: `http://127.0.0.1:${server.port}`, ...(t3 && { T3CODE_THREAD_ID: "thread-1" }), ...extra });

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

  // A session with no package at all: what Pi offers without t3-pstack.
  async function bare(t3 = true) {
    state.requests = [];
    const run = await session(join(root, "bare"), envOf(t3));
    expect(run.code, run.stderr).toBe(0);
    expect(run.request).toBeDefined();
    return run;
  }

  async function packaged(t3 = true, options = {}) {
    state.requests = [];
    const run = await session(agentDir(), envOf(t3), options);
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
    expect(stdout).not.toContain('"method":"notify"');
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
    const warnings = (stdout) => stdout.split("\n").filter((line) => line.includes('"method":"notify"'));
    const inT3 = await packaged(true, { foreignAgent: true });
    expect(sectionOf(systemOf(inT3.request))).toContain(ROUTING);
    expect(toolsOf(inT3.request)).toEqual([...toolsOf((await bare()).request), "agent"]);
    expect(warnings(inT3.stdout)).toHaveLength(1);
    expect(JSON.parse(warnings(inT3.stdout)[0])).toMatchObject({ type: "extension_ui_request", notifyType: "warning", message: expect.stringContaining("T3 cannot see the agents it starts") });

    const inTerminal = await packaged(false, { foreignAgent: true });
    expect(toolsOf(inTerminal.request)).toContain("agent");
    expect(warnings(inTerminal.stdout)).toEqual([]);
  });
});
