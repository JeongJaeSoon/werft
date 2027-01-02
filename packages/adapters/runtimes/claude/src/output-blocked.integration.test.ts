import { afterEach, expect, test } from "bun:test";
import {
  createIsolatedWorkspace,
  type IsolatedWorkspace,
} from "@werft-ai/testkit/workspace";
import { ClaudeSdkRuntime } from "./runtime.ts";
import { TurnAccounting } from "./turn-accounting.ts";
import { turnEndedOf } from "./turn-ended.ts";

let isolated: IsolatedWorkspace | undefined;
let server: ReturnType<typeof Bun.serve> | undefined;

afterEach(async () => {
  await server?.stop(true);
  await isolated?.dispose();
  isolated = undefined;
  server = undefined;
});

type Native = Record<string, unknown> & { type: string };

/** An answer the provider begins and then ends with `error`. */
function cutAnswer(error: { type: string; message: string }): Response {
  const events: [string, object][] = [
    [
      "message_start",
      {
        message: {
          id: "msg_cut",
          type: "message",
          role: "assistant",
          model: "claude-sonnet-4-5",
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 5, output_tokens: 1 },
        },
      },
    ],
    [
      "content_block_start",
      { index: 0, content_block: { type: "text", text: "" } },
    ],
    [
      "content_block_delta",
      { index: 0, delta: { type: "text_delta", text: "Here is" } },
    ],
    ["error", { error }],
  ];
  return new Response(
    events
      .map(
        ([type, data]) =>
          `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`,
      )
      .join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

async function resultOf(error: { type: string; message: string }) {
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: () => cutAnswer(error),
  });
  const endpoint = `http://127.0.0.1:${server.port}`;
  isolated = await createIsolatedWorkspace({ prefix: "output-blocked-" });
  const { home, workspace } = isolated;
  const run = new ClaudeSdkRuntime({
    endpoints: [endpoint],
    models: ["claude-sonnet-4-5"],
  }).start(
    {
      claudeConfigDir: home,
      correlationId: "output-blocked",
      mode: "new",
      cwd: workspace,
      home,
      maxTurns: 4,
      model: "claude-sonnet-4-5",
      profile: {
        kind: "anthropic",
        endpoint,
        auth: { kind: "api_key", value: "placeholder-local" },
        principal: { ownerScope: "owner-a" },
      },
      providerMaxRetries: 0,
      settingSources: ["project"],
      tools: [],
    },
    { onPermission: async () => ({ behavior: "deny", message: "no" }) },
  );
  run.send({ message: "hello", uuid: crypto.randomUUID() });
  let result: Native | undefined;
  try {
    for await (const frame of run) {
      const native = frame.envelope.message as Native;
      if (native.type !== "result") continue;
      result = native;
      run.finishInput();
    }
  } catch (thrown) {
    // A session whose last turn failed exits 1 once its input closes.
    if (result === undefined) throw thrown;
  }
  if (result === undefined) throw new Error("the engine reported no result");
  return result;
}

const failureOf = (result: Native) =>
  turnEndedOf(result as never, new TurnAccounting(), undefined).failure;

test("an answer the provider's content filter stops is told apart from one another provider error cut", async () => {
  expect(
    failureOf(
      await resultOf({
        type: "invalid_request_error",
        message: "Output blocked by content filtering policy",
      }),
    ),
  ).toEqual({ reason: "api_error", outputBlocked: true });
}, 60_000);

test("an answer another provider error cuts is no blocked one", async () => {
  expect(
    failureOf(
      await resultOf({ type: "api_error", message: "Internal server error" }),
    ),
  ).toEqual({ reason: "api_error" });
}, 60_000);
