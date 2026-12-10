// The host gate every SessionStart implementation must agree on:
// session-start.sh and session-start.ps1. The routing text names T3's tools,
// so it reaches only a session T3 Code started, which T3 marks in the
// environment it hands the host (t3code's ClaudeHome.ts and ClaudeAdapterV2.ts,
// CodexProvider.ts, provider-acp's adapter.ts, and antigravityAuthSupport.ts).
// A plain terminal and another app, such as Orca, set none of the markers.

const thread = { T3CODE_THREAD_ID: "thread-1" };
const acp = { ...thread, T3_ACP_MCP_ENDPOINT: "http://127.0.0.1:4100/mcp" };

// The markers T3 sets for each runtime the hook runs on. Devin runs as an ACP
// agent, as Kiro does.
export const t3Env = {
  claude: { CLAUDE_CODE_ENTRYPOINT: "t3-code", ...thread },
  codex: { CODEX_INTERNAL_ORIGINATOR_OVERRIDE: "T3 Code" },
  antigravity: { GEMINI_HOME: "/Users/u/.t3/userdata/providers/antigravity/default" },
  devin: acp,
  kiro: acp,
  // T3 sets no marker on the OpenCode server it starts. hooks/opencode.mjs
  // finds T3's orchestration section in the session instead, and runs the
  // hook only there (docs/OPENCODE.md).
  opencode: {},
  // T3 sets the thread's ID on the Pi it starts (provider-pi/src/server/adapter.ts,
  // `environment: { ...options.environment, T3CODE_THREAD_ID: input.threadId }`),
  // and plugins/pstack/pi/index.ts runs the hook on its first run.
  pi: thread,
};

// The paragraph both hook scripts print for Pi after the context, with the
// plugin root each is given. tests/session-hook.test.mjs and
// tests/session-hook-windows.test.mjs hold each script to it.
export const piParagraph = (root) =>
  `On Pi, t3-pstack is a Pi package and \`<plugin root>\` is \`${root}\`. Pi has no skill tool. To invoke a skill this text names, such as \`poteto-mode\`, find it in the available-skills list and read the SKILL.md at the location it gives. This package adds no subagent tool. Every pstack subagent is \`delegate_task\`, and its child is a T3 thread whatever provider this chat runs on. An \`agent\` tool from another package, such as pstack, starts agents T3 cannot see, so do not use it here.`;

// The variables an Orca session sets, none of them T3's. Orca's own
// environment carries T3CODE_TELEMETRY_ENABLED, so no T3CODE_ prefix counts.
const orcaChat = {
  ORCA_AGENT_SESSION_ID: "1",
  ORCA_STRUCTURED_SESSION: "1",
  CLAUDE_CODE_ENTRYPOINT: "orca",
  T3CODE_TELEMETRY_ENABLED: "false",
};

export const hostCases = [
  { name: "T3 Claude Code", env: t3Env.claude, t3: true },
  // A Claude home's settings can replace T3's entrypoint, never the thread.
  { name: "T3 Claude Code whose settings set another entrypoint", env: { ...thread, CLAUDE_CODE_ENTRYPOINT: "sdk-ts" }, t3: true },
  { name: "T3 Claude Code's entrypoint alone", env: { CLAUDE_CODE_ENTRYPOINT: "t3-code" }, t3: true },
  { name: "T3 Pi", env: t3Env.pi, t3: true },
  { name: "T3 Codex", env: t3Env.codex, t3: true },
  { name: "a T3 ACP agent", env: acp, t3: true },
  { name: "T3's ACP endpoint alone", env: { T3_ACP_MCP_ENDPOINT: acp.T3_ACP_MCP_ENDPOINT }, t3: true },
  { name: "T3 Antigravity", env: t3Env.antigravity, t3: true },
  { name: "T3 Antigravity on a dev server", env: { GEMINI_HOME: "/Users/u/.t3/dev/providers/antigravity/work" }, t3: true },
  { name: "T3 Antigravity under T3CODE_HOME", env: { GEMINI_HOME: "/srv/t3/userdata/providers/antigravity/default" }, t3: true },
  { name: "T3 Claude Code from a T3 server started in an Orca terminal", env: { ORCA_PANE_KEY: "1", ...t3Env.claude }, t3: true },
  { name: "T3 Codex from a T3 server started in an Orca terminal", env: { ORCA_PANE_KEY: "1", ...t3Env.codex }, t3: true },
  { name: "an Orca chat", env: orcaChat, t3: false },
  { name: "an Orca terminal", env: { ORCA_PANE_KEY: "1" }, t3: false },
  { name: "a plain terminal", env: {}, t3: false },
  { name: "a plain Claude Code CLI", env: { CLAUDE_CODE_ENTRYPOINT: "cli" }, t3: false },
  { name: "Antigravity outside T3", env: { GEMINI_HOME: "/Users/u/.gemini" }, t3: false },
  { name: "empty T3 markers", env: { T3CODE_THREAD_ID: "", T3_ACP_MCP_ENDPOINT: "", CLAUDE_CODE_ENTRYPOINT: "", CODEX_INTERNAL_ORIGINATOR_OVERRIDE: "", GEMINI_HOME: "" }, t3: false },
  { name: "a near-miss Codex originator", env: { CODEX_INTERNAL_ORIGINATOR_OVERRIDE: "T3 Code Desktop" }, t3: false },
];
