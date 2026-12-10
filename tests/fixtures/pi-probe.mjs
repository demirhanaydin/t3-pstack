// The stand-in provider and the rpc session that tests/pi-e2e.test.mjs and the
// Pi suite of tests/install-e2e.test.mjs share. A Pi session in rpc mode, the
// mode T3 starts Pi in, talks to a provider served in this process, which
// records each request and streams one reply, so a test reads the exact system
// prompt and tool list the session sent.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

// Loaded with `-e`: registers the provider that talks to `serve`, and with
// T3_PSTACK_FOREIGN_AGENT=1 a tool named `agent`, as another package does.
export const PROVIDER = fileURLToPath(new URL("pi-provider.ts", import.meta.url));

export const ROUTING = "You have t3-pstack, pstack for T3 Code.";

// An OpenAI-compatible provider on a port of its own. `state.requests` gets
// each request body.
export function serve(state) {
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

// The environment of one session: only what Pi needs, with `extra` over it.
// The shell that runs the suite may carry T3's own markers, so nothing else
// is passed through.
export function sessionEnv(port, extra = {}) {
  return { PATH: process.env.PATH, T3_PSTACK_PROBE_URL: `http://127.0.0.1:${port}`, ...extra };
}

// One Pi rpc session on `agentDir`: a prompt, then the end of stdin once the
// run has ended, which makes Pi exit. Returns the request it sent, its rpc
// output, and its exit code.
export function session(pi, { agentDir, cwd, env, state, foreignAgent = false }) {
  return new Promise((done) => {
    const child = spawn(pi, ["--agent-dir", agentDir, "--mode", "rpc", "--no-session", "--no-mcp", "--offline", "--model", "probe/probe-chat", "-e", PROVIDER], {
      cwd,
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

export const systemOf = (request) =>
  request.messages
    .filter((message) => message.role === "system")
    .map((message) => (typeof message.content === "string" ? message.content : message.content.map((part) => part.text ?? "").join("")))
    .join("\n");
export const sectionOf = (system) => /<t3_pstack>([\s\S]*?)<\/t3_pstack>/.exec(system)?.[1];
export const toolsOf = (request) => request.tools.map((tool) => tool.function.name);
export const notificationsOf = (stdout) => stdout.split("\n").filter((line) => line.includes('"method":"notify"'));
