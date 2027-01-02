import { afterEach, describe, expect, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type FakeAnthropicServer,
  overloadedError,
  type RecordedRequest,
  startFakeAnthropicServer,
  textReply,
} from "@werft-ai/testkit/fake-anthropic";
import {
  createIsolatedWorkspace,
  type IsolatedWorkspace,
} from "@werft-ai/testkit/workspace";
import { ClaudeSdkRuntime } from "./runtime.ts";

const MODEL = "claude-opus-5-5";
const OTHER = "claude-sonnet-5-5";

let isolated: IsolatedWorkspace | undefined;
let server: FakeAnthropicServer | undefined;

afterEach(async () => {
  server?.stop();
  await isolated?.dispose();
  isolated = undefined;
  server = undefined;
});

/** What the provider answers when its safety check turns a request away. */
function flagged(category: string): Response {
  const events = [
    {
      type: "message_start",
      message: {
        id: "msg_flagged",
        type: "message",
        role: "assistant",
        model: MODEL,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 0 },
      },
    },
    {
      type: "message_delta",
      delta: {
        stop_reason: "refusal",
        stop_sequence: null,
        stop_details: { type: "refusal", category, explanation: null },
      },
      usage: { output_tokens: 1 },
    },
    { type: "message_stop" },
  ];
  return new Response(
    events
      .map(
        (event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
      )
      .join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

/** One turn on `MODEL`; any other model would answer it. */
async function oneTurn(
  refuse: (request: RecordedRequest) => Response | undefined,
) {
  isolated = await createIsolatedWorkspace({ prefix: "model-stays-" });
  const { home, workspace } = isolated;
  await writeFile(
    join(workspace, ".claude", "settings.json"),
    JSON.stringify({ fallbackModel: [OTHER], switchModelsOnFlag: true }),
  );
  const fake = startFakeAnthropicServer(textReply("answered"), {
    admit: (request) =>
      request.body.model === MODEL ? refuse(request) : undefined,
  });
  server = fake;
  const run = new ClaudeSdkRuntime({
    endpoints: [fake.url],
    models: [MODEL],
  }).start(
    {
      claudeConfigDir: home,
      correlationId: "model-stays",
      cwd: workspace,
      home,
      maxTurns: 4,
      mode: "new",
      model: MODEL,
      profile: {
        kind: "anthropic",
        endpoint: fake.url,
        auth: { kind: "api_key", value: "placeholder-local" },
        principal: { ownerScope: "owner-a" },
      },
      providerMaxRetries: 1,
      settingSources: ["project"],
      tools: [],
    },
    { onPermission: async () => ({ behavior: "deny", message: "no" }) },
  );
  let result: Record<string, unknown> | undefined;
  const signals: unknown[] = [];
  run.send({ message: "hello", uuid: crypto.randomUUID() });
  try {
    for await (const frame of run) {
      const native = frame.envelope.message as Record<string, unknown>;
      if (native.type === "system") signals.push(native.subtype);
      if (native.type !== "result") continue;
      result = native;
      run.finishInput();
    }
  } catch (error) {
    // The engine exits 1 once the input closes after a failed turn.
    if (result === undefined) throw error;
  }
  return {
    models: [...new Set(fake.requests.map(({ body }) => body.model))],
    result,
    signals,
  };
}

const error = (status: number, type: string) => () =>
  Response.json(
    { type: "error", error: { type, message: `model: ${MODEL}` } },
    { status },
  );

describe("a turn stays on the model it was given", () => {
  test.each(["cyber", "bio", "cryptanalysis", "frontier_llm"])(
    "a request flagged as %s ends the turn, told as refused",
    async (category) => {
      const { models, result, signals } = await oneTurn(() =>
        flagged(category),
      );
      expect(models).toEqual([MODEL]);
      expect(signals).not.toContain("model_refusal_fallback");
      expect(signals).toContain("model_refusal_no_fallback");
      expect(result?.result).not.toBe("answered");
    },
    60_000,
  );

  test.each([
    ["the account cannot use it", error(404, "not_found_error")],
    ["the gateway refuses it", error(403, "permission_error")],
    [
      "the provider is overloaded",
      () =>
        Response.json(
          { type: "error", error: { type: "overloaded_error", message: "" } },
          { status: overloadedError().status },
        ),
    ],
  ])(
    "%s: the turn fails, whatever the repository's settings name",
    async (_what, refuse) => {
      const { models, result } = await oneTurn(refuse);
      expect(models).toEqual([MODEL]);
      expect(result?.is_error).toBe(true);
    },
    60_000,
  );
});
