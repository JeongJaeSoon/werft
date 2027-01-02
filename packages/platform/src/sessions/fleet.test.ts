import { describe, expect, test } from "bun:test";
import {
  type AgentSummary,
  ANSWERABLE_PENDING_REQUESTS_MAX,
  type CountSessionsQuery,
} from "@werft-ai/contracts";
import { testCaller } from "@werft-ai/testkit/callers";
import {
  type AuthorizationPolicy,
  AuthorizationUndecidedError,
} from "../access-control/index.ts";
import { answerableOf, fleetCounts, withFleet } from "./fleet.ts";
import type {
  OpenRequestRef,
  SessionFleetReader,
} from "./ports/session-fleet.ts";
import type { SessionViewer } from "./ports/session-share-store.ts";
import { createSessionService } from "./session-service.ts";

const caller = testCaller("owner-a");
const CHANNEL = crypto.randomUUID();
const viewer: SessionViewer = {
  userId: null,
  apiKeyId: "owner-a",
  agentIds: [],
  privateChannels: [],
};

/**
 * Allows session.approve on every request but those in `refused`, and
 * session.workspace_list unless `admin` is false.
 */
function answering(refused: string[] = [], admin = true) {
  const asked: (string | undefined)[] = [];
  const policy: AuthorizationPolicy = {
    authorize: async (request) => {
      const id = request.resource.pending_request_id;
      if (request.action === "session.approve") asked.push(id);
      const allowed =
        request.action === "session.workspace_list"
          ? admin
          : id === undefined || !refused.includes(id);
      return {
        outcome: allowed ? "allow" : "deny",
        reason_code: allowed ? "ok" : "role",
        effective_scopes: [],
        policy_version: "test",
        decision_id: crypto.randomUUID(),
      };
    },
    privateChannelsOf: async () => ({
      conversationIds: [CHANNEL],
      pending: true,
    }),
  };
  return { policy, asked };
}

const NO_COUNTS = {
  queued: 0,
  running: 0,
  needs_input: 0,
  idle: 0,
  failed: 0,
  stopped: 0,
  cut_off: 0,
};

const ref = (requestId: string, agentId: string | null = null) => ({
  sessionId: crypto.randomUUID(),
  requestId,
  agentId,
});

function fakeFleet(
  refs: OpenRequestRef[],
  seen: unknown[] = [],
): SessionFleetReader {
  return {
    openRequests: async (...args) => {
      seen.push(["openRequests", ...args]);
      return refs;
    },
    openPlaces: async (...args) => {
      seen.push(["openPlaces", ...args]);
      return refs.map((one) => ({
        ...one,
        place: {
          workspaceId: "owner-a",
          agentId: one.agentId,
          place: "console",
          requesterUserId: null,
          channels: [],
        },
      }));
    },
    costOf: async (...args) => {
      seen.push(["costOf", ...args]);
      return "3.500000";
    },
    outOfViewCounts: async (...args) => {
      seen.push(["outOfViewCounts", ...args]);
      return { out_of_view: { ...NO_COUNTS, failed: 2, idle: 3 } };
    },
    agentFleet: async (_owner, agentIds) =>
      new Map(
        agentIds.map((id) => [
          id,
          id === "agent-a"
            ? {
                costUsd: "2.000000",
                currentTask: { session_id: "s-1", title: "fix" },
                sessionCount: 74,
                backgroundCount: 2,
              }
            : {
                costUsd: "0",
                currentTask: null,
                sessionCount: 0,
                backgroundCount: 0,
              },
        ]),
      ),
  };
}

// 94S-2349: "awaiting me" is the open requests the caller sees that the
// caller may answer, each judged as an answer to it would be.
describe("the fleet's awaiting-me count", () => {
  test("counts only the requests the policy lets the caller answer", async () => {
    const { policy, asked } = answering(["r2"]);
    const refs = [ref("r1"), ref("r2"), ref("r3")];
    const { answerable, more } = await answerableOf(policy, caller, refs);
    expect(answerable.map((one) => one.requestId)).toEqual(["r1", "r3"]);
    expect(more).toBe(false);
    expect(asked).toEqual(["r1", "r2", "r3"]);
  });

  test("judges the oldest ANSWERABLE_PENDING_REQUESTS_MAX and says when there were more", async () => {
    const { policy, asked } = answering();
    const refs = Array.from(
      { length: ANSWERABLE_PENDING_REQUESTS_MAX + 1 },
      (_, index) => ref(`r${index}`),
    );
    const { answerable, more } = await answerableOf(policy, caller, refs);
    expect(answerable).toHaveLength(ANSWERABLE_PENDING_REQUESTS_MAX);
    expect(asked).toHaveLength(ANSWERABLE_PENDING_REQUESTS_MAX);
    expect(asked).not.toContain(`r${ANSWERABLE_PENDING_REQUESTS_MAX}`);
    expect(more).toBe(true);
  });

  test("exactly 100 open requests are all judged and none is said to be missing", async () => {
    const { policy, asked } = answering();
    const refs = Array.from({ length: 100 }, (_, index) => ref(`r${index}`));
    const { answerable, more } = await answerableOf(policy, caller, refs);
    expect(answerable).toHaveLength(100);
    expect(asked).toHaveLength(100);
    expect(more).toBe(false);
  });

  test("a policy that cannot decide fails the read rather than counting zero", async () => {
    const policy: AuthorizationPolicy = {
      authorize: async () => {
        throw new AuthorizationUndecidedError("down");
      },
    };
    await expect(answerableOf(policy, caller, [ref("r1")])).rejects.toThrow(
      AuthorizationUndecidedError,
    );
  });

  test("fleetCounts reads with the viewer and query it is given", async () => {
    const { policy } = answering(["r2"]);
    const seen: unknown[] = [];
    const counts = await fleetCounts(
      policy,
      fakeFleet([ref("r1"), ref("r2")], seen),
      caller,
      { relation: "started" },
      viewer,
    );
    expect(counts).toEqual({
      cost_usd: "3.500000",
      awaiting_me: 1,
      awaiting_me_more: false,
    });
    expect(seen).toEqual([
      [
        "openRequests",
        "owner-a",
        { relation: "started" },
        viewer,
        ANSWERABLE_PENDING_REQUESTS_MAX + 1,
        undefined,
      ],
      ["costOf", "owner-a", { relation: "started" }, viewer],
    ]);
  });
});

/**
 * `answering`'s policy with the approver table's judgement of every open
 * request at once: the caller may answer all but those in `refused`.
 */
function answeringAmong(refused: string[] = [], surface = "web") {
  const { policy, asked } = answering(refused);
  const among: AuthorizationPolicy = {
    ...policy,
    answerableAmong: async (_subject, _owner, requests) =>
      surface === "slack"
        ? null
        : requests.map(
            ({ place }) =>
              !refused.includes((place as unknown as { id: string }).id),
          ),
  };
  return { policy: among, asked };
}

// The places a fake fleet reads carry their request id, so a fake policy can
// refuse one by it.
function placedFleet(refs: OpenRequestRef[], seen: unknown[] = []) {
  const fleet = fakeFleet(refs, seen);
  return {
    ...fleet,
    openPlaces: async (...args: Parameters<typeof fleet.openPlaces>) =>
      (await fleet.openPlaces(...args)).map((one) => ({
        ...one,
        place: { ...one.place, id: one.requestId },
      })),
  } satisfies SessionFleetReader;
}

describe("the fleet's awaiting-me count over every open request", () => {
  const many = (count: number, agentId: string | null = null) =>
    Array.from({ length: count }, (_, index) => ref(`r${index}`, agentId));

  test("counts past the oldest 100: 150 open, the caller may answer the 30 newest", async () => {
    const refs = many(150);
    const { policy, asked } = answeringAmong(
      refs.slice(0, 120).map((one) => one.requestId),
    );
    const seen: unknown[] = [];
    const counts = await fleetCounts(
      policy,
      placedFleet(refs, seen),
      caller,
      { relation: "started" },
      viewer,
    );
    expect(counts).toEqual({
      cost_usd: "3.500000",
      awaiting_me: 30,
      awaiting_me_more: false,
    });
    // One read of them all, judged together; none one at a time.
    expect(seen).toContainEqual([
      "openPlaces",
      "owner-a",
      { relation: "started" },
      viewer,
      undefined,
    ]);
    expect(seen.some((call) => (call as string[])[0] === "openRequests")).toBe(
      false,
    );
    expect(asked).toEqual([]);
  });

  test("a request the caller may not answer is not counted", async () => {
    const { policy } = answeringAmong(["r1"]);
    const counts = await fleetCounts(
      policy,
      placedFleet([ref("r0"), ref("r1"), ref("r2")]),
      caller,
      {},
      viewer,
    );
    expect(counts.awaiting_me).toBe(2);
  });

  test("each agent's count covers all its open requests, past the oldest 100", async () => {
    const refs = [...many(130, "agent-a"), ref("b0", "agent-b")];
    const { policy } = answeringAmong(["r5", "b0"]);
    const merged = await withFleet(
      policy,
      placedFleet(refs),
      caller,
      new Map([
        ["agent-a", { running_count: 1 } as unknown as AgentSummary],
        ["agent-b", { running_count: 1 } as unknown as AgentSummary],
      ]),
      viewer,
    );
    const counted = (id: string) =>
      merged.get(id) as unknown as {
        awaiting_me_count: number;
        awaiting_me_more: boolean;
      };
    expect(counted("agent-a")).toMatchObject({
      awaiting_me_count: 129,
      awaiting_me_more: false,
    });
    expect(counted("agent-b")).toMatchObject({
      awaiting_me_count: 0,
      awaiting_me_more: false,
    });
  });

  test("on Slack, whose requests are judged a session at a time, the oldest 100 alone", async () => {
    const { policy } = answeringAmong([], "slack");
    const counts = await fleetCounts(
      policy,
      placedFleet(many(150)),
      caller,
      {},
      viewer,
    );
    expect(counts).toMatchObject({
      awaiting_me: ANSWERABLE_PENDING_REQUESTS_MAX,
      awaiting_me_more: true,
    });
  });
});

describe("GET /v1/sessions/counts with the fleet", () => {
  test("reads the fleet with the list's viewer and does not say a channel is still being read", async () => {
    const { policy } = answering(["r2"]);
    const listed: SessionViewer[] = [];
    const seen: unknown[] = [];
    const service = createSessionService({
      authorization: policy,
      reader: {
        countSessions: async (
          _owner: string,
          _query: unknown,
          at: SessionViewer,
        ) => {
          listed.push(at);
          return { counts: {}, total: 2 };
        },
      },
      fleet: fakeFleet([ref("r1"), ref("r2")], seen),
    } as unknown as Parameters<typeof createSessionService>[0]);
    const counts = await service.countSessions(caller, {});
    expect(counts).toMatchObject({
      total: 2,
      cost_usd: "3.500000",
      awaiting_me: 1,
      awaiting_me_more: false,
    });
    expect(counts).not.toHaveProperty("private_channels_pending");
    expect(listed[0]?.privateChannels).toEqual([CHANNEL]);
    expect(seen).toContainEqual(["costOf", "owner-a", {}, listed[0]]);
  });

  // 94S-3027: what an owner cannot read is a number per status, with the
  // tab's own filters, and never with a search.
  describe("out_of_view", () => {
    const countsWith = async (admin: boolean, query: CountSessionsQuery) => {
      const seen: unknown[] = [];
      const service = createSessionService({
        authorization: answering([], admin).policy,
        reader: {
          countSessions: async () => ({ counts: NO_COUNTS, total: 0 }),
        },
        fleet: fakeFleet([], seen),
      } as unknown as Parameters<typeof createSessionService>[0]);
      const counts = await service.countSessions(caller, query);
      return {
        counts,
        read: seen.filter(
          (call) => (call as string[])[0] === "outOfViewCounts",
        ),
      };
    };

    test("an owner reads it with the same filters as the counts", async () => {
      const query = { status: "idle,failed", agent_id: CHANNEL };
      const { counts, read } = await countsWith(true, query);
      expect(counts.out_of_view).toEqual({ ...NO_COUNTS, failed: 2, idle: 3 });
      expect(read).toEqual([
        ["outOfViewCounts", "owner-a", query, expect.anything()],
      ]);
    });

    test("someone who cannot administer sessions gets none and the fleet is not asked", async () => {
      const { counts, read } = await countsWith(false, {});
      expect(counts).not.toHaveProperty("out_of_view");
      expect(read).toEqual([]);
    });

    test("an owner who searches gets none, since it would tell what unreadable titles hold", async () => {
      const { counts, read } = await countsWith(true, { q: "secret" });
      expect(counts).not.toHaveProperty("out_of_view");
      expect(read).toEqual([]);
    });

    test.each([
      { finished_since: "2026-10-12T00:00:00Z" },
      { failed_since: "2026-10-12T00:00:00Z" },
      { long_wait: "true" },
    ] as const)("an owner who counts %o gets none", async (query) => {
      const { counts, read } = await countsWith(true, query);
      expect(counts).not.toHaveProperty("out_of_view");
      expect(read).toEqual([]);
    });
  });
});

describe("withFleet", () => {
  const summary = { running_count: 1 } as unknown as AgentSummary;

  test("leaves the summaries as they are without a fleet", async () => {
    const summaries = new Map([["agent-a", summary]]);
    expect(
      await withFleet(answering().policy, undefined, caller, summaries, viewer),
    ).toBe(summaries);
  });

  test("adds each agent's cost, current task, session count and the requests the caller may answer", async () => {
    const { policy } = answering(["r3"]);
    const merged = await withFleet(
      policy,
      fakeFleet([
        ref("r1", "agent-a"),
        ref("r2", "agent-a"),
        ref("r3", "agent-a"),
        ref("r4", null),
      ]),
      caller,
      new Map([
        ["agent-a", summary],
        ["agent-b", summary],
      ]),
      viewer,
    );
    expect(merged.get("agent-a")).toEqual({
      running_count: 1,
      cost_usd: "2.000000",
      current_task: { session_id: "s-1", title: "fix" },
      session_count: 74,
      background_count: 2,
      awaiting_me_count: 2,
      awaiting_me_more: false,
    } as unknown as AgentSummary);
    expect(merged.get("agent-b")).toEqual({
      running_count: 1,
      cost_usd: "0",
      current_task: null,
      session_count: 0,
      background_count: 0,
      awaiting_me_count: 0,
      awaiting_me_more: false,
    } as unknown as AgentSummary);
  });

  test("every agent says its count may be short when the page had more open requests than were judged", async () => {
    const { policy } = answering();
    const refs = Array.from(
      { length: ANSWERABLE_PENDING_REQUESTS_MAX + 1 },
      (_, index) => ref(`r${index}`, "agent-a"),
    );
    const merged = await withFleet(
      policy,
      fakeFleet(refs),
      caller,
      new Map([
        ["agent-a", summary],
        ["agent-b", summary],
      ]),
      viewer,
    );
    const more = (id: string) =>
      (merged.get(id) as unknown as { awaiting_me_more: boolean })
        .awaiting_me_more;
    expect(more("agent-a")).toBe(true);
    // agent-b has none open, yet the cut hid how many it has.
    expect(more("agent-b")).toBe(true);
    expect(
      (merged.get("agent-a") as unknown as { awaiting_me_count: number })
        .awaiting_me_count,
    ).toBe(ANSWERABLE_PENDING_REQUESTS_MAX);
  });
});
