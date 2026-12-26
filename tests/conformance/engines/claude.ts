import { bash, scripted, write } from "../../e2e/client.ts";
import type { Capability, EngineFixture, ModelCall } from "../engine.ts";

const MESSAGES_URL = "E2E_MESSAGES_URL";
// The release runs auto mode and the fake's safety check allows every call,
// so no shell line (nor a write under .claude/) reaches a person; a write
// under .kube/ does in every mode. The approval "command" names that Write
// step.
const APPROVAL = "write .kube/approved.txt";

/** claude_agent_sdk against the compose fake Messages API. */
export function claudeEngine(env = process.env): EngineFixture {
  const messagesUrl = env[MESSAGES_URL];
  if (!messagesUrl) throw new Error(`${MESSAGES_URL} is unset`);
  return {
    runtimeKind: "claude_agent_sdk",
    connectionId: "fake-messages",
    cardModel: "claude-sonnet-5",
    repositoryId: "sample-app",
    // The Claude engine enforces its budget inside the SDK, and the fake
    // Messages API reports no scripted usage.
    capabilities: new Set<Capability>(),
    approvalCommand: APPROVAL,
    prompt: (script) =>
      scripted(
        script.id,
        script.commands.map((command) =>
          command === APPROVAL
            ? write(".kube/approved.txt", "conformance\n")
            : bash(command),
        ),
        script.final,
        script.finalDelayMs,
        script.thinking,
      ),
    async modelCalls(id) {
      const response = await fetch(
        `${messagesUrl}/requests?spec=${encodeURIComponent(id)}`,
      );
      return (await response.json()) as ModelCall[];
    },
  };
}
