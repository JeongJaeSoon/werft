import { describe, expect, test } from "bun:test";
import {
  type AgentSummary,
  ANSWERABLE_PENDING_REQUESTS_MAX,
  scopesForRole,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import { testCaller } from "@werft-ai/testkit/callers";
import {
  type AuthorizationPolicy,
  AuthorizationUndecidedError,
} from "../access-control/index.ts";
import {
  callerFor,
  createAuthorizationPolicy,
} from "../access-control/policy.ts";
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
  privateChannels: [],
};

/** Allows session.approve on every request but those in `refused`. */
function answering(refused: string[] = []) {
  const asked: (string | undefined)[] = [];
  const policy: AuthorizationPolicy = {
    authorize: async (request) => {
      const id = request.resource.pending_request_id;
      if (request.action === "session.approve") asked.push(id);
      const allowed = id === undefined || !refused.includes(id);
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
      return {
        queued: 0,
        running: 1,
        needs_input: 0,
        idle: 2,
        failed: 0,
        stopped: 1,
        cut_off: 0,
      };
    },
    agentFleet: async (_owner, agentIds) =>
      new Map(
        agentIds.map((id) => [
          id,
          id === "agent-a"
            ? {
                costUsd: "2.000000",
                currentTask: { session_id: "s-1", title: "fix" },
              }
            : { costUsd: "0", currentTask: null },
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
    answerableAmong: async (_subject, _owner, places) =>
      surface === "slack"
        ? null
        : places.map(
            (at) => !refused.includes((at as unknown as { id: string }).id),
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
  test("reads the fleet with the list's viewer and keeps private_channels_pending", async () => {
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
      private_channels_pending: true,
    });
    expect(listed[0]?.privateChannels).toEqual([CHANNEL]);
    expect(seen).toContainEqual(["costOf", "owner-a", {}, listed[0]]);
  });
});

// The role table's own policy, so "admin" is the one GET /v1/admin/sessions
// knows.
describe("GET /v1/sessions/counts: the sessions out of an admin's view", () => {
  const workspace = crypto.randomUUID();
  const as = (role: WorkspaceRole) =>
    callerFor(
      {
        kind: "user",
        id: crypto.randomUUID(),
        workspace_id: workspace,
        role,
        scopes: [...scopesForRole(role)],
      },
      { kind: "web" },
      "r",
    );
  function counting() {
    const seen: unknown[] = [];
    const service = createSessionService({
      authorization: createAuthorizationPolicy({
        identity: {
          reread: async (s) => ({ status: "ok", principal: s.principal }),
        },
        agents: { agentOf: async () => null, isAdmin: async () => false },
      }),
      reader: { countSessions: async () => ({ counts: {}, total: 2 }) },
      fleet: fakeFleet([], seen),
    } as unknown as Parameters<typeof createSessionService>[0]);
    const outOfViewReads = () =>
      seen.filter((read) => (read as unknown[])[0] === "outOfViewCounts");
    return { service, outOfViewReads };
  }

  test("an admin gets the numbers per status, read with the list's viewer", async () => {
    const { service, outOfViewReads } = counting();
    const admin = as("admin");
    const counts = await service.countSessions(admin, {});
    expect(counts.out_of_view).toEqual({
      queued: 0,
      running: 1,
      needs_input: 0,
      idle: 2,
      failed: 0,
      stopped: 1,
      cut_off: 0,
    });
    expect(outOfViewReads()).toEqual([
      [
        "outOfViewCounts",
        admin.ownerId,
        "all",
        {
          userId: admin.actor?.userId,
          apiKeyId: null,
          keyAgentId: null,
          privateChannels: [],
        },
      ],
    ]);
    expect(
      (await service.countSessions(admin, { relation: "all" })).out_of_view,
    ).toBeDefined();
  });

  test("a member gets no such field and nothing is read for it", async () => {
    const { service, outOfViewReads } = counting();
    const counts = await service.countSessions(as("member"), {});
    expect(counts).not.toHaveProperty("out_of_view");
    expect(counts.total).toBe(2);
    expect(outOfViewReads()).toEqual([]);
  });

  test("an admin's search gets none, since a count of unseen sessions matching it would tell what their titles hold", async () => {
    const { service, outOfViewReads } = counting();
    for (const query of [
      { q: "salary" },
      { q: "salary", relation: "all" as const },
      { q: "salary", relation: "administered" as const },
    ]) {
      const counts = await service.countSessions(as("admin"), query);
      expect(counts, query.relation).not.toHaveProperty("out_of_view");
    }
    expect(outOfViewReads()).toEqual([]);
  });

  test("an admin's narrower relation with no search gets the unseen ones of that relation", async () => {
    const { service, outOfViewReads } = counting();
    const admin = as("admin");
    for (const relation of ["started", "shared", "administered"] as const) {
      const counts = await service.countSessions(admin, { relation });
      expect(counts.out_of_view, relation).toEqual({
        queued: 0,
        running: 1,
        needs_input: 0,
        idle: 2,
        failed: 0,
        stopped: 1,
        cut_off: 0,
      });
    }
    expect(outOfViewReads().map((read) => (read as unknown[])[2])).toEqual([
      "started",
      "shared",
      "administered",
    ]);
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

  test("adds each agent's cost, current task and the requests the caller may answer", async () => {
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
      awaiting_me_count: 2,
      awaiting_me_more: false,
    } as unknown as AgentSummary);
    expect(merged.get("agent-b")).toEqual({
      running_count: 1,
      cost_usd: "0",
      current_task: null,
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
