import { describe, expect, test } from "bun:test";
import {
  type AuthorizationSubject,
  SLACK_CHANNEL_THREAD_TS,
} from "@werft-ai/contracts";
import { SessionServiceError } from "../access-control/index.ts";
import { createConnectionWaitPass } from "./connection-wait-work.ts";
import type {
  ConnectionWaitDue,
  ConnectionWaitStore,
} from "./ports/connection-wait-store.ts";

const USER = crypto.randomUUID();
const WORKSPACE = crypto.randomUUID();

const subjectOf = (id: string) =>
  ({
    principal: { kind: "user", id },
    actor_user_id: id,
    workspace_id: WORKSPACE,
    role: "member",
    surface: { kind: "slack", slack_user_kind: "member" },
  }) as unknown as AuthorizationSubject;

const wait = (over: Partial<ConnectionWaitDue> = {}): ConnectionWaitDue => ({
  id: crypto.randomUUID(),
  workspaceId: WORKSPACE,
  agentId: crypto.randomUUID(),
  serverName: "Linear",
  requesterUserId: USER,
  requesterSlackUserId: "U0ASKED",
  slackAppId: crypto.randomUUID(),
  installationId: crypto.randomUUID(),
  teamId: "T0TEAM",
  channelId: "D0ASKED",
  threadTs: "1700000000.000100",
  appId: "A0APP",
  releaseId: "rel-1",
  sessionId: crypto.randomUUID(),
  linkId: crypto.randomUUID(),
  message: {
    team_id: "T0TEAM",
    channel_id: "D0ASKED",
    ts: "1700000000.000200",
  } as ConnectionWaitDue["message"],
  locale: "ko",
  again: true,
  ...over,
});

/** A pass over `waits`, run again as often as asked. */
function going(
  waits: ConnectionWaitDue[],
  given: {
    judged?: "refused" | "dropped";
    as?: string;
    fails?: (call: number) => unknown;
    /** Whether everyone in the work's code channel may read it. */
    insiders?: "yes" | "no" | "unknown";
    /** How many times the person cannot be judged yet. */
    unjudged?: number;
  } = {},
) {
  const left = new Map(waits.map((one) => [one.id, one]));
  const sent: { sessionId: string; key: string; message: string }[] = [];
  const ends: string[] = [];
  let calls = 0;
  let judgements = 0;
  const store: ConnectionWaitStore = {
    due: async () => [...left.keys()],
    takeUp: async (id) => left.get(id) ?? null,
    end: async (id, as) => {
      left.delete(id);
      ends.push(as);
    },
  };
  const pass = createConnectionWaitPass({
    store,
    judge: async () => {
      if (judgements++ < (given.unjudged ?? 0)) throw new Error("not told");
      return given.judged === undefined
        ? { status: "allowed", subject: subjectOf(given.as ?? USER) }
        : { status: given.judged };
    },
    codeChannels: { ofLink: async () => given.insiders ?? "no" },
    sessions: {
      appendMessage: async (_caller, sessionId, input) => {
        const fails = given.fails?.(calls++);
        if (fails !== undefined) throw fails;
        sent.push({
          sessionId,
          key: input.idempotencyKey,
          message: input.body.message,
        });
        return {} as never;
      },
    },
    logger: { warn() {} },
  });
  return {
    sent,
    left,
    ends,
    pass: () => pass({ limit: 10, deadline: Date.now() + 60_000 }),
  };
}

describe("going on with work whose account is there", () => {
  test("queues one message in the same session, keyed by the wait", async () => {
    const one = wait();
    const { sent, left, ends, pass } = going([one]);
    expect(await pass()).toEqual({ wentOn: 1 });
    expect(ends).toEqual(["went_on"]);
    expect(await pass()).toEqual({ wentOn: 0 });
    expect(sent).toEqual([
      {
        sessionId: one.sessionId,
        key: `mcp_connected:${one.id}`,
        message:
          "Linear에 다시 연결됐습니다. 연결이 필요해서 멈춘 앞의 일을 이어서 해 주세요.",
      },
    ]);
    expect(left.size).toBe(0);
  });

  test.each([
    ["may not ask the agent any more", { judged: "refused" }],
    ["is not known in Slack any more", { judged: "dropped" }],
    ["is now somebody else's Slack account", { as: crypto.randomUUID() }],
  ] as const)("nothing goes on for a person who %s", async (_name, given) => {
    const { sent, left, ends, pass } = going([wait()], given);
    await pass();
    expect(sent).toEqual([]);
    expect(ends).toEqual(["ended"]);
    expect(left.size).toBe(0);
  });

  test.each([
    ["everyone there may read it", "C0ROOM", "yes", 1],
    ["not everyone there may", "C0ROOM", "no", 0],
    ["who is there is not known", "C0ROOM", "unknown", 0],
    ["it was asked for there", "C0CODE", "no", 1],
  ] as const)(
    "work moved to a code channel goes on there where %s",
    async (_name, askedIn, insiders, times) => {
      const { sent, pass } = going(
        [
          wait({
            channelId: "C0CODE",
            threadTs: SLACK_CHANNEL_THREAD_TS,
            message: {
              team_id: "T0TEAM",
              channel_id: askedIn,
              ts: "1700000000.000200",
            } as ConnectionWaitDue["message"],
          }),
        ],
        { insiders },
      );
      await pass();
      expect(sent).toHaveLength(times);
    },
  );

  test("a session that takes no message, for its budget or its end, is not tried again", async () => {
    const refused = new SessionServiceError(
      "BUDGET_EXCEEDED",
      "no budget is left",
    );
    const { sent, left, ends, pass } = going([wait()], {
      fails: () => refused,
    });
    await pass();
    expect(sent).toEqual([]);
    expect(ends).toEqual(["ended"]);
    expect(left.size).toBe(0);
  });

  test("one whose person cannot be judged now is left for the next pass", async () => {
    const one = wait();
    const { sent, left, ends, pass } = going([one], { unjudged: 1 });
    expect(await pass()).toEqual({ wentOn: 0 });
    expect(sent).toEqual([]);
    expect(ends).toEqual([]);
    expect(left.size).toBe(1);
    expect(await pass()).toEqual({ wentOn: 1 });
    expect(sent).toHaveLength(1);
  });

  test("one that could not be queued now is tried again with the same key, and the rest go on", async () => {
    const [one, other] = [wait(), wait()];
    const { sent, pass } = going([one, other], {
      fails: (call) => (call === 0 ? new Error("no connection") : undefined),
    });
    expect(await pass()).toEqual({ wentOn: 1 });
    expect(await pass()).toEqual({ wentOn: 1 });
    expect(sent.map(({ key }) => key)).toEqual([
      `mcp_connected:${other.id}`,
      `mcp_connected:${one.id}`,
    ]);
  });
});
