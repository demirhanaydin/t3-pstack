// t3-pstack for Pi. Pi runs no SessionStart hook, so this extension runs
// hooks/session-start.sh at a session's first run and adds its text to the
// system prompt as one section, the way T3's own bridge adds its orchestration
// section. The script gates on T3's markers and on the sheet's `session hook`
// line, so a plain terminal and another app get nothing. The package registers
// no tool, command, or flag: in a T3 session every pstack subagent is
// `delegate_task`, whose child is a T3 thread, while an agent that an
// extension's own tool starts is a process only that extension knows about.
import { execFileSync } from "node:child_process";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// plugins/pstack, the directory that holds skills/, agents/, and hooks/.
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const SECTION = "t3_pstack";
const FOREIGN_TOOL = "agent";

function sessionStartText(): string {
  const windows = process.platform === "win32";
  const script = join(root, "hooks", windows ? "session-start.ps1" : "session-start.sh");
  // The PowerShell script finds the plugin root from its own path, as Kiro's hooks file runs it.
  const args = windows ? ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script, "pi"] : [script, "pi", root];
  try {
    return execFileSync(windows ? "powershell.exe" : "sh", args, { encoding: "utf8" });
  } catch (error: unknown) {
    console.error(`t3-pstack: the session-start hook failed: ${error instanceof Error ? error.message : String(error)}`);
    return "";
  }
}

// A property of a value the host hands over, which an older Pi may shape
// differently from the types this was written against.
function property(value: unknown, name: string): unknown {
  return typeof value === "object" && value !== null && name in value ? Reflect.get(value, name) : undefined;
}

const fromAnotherPackage = (tool: unknown): boolean => {
  if (property(tool, "name") !== FOREIGN_TOOL) return false;
  const path = property(property(tool, "sourceInfo"), "path");
  return typeof path === "string" && path !== root && !path.startsWith(root + sep);
};

export default function t3pstack(pi: ExtensionAPI) {
  // One text per session, read at its first run, so the system prompt holds
  // still while a chat edits the sheet underneath it.
  let text: string | undefined;
  let warned = false;

  pi.on("before_agent_start", (event, ctx) => {
    text ??= sessionStartText();
    const options = event.systemPromptOptions;
    const sections = options?.sections;
    if (!text || options?.forceSystemPrompt !== undefined || !sections || typeof sections !== "object") return;
    sections[SECTION] = text;

    // T3 shows a delegate_task child as a thread. It never sees a child that
    // another package's agent tool starts, so say so once per session. A tool
    // can register after the first run, so each run looks again until then.
    if (warned || typeof pi.getAllTools !== "function" || !ctx.hasUI) return;
    if (!pi.getAllTools().some(fromAnotherPackage)) return;
    warned = true;
    ctx.ui.notify(
      `t3-pstack: the ${FOREIGN_TOOL} tool comes from another Pi package, and T3 cannot see the agents it starts. Use delegate_task here, or remove that package with pi remove.`,
      "warning",
    );
  });
}
