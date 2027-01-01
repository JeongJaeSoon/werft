import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { AttemptRequesters } from "../attempt-requesters.ts";
import type { SessionTools } from "../session-tools.ts";
import { createApiConnections } from "./api-connection.ts";

// What is asked of a request that may carry a key, each as it stands when the
// key is about to be opened, and not when the request came.

type Caller = {
  workspaceId: string;
  agentId: string;
  sessionId: string;
  requesterSlackKind: "guest" | "external" | "unknown" | "member" | null;
  attemptRequesters: AttemptRequesters;
  readOnly: boolean;
};

const AT = { host: "api.github.com", port: 443 };

function door({
  tools = { refused: null, shared: false } as SessionTools,
  /** What is so once Slack was asked. */
  then = {} as Partial<Caller> | null,
  lenderSays = null as "access_lost" | "budget_spent" | null,
} = {}) {
  const caller: Caller = {
    workspaceId: randomUUID(),
    agentId: randomUUID(),
    sessionId: randomUUID(),
    requesterSlackKind: null,
    attemptRequesters: "inside",
    readOnly: false,
  };
  const opened: string[] = [];
  const connections = createApiConnections<Caller>({
    tools: async () => tools,
    caller: async () => (then === null ? null : { ...caller, ...then }),
    keyFor: async ({ level }) => {
      opened.push(level);
      return { version: 1, values: new Map() };
    },
  });
  const hash = new Uint8Array(32);
  const ask = async (
    level: "agent" | "workspace" | "github",
    over: Partial<Caller> = {},
  ) => {
    const now = { ...caller, ...over };
    const use =
      level === "github"
        ? await connections.github(hash, now, {
            refusal: async () => lenderSays,
            readToken: async () => {
              opened.push("github");
              return null;
            },
          })
        : await connections.key(hash, now, {
            connectionId: randomUUID(),
            level,
          });
    if (use.outcome === "refused") return use.why;
    expect(opened).toEqual([]);
    await ("github" === level
      ? (use.open as (of: null, at: typeof AT) => Promise<unknown>)(null, AT)
      : (use.open as () => Promise<unknown>)());
    return opened;
  };
  return ask;
}

describe("[보안] a key goes with a request", () => {
  test.each(["agent", "workspace", "github"] as const)(
    "of a member's turn, and is opened only then: %s",
    async (level) => {
      expect(await door()(level)).toEqual([level]);
    },
  );

  test.each<[string, Partial<Caller> | null]>([
    ["a guest asked for the turn", { requesterSlackKind: "guest" }],
    ["one of another organization did", { requesterSlackKind: "external" }],
    ["nobody knows who did", { requesterSlackKind: "unknown" }],
    ["a guest asked for an earlier one", { attemptRequesters: "outside" }],
    ["the turn is over", { attemptRequesters: "none" }],
    ["the attempt lost its session", null],
  ])("but not once %s since it came", async (_, then) => {
    for (const level of ["agent", "workspace", "github"] as const) {
      expect(await door({ then })(level)).toBe("place");
    }
  });

  test("nor where the session's channel keeps it from connected tools, and in a shared one the workspace's alone", async () => {
    const off = door({ tools: { refused: "shared_tools_channel_off" } });
    const shared = () => door({ tools: { refused: null, shared: true } });
    for (const level of ["agent", "workspace", "github"] as const) {
      expect(await off(level)).toBe("place");
    }
    expect(await shared()("agent")).toBe("place");
    expect(await shared()("workspace")).toEqual(["workspace"]);
    expect(await shared()("github")).toEqual(["github"]);
  });

  test("nor in a look-around run, nor what the App's lender refuses", async () => {
    expect(await door()("agent", { readOnly: true })).toBe("look_around");
    expect(await door()("workspace", { readOnly: true })).toBe("look_around");
    expect(await door({ lenderSays: "access_lost" })("github")).toBe(
      "access_lost",
    );
  });
});
