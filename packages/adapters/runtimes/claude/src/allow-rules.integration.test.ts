import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type FakeAnthropicServer,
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
import type { PermissionMode } from "./config.ts";
import { remoteMcpRelay } from "./remote-mcp.ts";
import { ClaudeSdkRuntime } from "./runtime.ts";

const BEARER = "allow-rules-bearer";
const TOOL = "mcp__werft__probe";
// The default engine model of these tests asks in auto as in default; this
// one runs the auto classifier path.
const AUTO_MODEL = "claude-sonnet-5";
const MODEL = "claude-sonnet-4-5";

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

/**
 * One turn of the pinned engine in which the model calls a platform tool.
 * `allowed` gives it to the run as a served tool, so the adapter hands the
 * engine its exact allow rule; without it the tool is only in the allowlist.
 * `rules` is a same-name rule from the workspace's settings: the engine
 * judges deny, then ask, then allow, whichever settings each comes from.
 * `judged` is the claim of a tool that writes (the werft server's post
 * tool): the classifier's verdict on the call, the run sending a call it
 * blocked to a person, and what that person answers. Told of an allow, the
 * model makes the call once more.
 */
async function turn(options: {
  permissionMode: PermissionMode;
  allowed?: boolean;
  rules?: { ask?: string[]; deny?: string[] };
  judged?: { flagged: boolean; answer?: "allow" };
  /** Another engine model than the mode's own. */
  model?: string;
}) {
  isolated = await createIsolatedWorkspace({ prefix: "allow-rules-" });
  const { home, workspace } = isolated;
  if (options.rules !== undefined) {
    mkdirSync(join(workspace, ".claude"), { recursive: true });
    writeFileSync(
      join(workspace, ".claude", "settings.json"),
      JSON.stringify({ permissions: options.rules }),
    );
  }
  platform = startFakePlatformMcp({ bearer: BEARER });
  // In auto the fake's classifier blocks the call: only a rule lets it run.
  const { judged } = options;
  const flagged = judged?.flagged ?? options.permissionMode === "auto";
  const calls = judged?.answer === "allow" ? 2 : 1;
  // By the calls the conversation holds, not by the request's number: the
  // engine also asks the model things that are no step of the turn.
  model = startFakeAnthropicServer((request) => {
    const made = ((request.body.messages ?? []) as { content?: unknown }[])
      .flatMap((message) =>
        Array.isArray(message.content) ? message.content : [],
      )
      .filter((block) => (block as { type?: string }).type === "tool_use");
    return made.length < calls
      ? { ...toolReply(TOOL, {}), flagged }
      : textReply("done");
  });
  const name =
    options.model ?? (options.permissionMode === "auto" ? AUTO_MODEL : MODEL);
  const runtime = new ClaudeSdkRuntime({
    endpoints: [model.url],
    models: [name],
  });
  const allowed = options.allowed !== false;
  const asked: string[] = [];
  const run = runtime.start(
    {
      claudeConfigDir: home,
      correlationId: "allow-rules",
      mode: "new" as const,
      cwd: workspace,
      home,
      maxTurns: 4,
      model: name,
      permissionMode: options.permissionMode,
      profile: {
        kind: "anthropic" as const,
        endpoint: model.url,
        auth: { kind: "api_key" as const, value: "placeholder-local" },
        principal: { ownerScope: "owner-a" },
      },
      settingSources: options.rules === undefined ? [] : ["project"],
      tools: allowed ? [] : [TOOL],
      ...(allowed ? { servedTools: [TOOL] } : {}),
      ...(judged === undefined ? {} : { classifierApproval: true as const }),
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
    },
    {
      onPermission: async ({ tool }) => {
        asked.push(tool);
        return judged?.answer === "allow"
          ? {
              behavior: "allow",
              // An allow of a refused call is good only with its approval.
              approval: { localId: "local-1", inputHash: "a".repeat(64) },
            }
          : { behavior: "deny", message: "Nobody allows it here" };
      },
    },
  );
  const consume = (async () => {
    for await (const _frame of run) {
      // Drained so the run can end.
    }
  })();
  run.send({ message: "check", uuid: crypto.randomUUID() });
  run.finishInput();
  await Promise.race([
    consume,
    Bun.sleep(60_000).then(() => {
      throw new Error("The turn did not finish");
    }),
  ]);
  return { asked, ran: platform.calls() };
}

// [Security] The werft server's post tool is claimed in the allowlist and
// trusted by no one, so it gets no allow rule: auto mode's classifier judges
// every call, and a call it blocks runs only after a person allows it.
describe("a platform tool in the allowlist alone, as a judged tool is claimed, against the actual SDK", () => {
  const claimed = { permissionMode: "auto", allowed: false } as const;

  test("auto: a call the classifier blocks goes to a person and does not run on their refusal", async () => {
    expect(await turn({ ...claimed, judged: { flagged: true } })).toEqual({
      asked: [TOOL],
      ran: 0,
    });
  }, 90_000);

  test("auto: their allow lets that call run, once, with no second question", async () => {
    expect(
      await turn({ ...claimed, judged: { flagged: true, answer: "allow" } }),
    ).toEqual({ asked: [TOOL], ran: 1 });
  }, 90_000);

  test("auto: a call the classifier passes runs with no one asked", async () => {
    expect(await turn({ ...claimed, judged: { flagged: false } })).toEqual({
      asked: [],
      ran: 1,
    });
  }, 90_000);

  test("auto on a model with no classifier: every call goes to a person", async () => {
    expect(
      await turn({ ...claimed, judged: { flagged: false }, model: MODEL }),
    ).toEqual({ asked: [TOOL], ran: 0 });
  }, 90_000);
});

describe("the platform's tools as exact allow rules, against the actual SDK", () => {
  for (const permissionMode of ["default", "auto", "dontAsk"] as const) {
    test(`${permissionMode}: an allowed tool runs with no one asked`, async () => {
      expect(await turn({ permissionMode })).toEqual({ asked: [], ran: 1 });
    }, 90_000);
  }

  test("auto: without the rule the classifier judges the same tool and blocks it", async () => {
    expect(await turn({ permissionMode: "auto", allowed: false })).toEqual({
      asked: [],
      ran: 0,
    });
  }, 90_000);

  test("default: without the rule the same tool goes to a person", async () => {
    expect(await turn({ permissionMode: "default", allowed: false })).toEqual({
      asked: [TOOL],
      ran: 0,
    });
  }, 90_000);

  test("dontAsk: without the rule the same tool is refused", async () => {
    expect(await turn({ permissionMode: "dontAsk", allowed: false })).toEqual({
      asked: [],
      ran: 0,
    });
  }, 90_000);

  test("plan: the tool gets no rule and does not run", async () => {
    const { ran } = await turn({ permissionMode: "plan" });
    expect(ran).toBe(0);
  }, 90_000);

  for (const permissionMode of ["default", "auto"] as const) {
    test(`${permissionMode}: a same-name ask rule sends the allowed tool to a person`, async () => {
      expect(await turn({ permissionMode, rules: { ask: [TOOL] } })).toEqual({
        asked: [TOOL],
        ran: 0,
      });
    }, 90_000);

    test(`${permissionMode}: a same-name deny rule refuses the allowed tool`, async () => {
      expect(await turn({ permissionMode, rules: { deny: [TOOL] } })).toEqual({
        asked: [],
        ran: 0,
      });
    }, 90_000);
  }
});
