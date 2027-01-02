import { afterEach, describe, expect, test } from "bun:test";
import {
  type FakeAnthropicServer,
  type FakeReply,
  startFakeAnthropicServer,
  textReply,
  toolReply,
} from "@werft-ai/testkit/fake-anthropic";
import {
  type FakePlatformMcp,
  startFakePlatformMcp,
} from "@werft-ai/testkit/fake-platform-mcp";
import {
  createIsolatedWorkspace,
  type IsolatedWorkspace,
} from "@werft-ai/testkit/workspace";
import type { ClaudeRuntimeConfig, PermissionMode } from "./config.ts";
import { remoteMcpRelay } from "./remote-mcp.ts";
import { ClaudeSdkRuntime } from "./runtime.ts";

/**
 * What the pinned engine does with an MCP server's
 * `_meta["anthropic/requiresUserInteraction"]` on a relayed tool's
 * `tools/list` entry, and when it reads that entry again. A server that
 * decides per session which of its tools a person must approve depends on
 * both.
 */

const BEARER = crypto.randomUUID();
const TOOL = "mcp__werft__probe";
// auto runs the classifier on this model; the fake's classifier passes every
// call unless a test says it flags it.
const AUTO_MODEL = "claude-sonnet-5";
const MODEL = "claude-sonnet-4-5";
const MARK = { "anthropic/requiresUserInteraction": true };

let isolated: IsolatedWorkspace | undefined;
let model: FakeAnthropicServer | undefined;
let platform: FakePlatformMcp | undefined;

afterEach(async () => {
  model?.stop();
  await platform?.stop();
  await isolated?.dispose();
  isolated = undefined;
  model = undefined;
  platform = undefined;
});

type Asked = { tool: string; held: boolean };

/** Each new turn calls the tool once, then ends on its result. */
function callOncePerTurn(flagged: boolean) {
  return (request: { body: { messages?: unknown[] } }): FakeReply => {
    // The engine puts its own reminders after a tool result.
    const last = (
      (request.body.messages ?? []) as { content?: unknown; role?: string }[]
    )
      .filter((message) => message.role !== "system")
      .at(-1);
    const answered =
      Array.isArray(last?.content) &&
      last.content.some(
        (block) => (block as { type?: string }).type === "tool_result",
      );
    return answered ? textReply("done") : { ...toolReply(TOOL, {}), flagged };
  };
}

function setUp(options: {
  permissionMode: PermissionMode;
  served: boolean;
  flagged?: boolean;
  marked: () => boolean;
}) {
  platform = startFakePlatformMcp({
    bearer: BEARER,
    probeMeta: () => (options.marked() ? MARK : undefined),
  });
  model = startFakeAnthropicServer(callOncePerTurn(options.flagged === true));
  const name = options.permissionMode === "auto" ? AUTO_MODEL : MODEL;
  const runtime = new ClaudeSdkRuntime({
    endpoints: [model.url],
    models: [name],
  });
  const { home, workspace } = isolated as IsolatedWorkspace;
  const config: ClaudeRuntimeConfig = {
    claudeConfigDir: home,
    correlationId: "user-interaction-mark",
    mode: "new",
    cwd: workspace,
    home,
    maxTurns: 4,
    model: name,
    permissionMode: options.permissionMode,
    profile: {
      kind: "anthropic",
      endpoint: model.url,
      auth: { kind: "api_key", value: "placeholder-local" },
      principal: { ownerScope: "owner-a" },
    },
    settingSources: [],
    // Served, the tool gets the adapter's exact allow rule; otherwise it is
    // only in the allowlist and auto's classifier judges it.
    tools: options.served ? [] : [TOOL],
    ...(options.served ? { servedTools: [TOOL] } : {}),
    identities: { mcpServers: { werft: "binding-1" } },
    mcpServers: {
      werft: remoteMcpRelay({
        name: "werft",
        url: platform.url,
        token: BEARER,
        tools: [TOOL],
        platform: true,
      }),
    },
  };
  return { runtime, config };
}

async function drain(run: AsyncIterable<unknown>, label: string) {
  await Promise.race([
    (async () => {
      for await (const _frame of run) {
        // Drained so the run can end.
      }
    })(),
    Bun.sleep(60_000).then(() => {
      throw new Error(`${label} did not finish`);
    }),
  ]);
}

/** One turn in which the model calls the tool once and a person answers. */
async function turn(options: {
  permissionMode: PermissionMode;
  served: boolean;
  marked: boolean;
  flagged?: boolean;
  answer?: "allow" | "deny";
}) {
  isolated = await createIsolatedWorkspace({ prefix: "user-interaction-" });
  const { runtime, config } = setUp({
    ...options,
    marked: () => options.marked,
  });
  const asked: Asked[] = [];
  const run = runtime.start(config, {
    onPermission: async ({ tool, held }) => {
      asked.push({ tool, held: held === true });
      return options.answer === "allow"
        ? { behavior: "allow" }
        : { behavior: "deny", message: "Nobody allows it here" };
    },
  });
  run.send({ message: "check", uuid: crypto.randomUUID() });
  run.finishInput();
  await drain(run, "The turn");
  return { asked, ran: platform?.calls() };
}

describe("a relayed tool marked requiresUserInteraction, against the actual SDK", () => {
  test("auto: unmarked, the classifier passes the call and no one is asked", async () => {
    expect(
      await turn({ permissionMode: "auto", served: false, marked: false }),
    ).toEqual({ asked: [], ran: 1 });
  }, 90_000);

  test("default: unmarked, a tool that no rule allows goes to a person", async () => {
    expect(
      await turn({ permissionMode: "default", served: false, marked: false }),
    ).toEqual({ asked: [{ tool: TOOL, held: false }], ran: 0 });
  }, 90_000);

  test("default: unmarked, an exact allow rule lets the call run unasked", async () => {
    expect(
      await turn({ permissionMode: "default", served: true, marked: false }),
    ).toEqual({ asked: [], ran: 1 });
  }, 90_000);

  test("auto: marked, the same call goes to a person, held for their own answer, and does not run when refused", async () => {
    expect(
      await turn({ permissionMode: "auto", served: false, marked: true }),
    ).toEqual({ asked: [{ tool: TOOL, held: true }], ran: 0 });
  }, 90_000);

  test("auto: marked, the call runs once the person allows it", async () => {
    expect(
      await turn({
        permissionMode: "auto",
        served: false,
        marked: true,
        answer: "allow",
      }),
    ).toEqual({ asked: [{ tool: TOOL, held: true }], ran: 1 });
  }, 90_000);

  test("auto: marked and flagged by the classifier", async () => {
    expect(
      await turn({
        permissionMode: "auto",
        served: false,
        marked: true,
        flagged: true,
      }),
    ).toEqual({ asked: [{ tool: TOOL, held: true }], ran: 0 });
  }, 90_000);

  test("auto: marked, an exact allow rule does not skip the person", async () => {
    expect(
      await turn({ permissionMode: "auto", served: true, marked: true }),
    ).toEqual({ asked: [{ tool: TOOL, held: true }], ran: 0 });
  }, 90_000);

  test("default: marked, an exact allow rule does not skip the person", async () => {
    expect(
      await turn({ permissionMode: "default", served: true, marked: true }),
    ).toEqual({ asked: [{ tool: TOOL, held: true }], ran: 0 });
  }, 90_000);

  test("bypassPermissions: marked, the call still goes to a person", async () => {
    expect(
      await turn({
        permissionMode: "bypassPermissions",
        served: true,
        marked: true,
      }),
    ).toEqual({ asked: [{ tool: TOOL, held: true }], ran: 0 });
  }, 90_000);

  test("dontAsk: marked, the call is refused with no one asked", async () => {
    expect(
      await turn({ permissionMode: "dontAsk", served: true, marked: true }),
    ).toEqual({ asked: [], ran: 0 });
  }, 90_000);
});

describe("when the pinned engine reads tools/list again", () => {
  /**
   * Two turns that each call the served tool. The server starts marking it
   * once the first turn has ended, as a session's way of posting can turn
   * stricter between turns. The second turn is sent to the same engine, or
   * to a new one resuming the first's transcript after a restart.
   */
  async function twoTurns(second: "same engine" | "resumed") {
    isolated = await createIsolatedWorkspace({ prefix: "tools-list-" });
    let marked = false;
    const { runtime, config } = setUp({
      permissionMode: "auto",
      served: true,
      marked: () => marked,
    });
    const asked: Asked[] = [];
    const hooks = {
      onPermission: async ({ tool, held }: { tool: string; held?: true }) => {
        asked.push({ tool, held: held === true });
        return { behavior: "deny" as const, message: "Nobody allows it here" };
      },
    };
    const run = runtime.start(config, hooks);
    let firstEnded: () => void = () => {};
    const firstResult = new Promise<void>((resolve) => {
      firstEnded = resolve;
    });
    let sessionId: string | undefined;
    const consume = (async () => {
      for await (const frame of run) {
        const message = frame.envelope.message as {
          type: string;
          session_id?: string;
        };
        if (message.type === "result") {
          sessionId = message.session_id;
          firstEnded();
        }
      }
    })();
    run.send({ message: "first", uuid: crypto.randomUUID() });
    await Promise.race([
      firstResult,
      Bun.sleep(60_000).then(() => {
        throw new Error("The first turn did not finish");
      }),
    ]);
    const first = {
      asked: [...asked],
      ran: platform?.calls(),
      lists: platform?.lists(),
    };
    marked = true;
    if (second === "same engine") {
      run.send({ message: "second", uuid: crypto.randomUUID() });
      run.finishInput();
      await consume;
    } else {
      run.finishInput();
      await consume;
      const resumed = runtime.start(
        {
          ...config,
          correlationId: "user-interaction-mark-resumed",
          localTranscriptResume: true,
          mode: "resume",
          resume: sessionId as string,
        },
        hooks,
      );
      resumed.send({ message: "second", uuid: crypto.randomUUID() });
      resumed.finishInput();
      await drain(resumed, "The resumed turn");
    }
    return {
      first,
      second: {
        asked: asked.slice(first.asked.length),
        ran: (platform?.calls() ?? 0) - (first.ran ?? 0),
        lists: (platform?.lists() ?? 0) - (first.lists ?? 0),
      },
    };
  }

  test("the same engine: the next turn does not list the tools again and keeps the entry it read first", async () => {
    expect(await twoTurns("same engine")).toEqual({
      first: { asked: [], ran: 1, lists: 1 },
      second: { asked: [], ran: 1, lists: 0 },
    });
  }, 120_000);

  test("a resumed engine lists the tools again and follows the new mark", async () => {
    expect(await twoTurns("resumed")).toEqual({
      first: { asked: [], ran: 1, lists: 1 },
      second: { asked: [{ tool: TOOL, held: true }], ran: 0, lists: 1 },
    });
  }, 120_000);
});
