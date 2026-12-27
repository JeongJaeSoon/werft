import { afterEach, expect, test } from "bun:test";
import {
  type FakeAnthropicServer,
  startFakeAnthropicServer,
  textReply,
  toolReply,
} from "@werft-ai/testkit/fake-anthropic";
import {
  createIsolatedWorkspace,
  type IsolatedWorkspace,
} from "@werft-ai/testkit/workspace";
import { ClaudeSdkRuntime } from "./runtime.ts";

const MODEL = "claude-sonnet-4-5";

let isolated: IsolatedWorkspace | undefined;
let model: FakeAnthropicServer | undefined;
let relay: ReturnType<typeof Bun.serve> | undefined;

afterEach(async () => {
  model?.stop();
  void relay?.stop(true);
  await isolated?.dispose();
  isolated = undefined;
  model = undefined;
  relay = undefined;
});

// The worker's relay stands between: gone itself, or answering for an ingest
// listener that is gone or never answers.
test.each([
  ["the relay is gone", null],
  ["the ingest listener is gone", () => new Response(null, { status: 503 })],
  ["nothing answers", () => new Promise<Response>(() => {})],
])(
  "a turn runs to its end while %s",
  async (_, answer) => {
    isolated = await createIsolatedWorkspace({ prefix: "telemetry-gone-" });
    const { home, workspace } = isolated;
    let asked = 0;
    relay = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      idleTimeout: 0,
      fetch: () => {
        asked += 1;
        return answer?.() ?? new Response();
      },
    });
    const endpoint = `${relay.url.origin}/key`;
    if (answer === null) await relay.stop(true);
    model = startFakeAnthropicServer((_request, index) =>
      index === 0
        ? // Longer than the engine waits between two sendings.
          toolReply("Bash", { command: "sleep 7" }, "toolu_wait")
        : textReply("done"),
    );
    const run = new ClaudeSdkRuntime({
      endpoints: [model.url],
      models: [MODEL],
    }).start(
      {
        claudeConfigDir: home,
        correlationId: "telemetry",
        cwd: workspace,
        home,
        maxTurns: 3,
        mode: "new",
        model: MODEL,
        profile: {
          kind: "anthropic",
          endpoint: model.url,
          auth: { kind: "api_key", value: "placeholder-local" },
          principal: { ownerScope: "owner-a" },
        },
        telemetry: {
          endpoint,
          signals: ["logs", "metrics", "traces"],
          includeContent: true,
          metrics: "delta",
        },
        tools: ["Bash"],
      },
      { onPermission: async () => ({ behavior: "allow" }) },
    );
    const ends: unknown[] = [];
    const consume = (async () => {
      for await (const { envelope } of run) {
        if (envelope.message.type !== "result") continue;
        ends.push(envelope.message);
        run.finishInput();
      }
    })();
    run.send({ message: "wait", uuid: crypto.randomUUID() });
    await consume;
    expect(ends).toMatchObject([
      { subtype: "success", is_error: false, result: "done" },
    ]);
    if (answer !== null) expect(asked).toBeGreaterThan(0);
  },
  60_000,
);
