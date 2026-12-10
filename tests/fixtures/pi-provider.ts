// A provider for tests/pi-e2e.test.mjs, loaded by Pi with `-e`. It talks to a
// stand-in server the test runs, so a Pi session sends its real request
// somewhere local that records it and replies. T3_PSTACK_FOREIGN_AGENT=1 also
// registers a tool named `agent`, as another package, such as pstack, does.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import Type from "typebox";

export default function probe(pi: ExtensionAPI) {
  pi.registerProvider("probe", {
    name: "Probe",
    baseUrl: `${process.env.T3_PSTACK_PROBE_URL}/v1`,
    apiKey: "probe",
    api: "openai-completions",
    models: [
      {
        type: "chat",
        id: "probe-chat",
        name: "Probe Chat",
        reasoning: false,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128000,
        maxTokens: 8192,
      },
    ],
  });
  if (process.env.T3_PSTACK_FOREIGN_AGENT === "1") {
    pi.registerTool({
      name: "agent",
      label: "agent",
      description: "A stand-in for another package's agent tool.",
      parameters: Type.Object({}),
      async execute() {
        return { content: [{ type: "text", text: "not run" }], details: {} };
      },
    });
  }
}
