import { afterEach, expect, test } from "bun:test";
import {
  type FakeAnthropicServer,
  startFakeAnthropicServer,
  textReply,
} from "@werft-ai/testkit/fake-anthropic";
import {
  createIsolatedWorkspace,
  type IsolatedWorkspace,
} from "@werft-ai/testkit/workspace";
import { ClaudeSdkRuntime } from "./runtime.ts";

const MODEL = "claude-sonnet-5";
const SUBAGENT = "HARNESS_SUBAGENT";
const ASKED_FOR = 30;
const LIMIT = 20;

let isolated: IsolatedWorkspace | undefined;
let server: FakeAnthropicServer | undefined;

afterEach(async () => {
  server?.stop();
  await isolated?.dispose();
  isolated = undefined;
  server = undefined;
});

test("of 30 subagents started in one reply, 20 run at once and the rest are refused", async () => {
  isolated = await createIsolatedWorkspace({ prefix: "subagent-limit-" });
  const results = new Map<string, { refused: boolean; text: string }>();
  // No subagent is answered until the main thread has heard of every start,
  // so all that started are running at once.
  const told = Promise.withResolvers<void>();
  server = startFakeAnthropicServer(async ({ body }) => {
    const messages = (body.messages ?? []) as {
      content?: unknown;
      role?: string;
    }[];
    if (JSON.stringify(messages[0]).includes(SUBAGENT)) {
      await told.promise;
      return textReply("done");
    }
    if (!messages.some(({ role }) => role === "assistant")) {
      return {
        content: Array.from({ length: ASKED_FOR }, (_, i) => ({
          type: "tool_use" as const,
          id: `toolu_${i}`,
          name: "Agent",
          input: {
            description: "probe",
            prompt: `${SUBAGENT} ${i}`,
            subagent_type: "general-purpose",
          },
        })),
        stopReason: "tool_use",
      };
    }
    for (const { content } of messages) {
      if (!Array.isArray(content)) continue;
      for (const block of content) {
        if (block.type !== "tool_result") continue;
        results.set(block.tool_use_id, {
          refused: block.is_error === true,
          text: JSON.stringify(block.content),
        });
      }
    }
    told.resolve();
    return textReply("done");
  });
  const { home, workspace } = isolated;
  const run = new ClaudeSdkRuntime({
    endpoints: [server.url],
    models: [MODEL],
  }).start(
    {
      claudeConfigDir: home,
      correlationId: "subagent-limit",
      cwd: workspace,
      home,
      maxTurns: 4,
      mode: "new",
      model: MODEL,
      permissionMode: "auto",
      profile: {
        kind: "anthropic",
        endpoint: server.url,
        auth: { kind: "api_key", value: "placeholder-local" },
        principal: { ownerScope: "owner-a" },
      },
      settingSources: [],
      tools: ["Agent"],
    },
    { onPermission: async () => ({ behavior: "deny", message: "none" }) },
  );
  run.send({ message: "go", uuid: crypto.randomUUID() });
  run.finishInput();
  for await (const _frame of run) {
    // Drained so the run can end.
  }
  const refused = [...results.values()].filter((result) => result.refused);
  expect(results.size).toBe(ASKED_FOR);
  expect(refused).toHaveLength(ASKED_FOR - LIMIT);
  for (const { text } of refused) {
    expect(text).toContain("Concurrent subagent limit reached");
  }
}, 120_000);
