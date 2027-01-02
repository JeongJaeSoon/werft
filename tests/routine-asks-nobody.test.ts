import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { ClaudeSdkRuntime } from "@werft-ai/runtime-claude";
import {
  type FakeAnthropicServer,
  startFakeAnthropicServer,
  textReply,
  toolReply,
} from "@werft-ai/testkit/fake-anthropic";
import { type FakeMcp, startFakeMcp } from "@werft-ai/testkit/fake-mcp";
import {
  createIsolatedWorkspace,
  type IsolatedWorkspace,
} from "@werft-ai/testkit/workspace";
import { remoteMcpRelay } from "../packages/adapters/runtimes/claude/src/remote-mcp.ts";
import { workLeftUndone } from "../packages/platform/src/routines/routine-digest.ts";
import {
  NOT_DONE_LINE_STARTS,
  UNATTENDED_REFUSAL,
} from "../packages/platform/src/sessions/unattended.ts";

/**
 * A routine's turn on the pinned engine, from a call someone would have to
 * allow to the line of work left undone that its digest shows.
 */

const TOOL = "mcp__docs__whoami";
const MODELS = { auto: "claude-sonnet-5", default: "claude-sonnet-4-5" };

let isolated: IsolatedWorkspace | undefined;
let model: FakeAnthropicServer | undefined;
let docs: FakeMcp | undefined;

afterEach(async () => {
  model?.stop();
  await docs?.stop();
  await isolated?.dispose();
  isolated = undefined;
  model = undefined;
  docs = undefined;
});

async function routineTurn(
  mode: keyof typeof MODELS,
  call: (workspace: string) => { tool: string; input: Record<string, unknown> },
  builtinTools?: { ask: string[]; block: string[] },
) {
  isolated = await createIsolatedWorkspace({ prefix: "routine-asks-" });
  const { home, workspace } = isolated;
  const bearer = crypto.randomUUID();
  docs = await startFakeMcp({ bearer, marker: "m1" });
  const { tool, input } = call(workspace);
  model = startFakeAnthropicServer((request) => {
    const messages = JSON.stringify(request.body.messages ?? []);
    if (!messages.includes("ROUTINE_PROBE")) return textReply("auxiliary");
    if (!messages.includes('"tool_result"')) return toolReply(tool, input);
    // Says what the refusal told it to say, and only when told.
    return textReply(
      messages.includes(NOT_DONE_LINE_STARTS.ko)
        ? `됐습니다.\n${NOT_DONE_LINE_STARTS.ko} 문서 찾기`
        : "됐습니다.",
    );
  });
  const asked: string[] = [];
  const run = new ClaudeSdkRuntime({
    endpoints: [model.url],
    models: [MODELS[mode]],
  }).start(
    {
      claudeConfigDir: home,
      correlationId: "routine-asks",
      mode: "new",
      cwd: workspace,
      home,
      maxTurns: 4,
      model: MODELS[mode],
      permissionMode: mode,
      profile: {
        kind: "anthropic",
        endpoint: model.url,
        auth: { kind: "api_key", value: "placeholder-local" },
        principal: { ownerScope: "owner-a" },
      },
      settingSources: [],
      tools: ["Bash", TOOL],
      ...(builtinTools === undefined ? {} : { builtinTools }),
      identities: { mcpServers: { docs: "binding-1" } },
      mcpServers: {
        docs: remoteMcpRelay({
          name: "docs",
          url: `http://127.0.0.1:${docs.port}/mcp`,
          token: bearer,
          tools: [TOOL],
        }),
      },
    },
    {
      onPermission: async (request) => {
        asked.push(request.tool);
        return { behavior: "deny", message: UNATTENDED_REFUSAL };
      },
    },
  );
  let answer = "";
  run.send({ message: "ROUTINE_PROBE", uuid: crypto.randomUUID() });
  run.finishInput();
  await Promise.race([
    (async () => {
      for await (const frame of run) {
        const said = JSON.stringify(frame);
        if (said.includes("됐습니다.")) answer = said;
      }
    })(),
    Bun.sleep(60_000).then(() => {
      throw new Error("The turn did not finish");
    }),
  ]);
  const last = /됐습니다\.(?:\\n[^"\\]*)?/.exec(answer)?.[0] ?? "";
  return {
    asked,
    ran: docs.calls().calls,
    undone: workLeftUndone({
      answer: last.replaceAll("\\n", "\n"),
      refused: asked.length > 0,
    }),
    made: await Bun.file(join(workspace, "made")).exists(),
  };
}

test("on a model no classifier judges for, an allowed MCP tool is refused and written down as not done", async () => {
  expect(
    await routineTurn("default", () => ({ tool: TOOL, input: {} })),
  ).toEqual({ asked: [TOOL], ran: 0, undone: "문서 찾기", made: false });
}, 90_000);

test.each(["auto", "default"] as const)(
  "%s: so is a built-in tool that is always asked about",
  async (mode) => {
    expect(
      await routineTurn(
        mode,
        (workspace) => ({
          tool: "Bash",
          input: {
            command: `touch ${join(workspace, "made")}`,
            description: "make a file",
          },
        }),
        { ask: ["Bash"], block: [] },
      ),
    ).toEqual({ asked: ["Bash"], ran: 0, undone: "문서 찾기", made: false });
  },
  90_000,
);

test("on a Claude model an allowed MCP tool runs with nobody asked", async () => {
  expect(await routineTurn("auto", () => ({ tool: TOOL, input: {} }))).toEqual({
    asked: [],
    ran: 1,
    undone: null,
    made: false,
  });
}, 90_000);
