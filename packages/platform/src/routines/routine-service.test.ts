import { describe, expect, test } from "bun:test";
import {
  type AgentGitHubSettingsRow,
  type AuthorizationDecision,
  type AuthorizationRequest,
  apiName,
  type CreateRoutineRequest,
  createRoutineRequestSchema,
  type EditRoutineRequest,
  type LookAroundSource,
  type RoutineChannelRefusal,
  type RoutineHold,
  type RoutineLocalTime,
  type RoutineTimeZone,
  scopesForRole,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  callerFor,
} from "../access-control/policy.ts";
import type { AgentBudgetRead } from "../agents/ports/agent-budget-store.ts";
import type { AgentWorkspaceMcpServerRow } from "../extensions/ports/agent-workspace-mcp-store.ts";
import { changedList } from "../list-change.ts";
import type {
  AnswerMembership,
  ChannelMemberQuestion,
} from "../surface/ports/channel-member-checkable.ts";
import type { SurfaceBindingRecord } from "../surface/ports/surface-binding-store.ts";
import { watchedChannels } from "./look-around-channels.ts";
import { lookAroundRoutineMark } from "./look-around-rules.ts";
import type { LookAroundPlaceRead } from "./ports/look-around-read-store.ts";
import type {
  ChannelRoutineRecord,
  RoutineAudit,
  RoutineRunRead,
  RoutineSave,
  RoutineStore,
  RoutineTeam,
} from "./ports/routine-store.ts";
import type {
  RoutinePassDeps,
  RoutineRunBlock,
  RoutineRunPlace,
} from "./routine-pass.ts";
import { createRoutineService } from "./routine-service.ts";

const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const OTHER_AGENT = crypto.randomUUID();
const INSTALL = crypto.randomUUID();
const BINDING = crypto.randomUUID();
const DM_BINDING = crypto.randomUUID();
const OTHER_BINDING = crypto.randomUUID();
const SHARED_BINDING = crypto.randomUUID();
const PRIVATE_BINDING = crypto.randomUUID();
const REPO = "repo-payments";
const OTHER_REPO = "repo-ledger";
const SERVER = crypto.randomUUID();
const SERVER_OFF = crypto.randomUUID();
const MAKER = crypto.randomUUID();
const MANAGER = crypto.randomUUID();
const READER = crypto.randomUUID();
const OUTSIDER = crypto.randomUUID();
// 2026-12-14 00:30 UTC, 09:30 in Seoul.
const NOW = Date.UTC(2026, 11, 14, 0, 30);

// Roles are the fake policy's to judge; every caller is a plain member.
const person = (id: string): Caller =>
  callerFor(
    {
      kind: "user",
      id,
      workspace_id: WORKSPACE,
      role: "member",
      scopes: [...scopesForRole("member")],
    },
    { kind: "web" },
    crypto.randomUUID(),
  );

/**
 * Allows exactly the listed "action kind id person" lines. Like the real
 * policy, it answers "not_found" to someone refused agent.read.
 */
function policy(allowed: readonly string[]) {
  const asked: string[] = [];
  const authorization: AuthorizationPolicy = {
    authorize: async (request: AuthorizationRequest) => {
      const line = `${request.action} ${request.resource.channel_change ? "change of " : ""}${request.resource.kind} ${request.resource.id} ${request.subject.principal?.id}`;
      asked.push(line);
      return (allowed.includes(line)
        ? { outcome: "allow", reason_code: "ok", effective_scopes: [] }
        : {
            outcome: "deny",
            reason_code: request.action === "agent.read" ? "not_found" : "role",
            effective_scopes: [],
          }) as unknown as AuthorizationDecision;
    },
    conversationViewerOf: async (subject, _ownerScope, agentIds) => ({
      userId: subject.principal?.id ?? null,
      agentIds: [...agentIds],
      presentIn: [],
    }),
  };
  return { authorization, asked };
}

const binding = (
  id: string,
  agentId: string,
  channelId: string | null,
): SurfaceBindingRecord =>
  ({
    id,
    workspaceId: WORKSPACE,
    agentId,
    installationId: INSTALL,
    channelId,
    channelKind: channelId === null ? null : "public_channel",
    revokedAt: null,
  }) as SurfaceBindingRecord;

const BINDINGS = [
  { ...binding(BINDING, AGENT, "C1"), externalShared: false },
  binding(DM_BINDING, AGENT, null),
  binding(OTHER_BINDING, OTHER_AGENT, "C2"),
  { ...binding(SHARED_BINDING, AGENT, "C3"), externalShared: true },
  {
    ...binding(PRIVATE_BINDING, AGENT, "C4"),
    channelKind: "private_channel" as const,
  },
  { ...binding(crypto.randomUUID(), AGENT, "C6"), channelKind: null },
];

const daily = (time: string) => ({
  kind: "daily" as const,
  time: time as RoutineLocalTime,
});

function routine(
  overrides: Partial<ChannelRoutineRecord> = {},
): ChannelRoutineRecord {
  return {
    id: crypto.randomUUID(),
    workspaceId: WORKSPACE,
    agentId: AGENT,
    createdByUserId: MAKER,
    name: "daily report",
    instructions: "sum up yesterday's failures",
    foundBySearch: null,
    schedule: daily("10:00"),
    timeZone: "Asia/Seoul" as RoutineTimeZone,
    installationId: INSTALL,
    channelId: "C1",
    threadTs: null,
    talk: null,
    runTokenMax: null,
    kind: "task",
    sources: null,
    updatesRepositoryId: null,
    includesDependabotAlerts: false,
    closedToGuests: false,
    state: "on",
    pausedReason: null,
    nextRunAt: NOW + 3_600_000,
    consecutiveMisses: 0,
    makerChecked: true,
    revision: 0,
    createdAt: NOW - 86_400_000,
    deletedAt: null,
    ...overrides,
  };
}

/** What the agent may read: its GitHub switch and settings, its workspace servers. */
type Reach = {
  githubOn: boolean;
  repositories: unknown;
  servers: { id: string; on: boolean; unchecked?: boolean }[];
};
const REACH: Reach = {
  githubOn: true,
  repositories: [REPO, OTHER_REPO],
  servers: [
    { id: SERVER, on: true },
    { id: SERVER_OFF, on: false },
  ],
};

/** Slack's answer by `<channel>/<ts>`; any other thread is not found. */
type ThreadAnswers = Record<
  string,
  "found" | "unavailable" | { retryAfterSeconds: number }
>;

/** Channels the agent cannot be got into to watch; any other is taken. */
const UNWATCHABLE: Record<string, RoutineChannelRefusal> = {
  CSHARED: "external_shared",
  COFF: "channel_off",
  CHIDDEN: "private_channel",
};

/** What Slack, asked or from its kept list, says of a person in a channel. */
type Member = AnswerMembership | "pending";

function world(
  allowed: readonly string[],
  routines: ChannelRoutineRecord[] = [],
  threads: ThreadAnswers = {},
  reach: Reach = REACH,
  member: Member = "member",
) {
  const { authorization, asked } = policy(allowed);
  const threadAsks: string[] = [];
  const watchAsks: string[] = [];
  const channelSets: string[][] = [];
  const memberAsks: string[] = [];
  const nameAsks: string[] = [];
  /** The channels whose names a caller is told now: C-gone and C2 are public. */
  const named = new Set<string>(["C-gone", "C2"]);
  const created: ChannelRoutineRecord[] = [];
  const moves: string[] = [];
  /** The rights each change was handed to the store with. */
  const rights: RoutineAudit["rights"][] = [];
  const checks: boolean[] = [];
  const runs: RoutineRunRead[] = [];
  const summedSince: string[] = [];
  const saves: string[] = [];
  const saved: (RoutineSave & { operation: string })[] = [];
  const ways: Parameters<RoutineStore["runNowAudited"]>[2][] = [];
  /** What the pass would read of the routine's place, and of what it watches. */
  const judged: {
    block: RoutineRunBlock | null;
    watched: Awaited<ReturnType<RoutinePassDeps["watched"]>>;
    updates: Awaited<ReturnType<RoutinePassDeps["packageUpdates"]>>;
    /** What Slack says of guests in any channel. */
    guests: "absent" | "present" | "unknown";
  } = {
    block: null,
    watched: [],
    updates: { block: "unchanged" },
    guests: "absent",
  };
  const holds = new Map<string, RoutineHold>();
  const budget = { limit: 20, stopped: false };
  // What a routine, or an agent's next one, is judged under, and the change the
  // store finds as it writes.
  const teams = new Map<string, RoutineTeam>();
  const stored = new Map<string, string>();
  const unused = () => {
    throw new Error("not used by the console");
  };
  const runViewers: (string | null)[] = [];
  const store: RoutineStore = {
    create: unused,
    due: unused,
    claim: unused,
    openRuns: unused,
    joinedSession: unused,
    openedSession: unused,
    skipsBefore: unused,
    pause: unused,
    resume: unused,
    remove: unused,
    attachRunSession: unused,
    finishRun: unused,
    runBudgetRefused: unused,
    lastMarks: unused,
    skipRun: unused,
    talkStanding: unused,
    runs: unused,
    find: async (workspaceId, id) =>
      [...routines, ...created].find(
        (r) => r.workspaceId === workspaceId && r.id === id,
      ) ?? null,
    list: async (workspaceId, agentId) =>
      [...routines, ...created].filter(
        (r) =>
          r.workspaceId === workspaceId &&
          r.agentId === agentId &&
          r.state !== "deleted",
      ),
    makerOf: async ({ createdByUserId }) =>
      createdByUserId === null
        ? []
        : [{ user_id: createdByUserId, display_name: "Mina", active: true }],
    runPage: async (_routineId, { viewer }) => {
      runViewers.push(viewer.userId);
      return { runs, total: runs.length, nextCursor: null };
    },
    runSums: async (_routineId, since) => {
      summedSince.push(new Date(since).toISOString());
      return {
        teamSince: new Date(NOW),
        runs: 9,
        proposals: 3,
        started: 1,
        costUsd: "0.42",
      };
    },
    teamChangedAt: async (id) => teams.get(id)?.changedAt ?? null,
    createAudited: async (input, teamChangedAt, audit) => {
      rights.push(audit.rights);
      if (audit.idempotencyKey === "used") return { outcome: "conflict" };
      if (teamChangedAt !== (stored.get(input.agentId) ?? null)) {
        return { outcome: "team_changed" };
      }
      if (input.talk !== null) throw new Error("not a channel's");
      const made = routine({ ...input, createdAt: NOW });
      created.push(made);
      return { outcome: "created", routine: made, receiptId: audit.receiptId };
    },
    teamOf: async (id) =>
      teams.get(id) ?? {
        changedAt: null,
        madeForEarlier: false,
        agentDeleted: false,
      },
    moveAudited: async (_workspaceId, id, move, audit) => {
      rights.push(audit.rights);
      if (move.to === "on" && move.teamChangedAt !== (stored.get(id) ?? null)) {
        return "team_changed";
      }
      moves.push(`${id} ${move.to}`);
      if (move.to === "on") checks.push(move.makerChecked);
      const found = routines.find((r) => r.id === id);
      if (found === undefined) return null;
      return {
        routine: { ...found, state: move.to },
        receiptId: audit.receiptId,
      };
    },
    setChannelsAudited: async (_workspaceId, id, change, audit) => {
      rights.push(audit.rights);
      const found = routines.find((r) => r.id === id);
      if (found === undefined) return null;
      const after = changedList(
        watchedChannels(found.sources).map(({ channelId }) => channelId),
        change,
      );
      if (after === null) return "list_changed";
      channelSets.push(after);
      const sources = after.map((channelId) => ({
        id: crypto.randomUUID(),
        kind: "channel" as const,
        channelId,
      }));
      return {
        routine: { ...found, sources },
        receiptId: audit.receiptId,
      };
    },
    holdOf: async (id) => holds.get(id) ?? null,
    saveAudited: async (_workspaceId, id, save, audit) => {
      rights.push(audit.rights);
      const found = routines.find((r) => r.id === id);
      if (found === undefined) return null;
      if (save.revision !== undefined && save.revision !== found.revision) {
        return "moved";
      }
      if (audit.teamChangedAt !== (stored.get(id) ?? null)) {
        return "team_changed";
      }
      saves.push(`${id} ${audit.principal.actor?.userId} ${save.instructions}`);
      saved.push({ operation: audit.operation, ...save });
      holds.delete(id);
      const { instructions, name = found.name, times } = save;
      const revision = found.revision + 1;
      return {
        routine: { ...found, instructions, name, ...times, revision },
        receiptId: audit.receiptId,
      };
    },
    runNowAudited: async (_workspaceId, id, way, audit) => {
      rights.push(audit.rights);
      if (audit.teamChangedAt !== (stored.get(id) ?? null)) {
        return "team_changed";
      }
      ways.push(way);
      if (!routines.some((r) => r.id === id)) return null;
      return way.block === null
        ? { runId: crypto.randomUUID() }
        : { block: way.block };
    },
  };
  const findLiveSlackChannel = async (
    installationId: string,
    channelId: string,
  ) =>
    BINDINGS.find(
      (b) => b.installationId === installationId && b.channelId === channelId,
    ) ?? null;
  const cachedMembership = async ({
    channelId,
    userId,
  }: ChannelMemberQuestion) => {
    memberAsks.push(`cached ${channelId} ${userId}`);
    return member === "unknowable" ? "unconfirmed" : member;
  };
  const service = createRoutineService({
    authorization,
    store,
    bindings: {
      findBinding: async (workspaceId, id) =>
        workspaceId === WORKSPACE
          ? (BINDINGS.find((b) => b.id === id) ?? null)
          : null,
      findLiveSlackChannel,
      forOneRead: () => ({ findLiveSlackChannel }),
    },
    github: {
      enabled: async (workspaceId, agentId) =>
        workspaceId === WORKSPACE && agentId === AGENT ? reach.githubOn : null,
      settings: async (agentId) =>
        agentId === AGENT
          ? ({ repositories: reach.repositories } as AgentGitHubSettingsRow)
          : null,
    },
    workspaceMcp: {
      list: async (workspaceId, agentId) =>
        workspaceId === WORKSPACE && agentId === AGENT
          ? reach.servers.map(
              (server) =>
                ({
                  serverId: server.id,
                  on: server.on,
                  unchecked: server.unchecked,
                }) as AgentWorkspaceMcpServerRow,
            )
          : null,
    },
    budgets: {
      get: async (workspaceId, agentId) =>
        workspaceId === WORKSPACE && agentId === AGENT
          ? ({
              limit: { costUsd: budget.limit },
              usage: { costUsd: { stopped: budget.stopped } },
            } as AgentBudgetRead)
          : null,
    },
    threads: {
      find: async ({ workspaceId, agentId, channelId, threadTs }) => {
        threadAsks.push(`${workspaceId} ${agentId} ${channelId}/${threadTs}`);
        return threads[`${channelId}/${threadTs}`] ?? "not_found";
      },
    },
    members: {
      answerMembership: async ({ channelId, userId }) => {
        memberAsks.push(`answer ${channelId} ${userId}`);
        return member as AnswerMembership;
      },
      cachedMembership,
      forOneRead: () => ({ cachedMembership }),
    },
    channelNames: async (caller, agentId, channelIds) => {
      nameAsks.push(`${caller.actor?.userId} ${agentId} ${channelIds}`);
      return new Set(channelIds.filter((id) => named.has(id)));
    },
    sharingOf: async ({ externalShared }) =>
      externalShared ? "external" : "internal",
    guestsIn: async () => judged.guests,
    watchChannel: async (_caller, { agentId, installationId, channelId }) => {
      watchAsks.push(`${agentId} ${installationId} ${channelId}`);
      return UNWATCHABLE[channelId] ?? null;
    },
    runs: {
      placeOf: async () =>
        judged.block === null
          ? { block: null, place: {} as RoutineRunPlace }
          : { block: judged.block },
      talkPlaceOf: unused,
      watched: async () => judged.watched,
      packageUpdates: async () => judged.updates,
    },
    teamTalk: unused,
    now: () => NOW,
  });
  return {
    service,
    authorization,
    watchAsks,
    channelSets,
    asked,
    created,
    moves,
    rights,
    checks,
    saves,
    saved,
    ways,
    judged,
    holds,
    budget,
    teams,
    stored,
    runs,
    runViewers,
    summedSince,
    threadAsks,
    memberAsks,
    nameAsks,
    named,
  };
}

const outcome = async (work: Promise<unknown>): Promise<string> => {
  try {
    await work;
    return "ok";
  } catch (error) {
    const failure = error as {
      code?: string;
      details?: { reason_code?: string };
    };
    return [failure.code, failure.details?.reason_code]
      .filter(Boolean)
      .join(" ");
  }
};

const startIn = (bindingId: string, who: string) =>
  `session.submit change of surface_binding ${bindingId} ${who}`;
const readAgent = (who: string) => `agent.read agent ${AGENT} ${who}`;
const manageAgent = (who: string) => `routine.manage agent ${AGENT} ${who}`;
const pauseAgent = (who: string) => `routine.pause agent ${AGENT} ${who}`;
// The policy holds routine.resume for the same people as routine.manage.
const resumeAgent = (who: string) => `routine.resume agent ${AGENT} ${who}`;

const createBody = (
  overrides: Record<string, unknown> = {},
): CreateRoutineRequest =>
  createRoutineRequestSchema.parse({
    name: "daily report",
    instructions: "sum up yesterday's failures",
    schedule: { kind: "daily", time: "10:00" },
    time_zone: "Asia/Seoul",
    binding_id: BINDING,
    ...overrides,
  });

/** The routine as its reader sends it back, with what they changed. */
const editBody = (
  made: ChannelRoutineRecord,
  changed: Partial<EditRoutineRequest> = {},
): EditRoutineRequest => ({
  name: made.name,
  instructions: made.instructions,
  schedule: made.schedule as EditRoutineRequest["schedule"],
  time_zone: made.timeZone,
  revision: made.revision,
  ...changed,
});

describe("who sees a routine's instructions", () => {
  test("a member who can read the agent sees the instructions in the list and the detail", async () => {
    const made = routine();
    const { service } = world([readAgent(READER)], [made]);
    const listed = await service.list(person(READER), AGENT);
    expect(listed.items.map((r) => [r.instructions, r.name])).toEqual([
      ["sum up yesterday's failures", "daily report"],
    ]);
    const detail = await service.get(person(READER), made.id, { limit: 50 });
    expect(detail.routine.instructions).toBe("sum up yesterday's failures");
  });

  test("[보안] who made it is named to a reader of the agent, and neither to who no longer reads it nor to a guest", async () => {
    const made = routine();
    const { service, authorization } = world([readAgent(READER)], [made]);
    const named = async () =>
      (await service.get(person(READER), made.id, { limit: 1 })).people;
    expect(await named()).toEqual([
      { user_id: MAKER, display_name: "Mina", active: true },
    ]);
    // Taken out of the agent after the detail was let through: no guest, and
    // the name is judged again.
    const { authorize } = authorization;
    let reads = 0;
    authorization.authorize = async (request) =>
      request.action === "agent.read" && ++reads > 1
        ? ({
            outcome: "deny",
            reason_code: "not_found",
            effective_scopes: [],
          } as unknown as AuthorizationDecision)
        : authorize(request);
    expect(await named()).toEqual([]);
    expect(reads).toBeGreaterThan(1);
    authorization.authorize = authorize;
    authorization.conversationViewerOf = async () => ({
      userId: READER,
      agentIds: [AGENT],
      presentIn: [],
      guest: { dms: true, publicIn: [] },
    });
    expect(await named()).toEqual([]);
  });

  test("someone who may start work in its channel but not read the agent gets no instructions back from stopping it", async () => {
    const made = routine();
    const { service } = world([startIn(BINDING, OUTSIDER)], [made]);
    const stopped = await service.pause(person(OUTSIDER), made.id);
    expect(stopped.routine.instructions).toBeNull();
  });

  // The agent's own page answers such a member NOT_FOUND (agent-service.test.ts
  // "to a member outside the agent it does not exist").
  test("a member of the workspace who cannot see the agent is refused the list and the detail, and is shown no routine", async () => {
    const made = routine();
    const { service, asked } = world([readAgent(READER)], [made]);
    expect([
      await outcome(service.list(person(OUTSIDER), AGENT)),
      await outcome(service.get(person(OUTSIDER), made.id, { limit: 50 })),
    ]).toEqual(["NOT_FOUND", "NOT_FOUND"]);
    expect(asked).toEqual([readAgent(OUTSIDER), readAgent(OUTSIDER)]);
  });

  test("the same member is told not found when stopping, turning on again or deleting, and nothing moves", async () => {
    const made = routine({ state: "paused", pausedReason: "person" });
    const { service, moves } = world([readAgent(READER)], [made]);
    const who = person(OUTSIDER);
    expect([
      await outcome(service.pause(who, made.id)),
      await outcome(service.resume(who, made.id)),
      await outcome(service.remove(who, made.id)),
      await outcome(service.resume(person(READER), made.id)),
    ]).toEqual(["NOT_FOUND", "NOT_FOUND", "NOT_FOUND", "FORBIDDEN role"]);
    expect(moves).toEqual([]);
  });
});

describe("routine counts where a routine is made", () => {
  test("the list counts the routines on and their runs within a day; a paused one is left out", async () => {
    const { service } = world(
      [readAgent(READER)],
      [
        routine(),
        routine({
          schedule: {
            kind: "every_hours",
            hours: 6,
            date: "2026-12-01" as never,
            time: "00:00" as RoutineLocalTime,
          },
        }),
        routine({ state: "paused", pausedReason: "person" }),
      ],
    );
    const listed = await service.list(person(READER), AGENT);
    expect([listed.on_count, listed.runs_within_day]).toEqual([2, 1 + 4]);
  });

  test("a look-around routine counts in the list and the preview as a task routine does", async () => {
    const watching = routine({
      kind: "look_around",
      sources: [{ id: crypto.randomUUID(), kind: "past_tasks" }],
    });
    const { service } = world(
      [readAgent(READER), startIn(BINDING, READER)],
      [routine(), watching],
    );
    const listed = await service.list(person(READER), AGENT);
    const counts = await service.preview(person(READER), AGENT, {
      binding_id: BINDING,
      schedule: { kind: "daily", time: "11:00" },
      time_zone: "Asia/Seoul",
    });
    expect(listed.items.map((item) => item.kind)).toEqual([
      "task",
      "look_around",
    ]);
    expect([listed.on_count, listed.runs_within_day]).toEqual([2, 2]);
    expect(counts).toEqual({ on_count: 3, runs_within_day: 3 });
  });

  test("the preview counts the routine being made in, and saves nothing", async () => {
    const { service, created } = world([startIn(BINDING, MAKER)], [routine()]);
    const counts = await service.preview(person(MAKER), AGENT, {
      binding_id: BINDING,
      schedule: { kind: "daily", time: "11:00" },
      time_zone: "Asia/Seoul",
    });
    expect(counts).toEqual({ on_count: 2, runs_within_day: 2 });
    expect(created).toEqual([]);
  });

  test("however many routines the agent has on, making one more is not refused", async () => {
    const many = Array.from({ length: 300 }, () =>
      routine({
        schedule: {
          kind: "every_hours",
          hours: 1,
          date: "2026-12-01" as never,
          time: "00:00" as RoutineLocalTime,
        },
      }),
    );
    const { service, created } = world([startIn(BINDING, MAKER)], many);
    const counts = await service.preview(person(MAKER), AGENT, {
      binding_id: BINDING,
      schedule: { kind: "daily", time: "11:00" },
      time_zone: "Asia/Seoul",
    });
    expect(counts).toEqual({ on_count: 301, runs_within_day: 300 * 24 + 1 });
    expect(
      await outcome(
        service.create(person(MAKER), AGENT, {
          idempotencyKey: "k",
          body: createBody(),
        }),
      ),
    ).toBe("ok");
    expect(created).toHaveLength(1);
  });
});

describe("a routine that updates a repository's packages", () => {
  const manage = `workspace.manage workspace ${WORKSPACE} ${MAKER}`;
  const make = (
    at: ReturnType<typeof world>,
    overrides: Record<string, unknown> = {},
  ) =>
    outcome(
      at.service.create(person(MAKER), AGENT, {
        idempotencyKey: "k",
        body: createBody({ updates_repository_id: REPO, ...overrides }),
      }),
    );

  test("is made by an owner alone, of a repository the agent has on, as a task in a channel", async () => {
    const maker = world([startIn(BINDING, MAKER), readAgent(MAKER)]);
    expect(await make(maker)).toBe("FORBIDDEN role");
    const admin = world([startIn(BINDING, MAKER), readAgent(MAKER), manage]);
    expect(await make(admin, { updates_repository_id: "elsewhere" })).toBe(
      "BAD_REQUEST repository_not_on",
    );
    for (const other of [
      { kind: "look_around", sources: [{ kind: "past_tasks" }] },
      { thread_ts: "1792800000.000100" },
    ]) {
      expect(await make(admin, other)).toBe("BAD_REQUEST updates_not_task");
    }
    expect([maker.created, admin.created]).toEqual([[], []]);
    expect(await make(admin)).toBe("ok");
    expect(admin.created).toMatchObject([{ updatesRepositoryId: REPO }]);
    expect(admin.rights).toEqual([["session.submit", "workspace.manage"]]);
  });

  test("is told of Dependabot alerts only once an owner says so, as it is made or edited", async () => {
    const includes = { includes_dependabot_alerts: true };
    const maker = world([startIn(BINDING, MAKER), readAgent(MAKER)]);
    // Not even of a routine that updates nothing.
    expect(
      await make(maker, { updates_repository_id: undefined, ...includes }),
    ).toBe("FORBIDDEN role");
    const owner = world([startIn(BINDING, MAKER), readAgent(MAKER), manage]);
    expect(
      await make(owner, { updates_repository_id: undefined, ...includes }),
    ).toBe("BAD_REQUEST repository_not_on");
    expect([await make(owner), await make(owner, includes)]).toEqual([
      "ok",
      "ok",
    ]);
    expect(
      [maker, owner].map(({ created }) =>
        created.map((one) => one.includesDependabotAlerts),
      ),
    ).toEqual([[], [false, true]]);

    const edits = async (
      granted: string[],
      made = routine({ updatesRepositoryId: REPO }),
    ) => {
      const at = world(
        [readAgent(MAKER), resumeAgent(MAKER), ...granted],
        [made],
      );
      const edit = (changed: Partial<EditRoutineRequest>) =>
        outcome(
          at.service.edit(person(MAKER), made.id, editBody(made, changed)),
        );
      return [
        await edit(includes),
        await edit({}),
        at.saved.map((one) => one.includesDependabotAlerts),
        at.rights,
      ];
    };
    // Whoever else may edit it leaves that as it is.
    expect(await edits([])).toEqual([
      "FORBIDDEN role",
      "ok",
      [undefined],
      [["routine.resume"]],
    ]);
    expect(await edits([manage])).toEqual([
      "ok",
      "ok",
      [true, undefined],
      [["routine.resume", "workspace.manage"], ["routine.resume"]],
    ]);
    expect(await edits([manage], routine())).toEqual([
      "BAD_REQUEST updates_not_task",
      "ok",
      [undefined],
      [["routine.resume"]],
    ]);
  });

  test("is made in no channel with a guest, someone of another organization, or where that is not known", async () => {
    const at = world([
      startIn(BINDING, MAKER),
      startIn(SHARED_BINDING, MAKER),
      readAgent(MAKER),
      manage,
    ]);
    for (const guests of ["present", "unknown"] as const) {
      at.judged.guests = guests;
      expect(await make(at)).toBe("BAD_REQUEST channel_guests");
    }
    // Any other routine is made there as before.
    expect(await make(at, { updates_repository_id: undefined })).toBe("ok");
    at.judged.guests = "absent";
    expect(await make(at, { binding_id: SHARED_BINDING })).toBe(
      "BAD_REQUEST channel_guests",
    );
    expect(at.created).toMatchObject([{ updatesRepositoryId: null }]);
  });

  test.each(["unchanged", "source_unreadable"] as const)(
    "%s, none opens for a person either",
    async (block) => {
      const made = routine({ updatesRepositoryId: REPO });
      const { service, judged } = world(
        [readAgent(MANAGER), resumeAgent(MANAGER)],
        [made],
      );
      judged.updates = { block };
      const run = () => outcome(service.runNow(person(MANAGER), made.id));
      expect(await run()).toBe(`AGENT_NOT_RUNNABLE ${block}`);
      judged.updates = { block: null, say: () => "lib 1.0.6 -> 1.0.8" };
      expect(await run()).toBe("ok");
    },
  );

  test("none opens beside an update open already, which is told without its pull request", async () => {
    const made = routine({ updatesRepositoryId: REPO });
    const { service, judged } = world(
      [readAgent(MANAGER), resumeAgent(MANAGER)],
      [made],
    );
    judged.updates = {
      block: "unchanged",
      underWay: {
        by: "pull_request",
        sessionId: crypto.randomUUID(),
        pullRequest: { number: 7, url: "https://example.invalid/pull/7" },
      },
    };
    const refused = await service.runNow(person(MANAGER), made.id).then(
      () => null,
      (error: { details?: unknown }) => error.details,
    );
    expect(refused).toEqual({
      reason_code: "unchanged",
      update_under_way: "pull_request",
    });
  });
});

describe("making a routine", () => {
  test("is judged as a start in its channel; refused, nothing is made", async () => {
    const { service, created, asked } = world([readAgent(READER)]);
    expect(
      await outcome(
        service.create(person(READER), AGENT, {
          idempotencyKey: "k",
          body: createBody(),
        }),
      ),
    ).toBe("FORBIDDEN role");
    expect(asked).toEqual([startIn(BINDING, READER)]);
    expect(created).toEqual([]);
  });

  test("[보안] the managing team changing between the judging and the making makes nothing", async () => {
    const { service, created, stored } = world([startIn(BINDING, MAKER)]);
    stored.set(AGENT, "2026-12-14 00:00:00.000001+00");
    expect(
      await outcome(
        service.create(person(MAKER), AGENT, {
          idempotencyKey: "k",
          body: createBody(),
        }),
      ),
    ).toBe("REVISION_CONFLICT");
    expect(created).toEqual([]);
  });

  test("an empty run token maximum is stored null, a number as it is", async () => {
    const { service, created } = world([startIn(BINDING, MAKER)]);
    await service.create(person(MAKER), AGENT, {
      idempotencyKey: "a",
      body: createBody(),
    });
    await service.create(person(MAKER), AGENT, {
      idempotencyKey: "b",
      body: createBody({ run_token_max: 2_000_000 }),
    });
    expect(
      created.map((r) => [
        r.runTokenMax,
        r.createdByUserId,
        r.channelId,
        r.installationId,
      ]),
    ).toEqual([
      [null, MAKER, "C1", INSTALL],
      [2_000_000, MAKER, "C1", INSTALL],
    ]);
  });

  test("a binding of another agent is not found, a DM binding is refused, a key used with another body conflicts", async () => {
    const { service, created } = world([
      startIn(OTHER_BINDING, MAKER),
      startIn(DM_BINDING, MAKER),
      startIn(BINDING, MAKER),
    ]);
    expect([
      await outcome(
        service.create(person(MAKER), AGENT, {
          idempotencyKey: "k",
          body: createBody({ binding_id: OTHER_BINDING }),
        }),
      ),
      await outcome(
        service.create(person(MAKER), AGENT, {
          idempotencyKey: "k",
          body: createBody({ binding_id: DM_BINDING }),
        }),
      ),
      await outcome(
        service.create(person(MAKER), AGENT, {
          idempotencyKey: "used",
          body: createBody(),
        }),
      ),
    ]).toEqual([
      "NOT_FOUND",
      "BAD_REQUEST binding_not_channel",
      "IDEMPOTENCY_CONFLICT",
    ]);
    expect(created).toEqual([]);
  });

  test("a time zone, a calendar day or a schedule that cannot run is refused", async () => {
    const { service } = world([startIn(BINDING, MAKER)]);
    const made = (overrides: Record<string, unknown>) =>
      outcome(
        service.create(person(MAKER), AGENT, {
          idempotencyKey: "k",
          body: createBody(overrides),
        }),
      );
    expect([
      await made({ time_zone: "Mars/Olympus" }),
      await made({
        schedule: { kind: "once", date: "2026-02-30", time: "10:00" },
      }),
      await made({
        schedule: { kind: "once", date: "2026-12-01", time: "10:00" },
      }),
      await made({
        schedule: { kind: "once", date: "2026-12-15", time: "10:00" },
      }),
    ]).toEqual([
      "BAD_REQUEST bad_time_zone",
      "BAD_REQUEST bad_date",
      "BAD_REQUEST no_run_left",
      "ok",
    ]);
  });

  // Slack takes a reply to a thread it does not have with no refusal, so a
  // run there would end quietly: the thread is asked of Slack when it is made.
  test("in a thread: one Slack has in its channel is made, one it has not is refused, and one it could not be asked about is to be tried again", async () => {
    const { service, created, threadAsks } = world(
      [startIn(BINDING, MAKER)],
      [],
      {
        "C1/1700000000.000100": "found",
        "C1/1700000000.000300": "unavailable",
      },
    );
    const made = (threadTs: string | null) =>
      outcome(
        service.create(person(MAKER), AGENT, {
          idempotencyKey: crypto.randomUUID(),
          body: createBody({ thread_ts: threadTs }),
        }),
      );
    expect([
      await made("1700000000.000100"),
      await made("1700000000.000200"),
      await made("1700000000.000300"),
      await made(null),
    ]).toEqual([
      "ok",
      "BAD_REQUEST thread_not_found",
      "BACKEND_UNAVAILABLE",
      "ok",
    ]);
    expect(threadAsks).toEqual([
      `${WORKSPACE} ${AGENT} C1/1700000000.000100`,
      `${WORKSPACE} ${AGENT} C1/1700000000.000200`,
      `${WORKSPACE} ${AGENT} C1/1700000000.000300`,
    ]);
    expect(created.map((r) => r.threadTs)).toEqual(["1700000000.000100", null]);
  });

  test("in a thread, Slack is asked only after the caller's start is allowed", async () => {
    const { service, created, threadAsks } = world(
      [startIn(OTHER_BINDING, MAKER), startIn(DM_BINDING, MAKER)],
      [],
      { "C1/1700000000.000100": "found", "C2/1700000000.000100": "found" },
    );
    const made = (who: string, bindingId: string) =>
      outcome(
        service.create(person(who), AGENT, {
          idempotencyKey: crypto.randomUUID(),
          body: createBody({
            binding_id: bindingId,
            thread_ts: "1700000000.000100",
          }),
        }),
      );
    expect([
      await made(READER, BINDING),
      await made(MAKER, OTHER_BINDING),
      await made(MAKER, DM_BINDING),
    ]).toEqual([
      "FORBIDDEN role",
      "NOT_FOUND",
      "BAD_REQUEST binding_not_channel",
    ]);
    expect(threadAsks).toEqual([]);
    expect(created).toEqual([]);
  });

  test("in a thread, a wait Slack stated is the wait the caller is told; none stated, one second", async () => {
    const { service } = world([startIn(BINDING, MAKER)], [], {
      "C1/1700000000.000100": { retryAfterSeconds: 7 },
      "C1/1700000000.000200": "unavailable",
    });
    const waited = async (threadTs: string) => {
      try {
        await service.create(person(MAKER), AGENT, {
          idempotencyKey: crypto.randomUUID(),
          body: createBody({ thread_ts: threadTs }),
        });
      } catch (error) {
        return (error as { retry?: { afterSeconds: number } }).retry
          ?.afterSeconds;
      }
      return undefined;
    };
    expect([
      await waited("1700000000.000100"),
      await waited("1700000000.000200"),
    ]).toEqual([7, 1]);
  });
});

describe("making a routine in a private channel", () => {
  const make = async (member: Member, who = person(MAKER)) => {
    const at = world(
      [startIn(PRIVATE_BINDING, String(who.subject.principal?.id))],
      [],
      {},
      REACH,
      member,
    );
    const answer = await outcome(
      at.service.create(who, AGENT, {
        idempotencyKey: "k",
        body: createBody({ binding_id: PRIVATE_BINDING }),
      }),
    );
    return [answer, at.created.length, at.memberAsks];
  };
  const askedOf = [`answer C4 ${MAKER}`];

  test.each([
    ["member", "ok", 1],
    ["not_member", "FORBIDDEN not_channel_member", 0],
    ["unknowable", "FORBIDDEN not_channel_member", 0],
    ["unconfirmed", "BACKEND_UNAVAILABLE", 0],
  ] as const)("is for one Slack says is in it: %s → %s", async (...row) => {
    const [member, answer, made] = row;
    expect(await make(member)).toEqual([answer, made, askedOf]);
  });

  test("is refused to a caller that is no person, with no one asked about", async () => {
    const key = callerFor(
      {
        kind: "api_key",
        id: crypto.randomUUID(),
        owner_id: WORKSPACE,
        workspace_id: WORKSPACE,
        scopes: ["sessions:write"],
      },
      { kind: "api" },
      crypto.randomUUID(),
    );
    expect(await make("member", key)).toEqual([
      "FORBIDDEN not_channel_member",
      0,
      [],
    ]);
  });

  test("asks no one's membership in a public channel, nor before the start is allowed", async () => {
    const { service, memberAsks } = world(
      [startIn(BINDING, MAKER)],
      [],
      {},
      REACH,
      "not_member",
    );
    const made = (bindingId: string) =>
      outcome(
        service.create(person(MAKER), AGENT, {
          idempotencyKey: "k",
          body: createBody({ binding_id: bindingId }),
        }),
      );
    expect([await made(BINDING), await made(PRIVATE_BINDING)]).toEqual([
      "ok",
      "FORBIDDEN role",
    ]);
    expect(memberAsks).toEqual([]);
  });
});

const lookAround = (sources: unknown[], overrides = {}) =>
  createBody({ kind: "look_around", sources, ...overrides });

describe("making a look-around routine", () => {
  test("keeps its places in order, each under a new id of its own; a task routine keeps none", async () => {
    const { service, created } = world([
      startIn(BINDING, MAKER),
      readAgent(MAKER),
    ]);
    const made = await service.create(person(MAKER), AGENT, {
      idempotencyKey: "a",
      body: lookAround([
        { kind: "code", repository_id: REPO },
        { kind: "issues", repository_id: REPO },
        { kind: "ci", repository_id: OTHER_REPO },
        { kind: "connector", server_id: SERVER.toUpperCase() },
        { kind: "past_tasks" },
      ]),
    });
    await service.create(person(MAKER), AGENT, {
      idempotencyKey: "b",
      body: createBody(),
    });
    const [kept, task] = created;
    expect(kept?.kind).toBe("look_around");
    expect(kept?.sources?.map(({ id: _, ...place }) => place)).toEqual([
      { kind: "code", repositoryId: REPO },
      { kind: "issues", repositoryId: REPO },
      { kind: "ci", repositoryId: OTHER_REPO },
      { kind: "connector", serverId: SERVER },
      { kind: "past_tasks" },
    ]);
    const ids = kept?.sources?.map((source) => source.id) ?? [];
    expect(new Set(ids).size).toBe(5);
    expect(ids.every((id) => /^[0-9a-f-]{36}$/.test(id))).toBe(true);
    expect([task?.kind, task?.sources]).toEqual(["task", null]);
    expect(made.response.routine.kind).toBe("look_around");
    const id = (at: number) => ids[at] ?? "none";
    expect(made.response.routine.sources).toEqual([
      { id: id(0), kind: "code", repository_id: REPO },
      { id: id(1), kind: "issues", repository_id: REPO },
      { id: id(2), kind: "ci", repository_id: OTHER_REPO },
      { id: id(3), kind: "connector", server_id: SERVER },
      { id: id(4), kind: "past_tasks" },
    ]);
  });

  test("is refused with no place, in a thread, in a channel another organization shares, or naming one place twice; a task routine is refused places", async () => {
    const { service, created } = world(
      [
        startIn(BINDING, MAKER),
        startIn(SHARED_BINDING, MAKER),
        readAgent(MAKER),
      ],
      [],
      { "C1/1700000000.000100": "found" },
    );
    const made = (body: CreateRoutineRequest) =>
      outcome(
        service.create(person(MAKER), AGENT, { idempotencyKey: "k", body }),
      );
    const code = { kind: "code", repository_id: REPO };
    expect([
      await made(createBody({ kind: "look_around" })),
      await made(lookAround([code], { thread_ts: "1700000000.000100" })),
      await made(lookAround([code], { binding_id: SHARED_BINDING })),
      await made(
        lookAround([code, { kind: "issues", repository_id: REPO }, code]),
      ),
      await made(
        lookAround([
          { kind: "connector", server_id: SERVER },
          { kind: "connector", server_id: SERVER.toUpperCase() },
        ]),
      ),
      await made(lookAround([{ kind: "past_tasks" }, { kind: "past_tasks" }])),
      await made(createBody({ sources: [code] })),
    ]).toEqual([
      "BAD_REQUEST no_sources",
      "BAD_REQUEST look_around_in_thread",
      "BAD_REQUEST look_around_shared_channel",
      "BAD_REQUEST source_repeated",
      "BAD_REQUEST source_repeated",
      "BAD_REQUEST source_repeated",
      "BAD_REQUEST sources_not_look_around",
    ]);
    expect(created).toEqual([]);
  });

  test("watches only what the agent may read now: a repository its GitHub settings turn on while GitHub is on, a workspace server it has on", async () => {
    const made = async (reach: Reach, source: unknown) => {
      const { service, created } = world(
        [startIn(BINDING, MAKER), readAgent(MAKER)],
        [],
        {},
        reach,
      );
      const result = await outcome(
        service.create(person(MAKER), AGENT, {
          idempotencyKey: "k",
          body: lookAround([{ kind: "past_tasks" }, source]),
        }),
      );
      return `${result} ${created.length}`;
    };
    const code = { kind: "code", repository_id: REPO };
    const server = (id: string) => ({ kind: "connector", server_id: id });
    expect([
      await made(REACH, code),
      await made(REACH, { kind: "issues", repository_id: "repo-elsewhere" }),
      await made({ ...REACH, githubOn: false }, code),
      await made({ ...REACH, repositories: "not a list" }, code),
      await made(REACH, server(SERVER)),
      await made(REACH, server(SERVER_OFF)),
      await made(REACH, server(crypto.randomUUID())),
    ]).toEqual([
      "ok 1",
      "BAD_REQUEST source_unreadable 0",
      "BAD_REQUEST source_unreadable 0",
      "BAD_REQUEST source_unreadable 0",
      "ok 1",
      "BAD_REQUEST source_unreadable 0",
      "BAD_REQUEST source_unreadable 0",
    ]);
  });

  test("a connector imported and not yet connected is no place to watch", async () => {
    const { service, created } = world(
      [startIn(BINDING, MAKER), readAgent(MAKER)],
      [],
      {},
      { ...REACH, servers: [{ id: SERVER, on: true, unchecked: true }] },
    );
    const result = await outcome(
      service.create(person(MAKER), AGENT, {
        idempotencyKey: "k",
        body: lookAround([
          { kind: "past_tasks" },
          { kind: "connector", server_id: SERVER },
        ]),
      }),
    );
    expect([result, created.length]).toEqual([
      "BAD_REQUEST source_unreadable",
      0,
    ]);
  });

  test("someone who may start work in its channel but not read the agent is refused one alike, before any place or thread is judged", async () => {
    const { service, created, threadAsks } = world([startIn(BINDING, MAKER)]);
    const made = (sources: unknown[], overrides = {}) =>
      outcome(
        service.create(person(MAKER), AGENT, {
          idempotencyKey: "k",
          body: lookAround(sources, overrides),
        }),
      );
    const code = { kind: "code", repository_id: REPO };
    const refusals = [
      await made([code]),
      await made([{ kind: "issues", repository_id: "repo-elsewhere" }]),
      await made([{ kind: "connector", server_id: SERVER }]),
      await made([{ kind: "connector", server_id: crypto.randomUUID() }]),
      await made([code, code]),
      await made([code], { thread_ts: "1700000000.000100" }),
    ];
    expect(refusals).toEqual(Array(refusals.length).fill("NOT_FOUND"));
    expect([created, threadAsks]).toEqual([[], []]);
    const task = await outcome(
      service.create(person(MAKER), AGENT, {
        idempotencyKey: "t",
        body: createBody(),
      }),
    );
    expect([task, created.length]).toEqual(["ok", 1]);
  });

  test("its places are shown to whoever may read the agent, like its instructions, and to no one else", async () => {
    const place = crypto.randomUUID();
    const watching = routine({
      kind: "look_around",
      sources: [{ id: place, kind: "past_tasks" }],
    });
    const { service, runViewers } = world(
      [readAgent(READER), startIn(BINDING, OUTSIDER)],
      [watching],
    );
    const read = await service.get(person(READER), watching.id, { limit: 20 });
    // The runs are read as that person: a session they may not see is not named.
    expect(runViewers).toEqual([READER]);
    const stopped = await service.pause(person(OUTSIDER), watching.id);
    expect([read.routine.kind, read.routine.sources]).toEqual([
      "look_around",
      [{ id: place, kind: "past_tasks" }],
    ]);
    expect([
      stopped.routine.kind,
      stopped.routine.sources,
      stopped.routine.instructions,
    ]).toEqual(["look_around", null, null]);
  });
});

describe("the channels a look-around routine watches", () => {
  const watching = (...channelIds: string[]) =>
    routine({
      kind: "look_around",
      sources: [
        { id: crypto.randomUUID(), kind: "past_tasks" },
        ...channelIds.map(
          (channelId): LookAroundSource => ({
            id: crypto.randomUUID(),
            kind: "channel",
            channelId,
          }),
        ),
      ],
    });

  test("[보안] only those with routine.manage, and its maker of the agent's teams, set them: any other maker, a reader and one who may start work there are refused, and no channel is asked about", async () => {
    const made = watching();
    const { service, watchAsks, channelSets } = world(
      [
        manageAgent(MANAGER),
        ...[MAKER, READER, MANAGER].map(readAgent),
        startIn(BINDING, READER),
        startIn(BINDING, MAKER),
      ],
      [made],
    );
    const setBy = (who: string) =>
      outcome(
        service.setChannels(person(who), made.id, { add_channel_ids: ["C9"] }),
      );
    expect([
      await setBy(MAKER),
      await setBy(READER),
      await setBy(OUTSIDER),
    ]).toEqual(["FORBIDDEN role", "FORBIDDEN role", "NOT_FOUND"]);
    expect([watchAsks, channelSets]).toEqual([[], []]);
    expect(await setBy(MANAGER)).toBe("ok");
    const offered = [];
    for (const who of [MANAGER, MAKER]) {
      const { routine: seen } = await service.get(person(who), made.id, {
        limit: 20,
      });
      offered.push(seen.allowed?.set_channels);
    }
    expect(offered).toEqual([true, false]);
  });

  test("its maker of the agent's teams sets them while they see the agent; another of those teams does not", async () => {
    const made = watching();
    const answers = async (rules: string[], who: string) => {
      const { service } = world(rules, [made]);
      const { routine: seen } = await service.get(person(who), made.id, {
        limit: 20,
      });
      return [
        seen.allowed?.set_channels,
        await outcome(
          service.setChannels(person(who), made.id, {
            add_channel_ids: ["C9"],
          }),
        ),
      ];
    };
    expect(await answers([pauseAgent(MAKER), readAgent(MAKER)], MAKER)).toEqual(
      [true, "ok"],
    );
    const { service: unseen } = world([pauseAgent(MAKER)], [made]);
    expect(
      await outcome(
        unseen.setChannels(person(MAKER), made.id, { add_channel_ids: ["C9"] }),
      ),
    ).toBe("NOT_FOUND");
    expect(
      await answers([pauseAgent(READER), readAgent(READER)], READER),
    ).toEqual([false, "FORBIDDEN role"]);
  });

  test("a channel not taken is told of with its reason and not saved; the others are, and one watched already is not judged again", async () => {
    const made = watching("COFF");
    const { service, watchAsks, channelSets, named } = world(
      [manageAgent(MANAGER), readAgent(MANAGER)],
      [made],
    );
    named.add("COFF");
    const set = await service.setChannels(person(MANAGER), made.id, {
      add_channel_ids: ["COFF", "C9", "CSHARED", "C9"],
    });
    expect(set.refused).toEqual([
      { channel_id: "CSHARED", reason: "external_shared" },
    ]);
    expect(watchAsks).toEqual(
      ["C9", "CSHARED"].map((id) => `${AGENT} ${INSTALL} ${id}`),
    );
    expect(channelSets).toEqual([["COFF", "C9"]]);
  });

  test("a whole list that is not the saved one is 409 with no channel asked about; the saved one changes nothing", async () => {
    const made = watching("COFF", "C8");
    const { service, watchAsks, channelSets, named } = world(
      [manageAgent(MANAGER), readAgent(MANAGER)],
      [made],
    );
    for (const id of ["COFF", "C8", "C9"]) named.add(id);
    const send = (...channel_ids: string[]) =>
      outcome(service.setChannels(person(MANAGER), made.id, { channel_ids }));
    expect([
      await send("COFF"),
      await send("COFF", "C8", "C9"),
      await send("C8", "COFF"),
    ]).toEqual([
      "REVISION_CONFLICT list_changed",
      "REVISION_CONFLICT list_changed",
      "ok",
    ]);
    expect([watchAsks, channelSets]).toEqual([[], [["COFF", "C8"]]]);
  });

  test("[보안] a channel the caller is not told of is answered of alike, watched or not", async () => {
    const answers = async (...watched: string[]) => {
      const made = watching(...watched);
      const { service, named } = world(
        [manageAgent(MANAGER), readAgent(MANAGER)],
        [made],
      );
      named.add("C9");
      const sent = [];
      for (const change of [
        { add_channel_ids: ["CHIDDEN"] },
        { remove_channel_ids: ["CHIDDEN"] },
        { channel_ids: ["C9", "CHIDDEN"] },
      ]) {
        const set = await service
          .setChannels(person(MANAGER), made.id, change)
          .catch((error) => error.details);
        sent.push(
          "routine" in set
            ? {
                refused: set.refused,
                kept: set.routine.sources?.length === watched.length,
              }
            : set,
        );
      }
      return sent;
    };
    const watched = await answers("C9", "CHIDDEN");
    expect(watched).toEqual(await answers("C9"));
    expect(watched).toEqual([
      {
        refused: [{ channel_id: "CHIDDEN", reason: "private_channel" }],
        kept: true,
      },
      { refused: [], kept: true },
      { reason_code: "list_changed" },
    ]);
  });

  test("a task routine watches none", async () => {
    const made = routine();
    const { service, channelSets } = world([manageAgent(MANAGER)], [made]);
    expect(
      await outcome(
        service.setChannels(person(MANAGER), made.id, {
          add_channel_ids: ["C9"],
        }),
      ),
    ).toBe("BAD_REQUEST sources_not_look_around");
    expect(channelSets).toEqual([]);
  });

  test("[보안] a guest who may read the agent sees its other places, and not that it watches a channel", async () => {
    const made = watching("C9");
    const { service, authorization } = world([readAgent(READER)], [made]);
    const kinds = async () =>
      (
        await service.get(person(READER), made.id, { limit: 20 })
      ).routine.sources?.map((source) => source.kind);
    expect(await kinds()).toEqual(["past_tasks", "channel"]);
    authorization.conversationViewerOf = async () => ({
      userId: READER,
      agentIds: [AGENT],
      presentIn: [],
      guest: { dms: true, publicIn: [] },
    });
    expect(await kinds()).toEqual(["past_tasks"]);
  });

  test("[보안] a routine no guest is to know of is not there for a guest, nor counted, whatever they may do, and a member has it as before", async () => {
    const made = routine({ createdByUserId: READER, closedToGuests: true });
    const other = routine();
    const { service, authorization, moves, saves } = world(
      [
        readAgent(READER),
        startIn(BINDING, READER),
        `routine.manage agent ${AGENT} ${READER}`,
        `routine.resume agent ${AGENT} ${READER}`,
        `routine.pause agent ${AGENT} ${READER}`,
      ],
      [made, other],
    );
    const listed = async () => {
      const { items, on_count } = await service.list(person(READER), AGENT);
      return { ids: items.map(({ id }) => id), on_count };
    };
    const { schedule } = made;
    const preview = async () =>
      (
        await service.preview(person(READER), AGENT, {
          binding_id: BINDING,
          schedule: schedule as never,
          time_zone: made.timeZone,
        })
      ).on_count;
    expect(await listed()).toEqual({ ids: [made.id, other.id], on_count: 2 });
    expect(await preview()).toBe(3);
    const detail = await service.get(person(READER), made.id, { limit: 1 });
    expect(detail.routine.name).toBe(made.name);

    authorization.conversationViewerOf = async () => ({
      userId: READER,
      agentIds: [AGENT],
      presentIn: [],
      guest: { dms: true, publicIn: ["C1"] },
    });
    expect(await listed()).toEqual({ ids: [other.id], on_count: 1 });
    expect(await preview()).toBe(2);
    const guest = person(READER);
    const change = { name: "Mine", instructions: "mine", schedule } as never;
    for (const [what, ask] of [
      ["read", () => service.get(guest, made.id, { limit: 1 })],
      ["pause", () => service.pause(guest, made.id)],
      ["resume", () => service.resume(guest, made.id)],
      ["edit", () => service.edit(guest, made.id, change)],
      ["save", () => service.saveInstructions(guest, made.id, change)],
      ["run", () => service.runNow(guest, made.id)],
      ["watch", () => service.setChannels(guest, made.id, { channel_ids: [] })],
      ["delete", () => service.remove(guest, made.id)],
    ] as const) {
      expect(await outcome(ask()), what).toBe(
        await outcome(
          service.get(guest, crypto.randomUUID(), {
            limit: 1,
          }),
        ),
      );
    }
    expect([moves, saves]).toEqual([[], []]);
    const seen = await service.get(guest, other.id, { limit: 1 });
    expect(seen.routine.instructions).toBe(other.instructions);
  });

  test("[보안] turning on a routine no guest is to know of tells a member its runs are not posted, unless members alone are known to be in its channel", async () => {
    const unposted = async (
      channelId: string,
      guests: "absent" | "present" | "unknown",
      closedToGuests = true,
    ) => {
      const made = routine({ state: "paused", channelId, closedToGuests });
      const { service, judged } = world([resumeAgent(MANAGER)], [made]);
      judged.guests = guests;
      return (await service.resume(person(MANAGER), made.id)).unposted;
    };
    expect(await unposted("C1", "absent")).toBeUndefined();
    expect(await unposted("C1", "present")).toBe(true);
    expect(await unposted("C1", "unknown")).toBe(true);
    expect(await unposted("C3", "absent")).toBe(true);
    expect(await unposted("C1", "present", false)).toBeUndefined();
  });

  test("[보안] the channels a search found its task in are told to who may read the agent, and to no guest", async () => {
    const foundBySearch = {
      history: [],
      search: [{ id: "C0PRODUCT", name: "product" }],
      found_at: "2026-12-03T04:12:00.000Z",
    };
    const made = routine({ foundBySearch });
    const { service, authorization, named } = world(
      [readAgent(READER)],
      [made],
    );
    const told = async () =>
      (await service.get(person(READER), made.id, { limit: 20 })).routine
        .found_by_search;
    named.add("C0PRODUCT");
    expect(await told()).toEqual(foundBySearch);
    // Private since, and the reader is not in it.
    named.delete("C0PRODUCT");
    expect(await told()).toEqual({
      ...foundBySearch,
      search: [{ id: null, name: null, is_private: true }],
    });
    authorization.conversationViewerOf = async () => ({
      userId: READER,
      agentIds: [AGENT],
      presentIn: [],
      guest: { dms: true, publicIn: [] },
    });
    expect(await told()).toBeNull();
  });

  test("[보안] neither the list nor the detail gives a private channel's name or id to someone out of it; who is in it is told both", async () => {
    const source = { id: crypto.randomUUID(), kind: "channel" } as const;
    const found = { id: "C0CLOSED", name: "kept-name" };
    const made = routine({
      channelId: "C0CLOSED",
      kind: "look_around",
      sources: [{ ...source, channelId: "C0CLOSED" }],
      foundBySearch: {
        history: [{ ...found, days: 7 }],
        search: [found],
        found_at: "2026-12-03T04:12:00.000Z",
      },
    });
    const { service, named } = world([readAgent(READER)], [made]);
    const read = async () => {
      const who = person(READER);
      const [listed] = (await service.list(who, AGENT)).items;
      const { routine } = await service.get(who, made.id, { limit: 20 });
      return [listed, routine];
    };
    const out = await read();
    expect(JSON.stringify(out)).not.toMatch(/C0CLOSED|kept-name/);
    for (const seen of out) {
      expect(seen?.channel_id).toBeNull();
      expect(seen?.sources).toEqual([{ ...source, channel_id: null }]);
    }
    named.add("C0CLOSED");
    for (const seen of await read()) {
      expect(seen?.channel_id).toBe("C0CLOSED");
      expect(seen?.sources).toEqual([{ ...source, channel_id: "C0CLOSED" }]);
      expect(seen?.found_by_search?.search).toEqual([found]);
    }
  });

  test("saving the rest of a routine that watches a channel its editor is not told of leaves its channels as they are", async () => {
    const watched = {
      id: crypto.randomUUID(),
      kind: "channel",
      channelId: "C0OTHER",
    } as const;
    const made = routine({ kind: "look_around", sources: [watched] });
    const { service, named, saved, channelSets } = world(
      [resumeAgent(MANAGER), readAgent(MANAGER)],
      [made],
    );
    named.add(made.channelId);
    const edited = await service.edit(
      person(MANAGER),
      made.id,
      editBody(made, { name: "renamed" }),
    );
    expect(edited.routine).toMatchObject({
      name: "renamed",
      channel_id: made.channelId,
      sources: [{ id: watched.id, kind: "channel", channel_id: null }],
    });
    // What is saved holds no channel at all.
    expect(saved).toEqual([
      {
        operation: "edit_routine",
        name: "renamed",
        instructions: made.instructions,
        revision: made.revision,
      },
    ]);
    expect(channelSets).toEqual([]);
  });

  test("[보안] a channel its editor is not told of stays through what they add and drop, some refused or none", async () => {
    const channel = (channelId: string) => ({
      id: crypto.randomUUID(),
      kind: "channel" as const,
      channelId,
    });
    const made = routine({
      kind: "look_around",
      sources: [channel("C2"), channel("C0CLOSED")],
    });
    const { service, channelSets, named } = world(
      [manageAgent(MANAGER), readAgent(MANAGER)],
      [made],
    );
    for (const id of ["C2", "C9"]) named.add(id);
    /** What the console sends: made of what it was told, and nothing else. */
    const saves = async (add: string[], remove: string[] = []) => {
      const { routine: seen } = await service.get(person(MANAGER), made.id, {
        limit: 20,
      });
      expect(JSON.stringify(seen)).not.toContain("C0CLOSED");
      return service.setChannels(person(MANAGER), made.id, {
        add_channel_ids: add,
        remove_channel_ids: remove,
      });
    };
    const first = await saves(["C9", "CSHARED"]);
    expect(first.refused.map(({ channel_id }) => channel_id)).toEqual([
      "CSHARED",
    ]);
    await saves(["C9"], ["C2"]);
    expect(channelSets).toEqual([
      ["C2", "C0CLOSED", "C9"],
      ["C0CLOSED", "C9"],
    ]);
  });
});

describe("a routine in a private channel", () => {
  // C4 is bound, approved or waiting for it. C5 is bound no more: refused,
  // or archived. C6 is bound, and its kind is not known.
  const places = ["C4", "C5", "C6"] as const;
  const manager = [
    manageAgent(MANAGER),
    pauseAgent(MANAGER),
    resumeAgent(MANAGER),
    readAgent(MANAGER),
  ];
  const lookAroundIn = (channelId: string) =>
    routine({
      channelId,
      kind: "look_around",
      sources: [{ id: crypto.randomUUID(), kind: "past_tasks" }],
      state: "paused",
      pausedReason: "person",
    });
  const everything = async (
    { service }: ReturnType<typeof world>,
    made: ChannelRoutineRecord,
  ) => {
    const who = person(MANAGER);
    return {
      edit: await outcome(service.edit(who, made.id, editBody(made))),
      instructions: await outcome(
        service.saveInstructions(who, made.id, { instructions: "sum" }),
      ),
      run: await outcome(service.runNow(who, made.id)),
      resume: await outcome(service.resume(who, made.id)),
      channels: await outcome(
        service.setChannels(who, made.id, { add_channel_ids: ["C9"] }),
      ),
      pause: await outcome(service.pause(who, made.id)),
      delete: await outcome(service.remove(who, made.id)),
    };
  };

  test.each(
    places.flatMap((channelId) => [
      [channelId, "not_member", "FORBIDDEN not_channel_member"] as const,
      [channelId, "unknowable", "FORBIDDEN not_channel_member"] as const,
      [channelId, "unconfirmed", "BACKEND_UNAVAILABLE"] as const,
    ]),
  )(
    "its manager in %s, %s, stops and deletes it and does nothing else to it",
    async (channelId, member, refused) => {
      const made = lookAroundIn(channelId);
      const at = world(manager, [made], {}, REACH, member);
      expect(await everything(at, made)).toEqual({
        edit: refused,
        instructions: refused,
        run: refused,
        resume: refused,
        channels: refused,
        pause: "ok",
        delete: "ok",
      });
      expect([at.saved, at.ways, at.watchAsks, at.channelSets]).toEqual([
        [],
        [],
        [],
        [],
      ]);
      expect(at.moves).toEqual([`${made.id} paused`, `${made.id} deleted`]);
    },
  );

  test.each(places)("its manager who is in %s does all of it", async (id) => {
    const made = lookAroundIn(id);
    const at = world(manager, [made]);
    expect(new Set(Object.values(await everything(at, made)))).toEqual(
      new Set(["ok"]),
    );
  });

  test.each(["C4", "C5"])(
    "a manager out of %s is told so, and is offered only the stop and the delete; one in it is told nothing",
    async (channelId) => {
      const made = { ...lookAroundIn(channelId), state: "on" as const };
      const said = async (member: Member) => {
        const at = world(manager, [made], {}, REACH, member);
        // The name of a private channel is told to those in it alone.
        if (member === "member") at.named.add(channelId);
        const who = person(MANAGER);
        const [listed] = (await at.service.list(who, AGENT)).items;
        const { routine: seen } = await at.service.get(who, made.id, {
          limit: 20,
        });
        expect(listed?.allowed).toEqual(seen.allowed);
        return seen.allowed;
      };
      const could = (yes: boolean) => ({
        pause: true,
        delete: true,
        resume: yes,
        edit: yes,
        save_instructions: yes,
        set_channels: yes,
      });
      expect(await said("not_member")).toEqual({
        ...could(false),
        outside_channel: ["resume", "edit", "set_channels"],
      });
      expect(await said("member")).toEqual(could(true));
    },
  );

  test("one who could do no more to it anyway is not told that they are out of its channel", async () => {
    const made = lookAroundIn("C4");
    const { service, memberAsks } = world(
      [readAgent(READER)],
      [made],
      {},
      REACH,
      "not_member",
    );
    const { routine: seen } = await service.get(person(READER), made.id, {
      limit: 20,
    });
    expect(seen.allowed).not.toHaveProperty("outside_channel");
    expect(memberAsks).toEqual([]);
  });
});

describe("stopping, turning on again and deleting", () => {
  test("a stop is for whoever may start work in its channel, who manages it, or who made it", async () => {
    const made = routine();
    const { service, moves } = world(
      [startIn(BINDING, READER), pauseAgent(MANAGER), readAgent(OUTSIDER)],
      [made],
    );
    expect([
      await outcome(service.pause(person(READER), made.id)),
      await outcome(service.pause(person(MANAGER), made.id)),
      await outcome(service.pause(person(MAKER), made.id)),
      await outcome(service.pause(person(OUTSIDER), made.id)),
    ]).toEqual(["ok", "ok", "ok", "FORBIDDEN role"]);
    expect(moves).toEqual([
      `${made.id} paused`,
      `${made.id} paused`,
      `${made.id} paused`,
    ]);
  });

  test("the maker stops their routine with neither routine.manage nor a start in its channel, and gets no instructions back without reading the agent", async () => {
    const made = routine();
    const { service, moves } = world([], [made]);
    const stopped = await service.pause(person(MAKER), made.id);
    expect(stopped.routine).toMatchObject({
      state: "paused",
      instructions: null,
    });
    expect(moves).toEqual([`${made.id} paused`]);
  });

  test("someone who did not make the routine and holds neither permission is refused, and nothing moves", async () => {
    const made = routine();
    const { service, moves } = world([readAgent(OUTSIDER)], [made]);
    expect(await outcome(service.pause(person(OUTSIDER), made.id))).toBe(
      "FORBIDDEN role",
    );
    expect(moves).toEqual([]);
  });

  test("a routine with no recorded maker is not made by a Slack installation or a key that names no person, so none of them stops, turns on or deletes it", async () => {
    const orphan = routine({
      createdByUserId: null,
      state: "paused",
      pausedReason: "person",
    });
    const scopes = ["sessions:read" as const, "sessions:write" as const];
    const installation = callerFor(
      {
        kind: "installation",
        id: crypto.randomUUID(),
        owner_id: WORKSPACE,
        workspace_id: WORKSPACE,
        scopes,
      },
      { kind: "slack", agent_id: AGENT, channel_id: "C1" },
      crypto.randomUUID(),
    );
    const key = (stored?: { creatorId: string | null; agentId?: string }) =>
      callerFor(
        {
          kind: "api_key",
          id: crypto.randomUUID(),
          owner_id: WORKSPACE,
          workspace_id: WORKSPACE,
          scopes,
        },
        { kind: "api" },
        crypto.randomUUID(),
        stored,
      );
    const callers = [
      installation,
      key(),
      key({ creatorId: null, agentId: AGENT }),
      key({ creatorId: MAKER }),
    ];
    const { service, moves } = world(
      callers.map((c) => readAgent(String(c.subject.principal?.id))),
      [orphan],
    );
    const tries = callers.flatMap((caller) => [
      service.pause(caller, orphan.id),
      service.resume(caller, orphan.id),
      service.remove(caller, orphan.id),
    ]);
    expect(await Promise.all(tries.map(outcome))).toEqual(
      Array(tries.length).fill("FORBIDDEN role"),
    );
    expect(moves).toEqual([]);
  });

  test("turning on again and deleting are for its maker and its managers only", async () => {
    const made = routine({ state: "paused", pausedReason: "person" });
    const { service, moves } = world(
      [
        startIn(BINDING, MAKER),
        startIn(BINDING, READER),
        readAgent(READER),
        pauseAgent(READER),
        manageAgent(MANAGER),
        resumeAgent(MANAGER),
      ],
      [made],
    );
    const seen = await service.get(person(READER), made.id, { limit: 20 });
    expect(seen.routine.allowed).toMatchObject({
      pause: true,
      resume: false,
      delete: false,
    });
    expect([
      await outcome(service.resume(person(READER), made.id)),
      await outcome(service.remove(person(READER), made.id)),
      await outcome(service.resume(person(MAKER), made.id)),
      await outcome(service.resume(person(MANAGER), made.id)),
      await outcome(service.remove(person(MAKER), made.id)),
    ]).toEqual(["FORBIDDEN role", "FORBIDDEN role", "ok", "ok", "ok"]);
    expect(moves).toEqual([
      `${made.id} on`,
      `${made.id} on`,
      `${made.id} deleted`,
    ]);
  });

  test("[보안] its maker from before the agent's managing team changed stops and deletes it but does not turn it on; those who manage it do", async () => {
    const made = routine({
      state: "paused",
      pausedReason: "managing_team_changed",
    });
    const { service, moves, teams, stored } = world(
      [
        startIn(BINDING, MAKER),
        readAgent(MAKER),
        manageAgent(MANAGER),
        resumeAgent(MANAGER),
      ],
      [made],
    );
    const changedAt = "2026-12-14 00:00:00.000001+00";
    teams.set(made.id, {
      changedAt,
      madeForEarlier: true,
      agentDeleted: false,
    });
    stored.set(made.id, changedAt);
    const [shown] = (await service.list(person(MAKER), AGENT)).items;
    expect(shown?.allowed).toMatchObject({
      pause: true,
      resume: false,
      delete: true,
      save_instructions: false,
      edit: false,
    });
    expect([
      await outcome(service.edit(person(MAKER), made.id, editBody(made))),
      await outcome(service.runNow(person(MAKER), made.id)),
    ]).toEqual(["FORBIDDEN role", "FORBIDDEN role"]);
    expect([
      await outcome(service.resume(person(MAKER), made.id)),
      await outcome(
        service.saveInstructions(person(MAKER), made.id, {
          instructions: "sum up",
        }),
      ),
      await outcome(service.pause(person(MAKER), made.id)),
      await outcome(service.resume(person(MANAGER), made.id)),
      await outcome(service.remove(person(MAKER), made.id)),
    ]).toEqual(["FORBIDDEN role", "FORBIDDEN role", "ok", "ok", "ok"]);
    expect(moves).toEqual([
      `${made.id} paused`,
      `${made.id} on`,
      `${made.id} deleted`,
    ]);
  });

  test("[보안] the managing team changing between the judging and the turning on turns nothing on", async () => {
    const made = routine({ state: "paused", pausedReason: "person" });
    const { service, moves, stored } = world([startIn(BINDING, MAKER)], [made]);
    stored.set(made.id, "2026-12-14 00:00:00.000001+00");
    expect(await outcome(service.resume(person(MAKER), made.id))).toBe(
      "REVISION_CONFLICT",
    );
    expect(moves).toEqual([]);
  });

  test("[보안] every change is saved with the rights it was let through by, for the store to judge again", async () => {
    const made = routine({
      kind: "look_around",
      sources: [{ id: crypto.randomUUID(), kind: "past_tasks" }],
    });
    const rules = [readAgent(MAKER), startIn(BINDING, MAKER)];
    const rightsOf = async (
      allowed: string[],
      change: (
        service: ReturnType<typeof world>["service"],
      ) => Promise<unknown>,
      stored = made,
    ) => {
      const { service, rights } = world(allowed, [stored]);
      expect(await outcome(change(service))).toBe("ok");
      return rights;
    };
    const maker = person(MAKER);
    const manager = person(MANAGER);
    const managing = [
      readAgent(MANAGER),
      manageAgent(MANAGER),
      resumeAgent(MANAGER),
    ];
    const paused = { ...made, state: "paused" as const };
    const channels = { add_channel_ids: ["C9"] };
    expect([
      await rightsOf(rules, (service) =>
        service.create(maker, AGENT, {
          idempotencyKey: "k",
          body: createBody(),
        }),
      ),
      await rightsOf(
        rules,
        (service) => service.resume(maker, made.id),
        paused,
      ),
      await rightsOf(
        managing,
        (service) => service.resume(manager, made.id),
        paused,
      ),
      await rightsOf(managing, (service) =>
        service.edit(manager, made.id, editBody(made)),
      ),
      await rightsOf(managing, (service) =>
        service.saveInstructions(manager, made.id, { instructions: "sum" }),
      ),
      await rightsOf(managing, (service) =>
        service.setChannels(manager, made.id, channels),
      ),
      await rightsOf([...rules, pauseAgent(MAKER)], (service) =>
        service.setChannels(maker, made.id, channels),
      ),
      await rightsOf(managing, (service) => service.runNow(manager, made.id)),
      await rightsOf(rules, (service) => service.runNow(maker, made.id)),
    ]).toEqual([
      [["session.submit"]],
      [["session.submit"]],
      [["routine.resume"]],
      [["routine.resume"]],
      [["routine.resume"]],
      [["routine.manage"]],
      [["routine.pause"]],
      [["routine.resume"]],
      [["session.submit"]],
    ]);
  });

  test("[보안] nor does it save an edit or the instructions, or open a run now", async () => {
    const made = routine();
    const { service, saved, ways, stored } = world(
      [manageAgent(MANAGER), readAgent(MANAGER), resumeAgent(MANAGER)],
      [made],
    );
    stored.set(made.id, "2026-12-14 00:00:00.000001+00");
    const caller = person(MANAGER);
    expect([
      await outcome(service.edit(caller, made.id, editBody(made))),
      await outcome(
        service.saveInstructions(caller, made.id, { instructions: "sum" }),
      ),
      await outcome(service.runNow(caller, made.id)),
    ]).toEqual(Array(3).fill("REVISION_CONFLICT"));
    expect([saved, ways]).toEqual([[], []]);
  });

  test("on Slack the maker is the member the press's linked account names: turned on as a start in the channel; a press naming them with no linked account, or a pause, is not the maker's", async () => {
    const made = routine({ state: "paused", pausedReason: "person" });
    const slack = (linked: boolean) => {
      const caller = callerFor(
        {
          kind: "installation",
          id: crypto.randomUUID(),
          owner_id: WORKSPACE,
          workspace_id: WORKSPACE,
          scopes: ["sessions:read", "sessions:write"],
        },
        { kind: "slack", agent_id: AGENT, channel_id: "C1" },
        crypto.randomUUID(),
      );
      return {
        ...caller,
        subject: {
          ...caller.subject,
          actor_user_id: MAKER,
          ...(linked
            ? {
                linked_account: {
                  id: "019a0000-0000-7000-8000-0000000000d1",
                  revision: 1,
                },
              }
            : {}),
        },
      };
    };
    const linked = slack(true);
    const unlinked = slack(false);
    const installs = [linked, unlinked].map((c) =>
      String(c.subject.principal?.id),
    );
    const { service, moves, asked } = world(
      installs.flatMap((id) => [startIn(BINDING, id), readAgent(id)]),
      [made],
    );
    expect(await outcome(service.resume(unlinked, made.id))).toBe(
      "FORBIDDEN role",
    );
    expect(await outcome(service.resume(linked, made.id))).toBe("ok");
    expect(asked).toContain(startIn(BINDING, installs[0] as string));
    expect(moves).toEqual([`${made.id} on`]);
    const on = routine();
    const paused = world(
      installs.map((id) => readAgent(id)),
      [on],
    );
    expect(await outcome(paused.service.pause(linked, on.id))).toBe(
      "FORBIDDEN role",
    );
  });

  test.each([
    ["paused", "person"],
    ["ended", null],
  ] as const)(
    "a %s one-time routine whose time has passed is not turned on again; it stays as it was, with no receipt",
    async (state, pausedReason) => {
      const past = routine({
        state,
        pausedReason,
        schedule: {
          kind: "once",
          date: "2026-12-01" as never,
          time: "10:00" as RoutineLocalTime,
        },
        nextRunAt: null,
      });
      const { service, moves } = world([startIn(BINDING, MAKER)], [past]);
      expect(await outcome(service.resume(person(MAKER), past.id))).toBe(
        "BAD_REQUEST no_run_left",
      );
      expect(moves).toEqual([]);
      expect(past.state).toBe(state);
    },
  );

  const resumes: [
    what: string,
    who: string,
    channelId: string,
    allowed: string[],
    member: Member,
    answer: string,
    asks: number,
  ][] = [
    ...(
      [
        ["member", "ok"],
        ["not_member", "FORBIDDEN not_channel_member"],
        ["unknowable", "FORBIDDEN not_channel_member"],
        ["unconfirmed", "BACKEND_UNAVAILABLE"],
      ] as const
    ).map(([member, answer]): (typeof resumes)[number] => [
      "a manager who did not make it, in its private channel",
      MANAGER,
      "C4",
      [resumeAgent(MANAGER), readAgent(MANAGER)],
      member,
      answer,
      1,
    ]),
    [
      "a manager who did not make it, in its public channel",
      MANAGER,
      "C1",
      [resumeAgent(MANAGER)],
      "not_member",
      "ok",
      0,
    ],
    [
      "its maker who may start work in its public channel",
      MAKER,
      "C1",
      [startIn(BINDING, MAKER)],
      "not_member",
      "ok",
      0,
    ],
    ...(
      [
        ["member", "ok"],
        ["not_member", "FORBIDDEN not_channel_member"],
        ["unknowable", "FORBIDDEN not_channel_member"],
        ["unconfirmed", "BACKEND_UNAVAILABLE"],
      ] as const
    ).map(([member, answer]): (typeof resumes)[number] => [
      "its maker who may start work in its private channel",
      MAKER,
      "C4",
      [startIn(PRIVATE_BINDING, MAKER), readAgent(MAKER)],
      member,
      answer,
      1,
    ]),
    [
      "its maker who lost the right to start there and sees the agent",
      MAKER,
      "C1",
      [readAgent(MAKER)],
      "member",
      "FORBIDDEN role",
      0,
    ],
    [
      "its maker who lost the right to start there and the agent",
      MAKER,
      "C1",
      [],
      "member",
      "NOT_FOUND",
      0,
    ],
    [
      "its maker when no binding is live in its channel",
      MAKER,
      "C-gone",
      [startIn(BINDING, MAKER), readAgent(MAKER)],
      "member",
      "FORBIDDEN role",
      0,
    ],
    [
      "its maker when its channel is now bound to another agent",
      MAKER,
      "C2",
      [startIn(OTHER_BINDING, MAKER), readAgent(MAKER)],
      "member",
      "FORBIDDEN role",
      0,
    ],
    [
      "its maker who also manages it, when no binding is live",
      MAKER,
      "C-gone",
      [resumeAgent(MAKER)],
      "member",
      "ok",
      0,
    ],
    [
      "its maker who also manages it, not in its private channel",
      MAKER,
      "C4",
      [resumeAgent(MAKER), readAgent(MAKER)],
      "not_member",
      "FORBIDDEN not_channel_member",
      1,
    ],
    [
      "someone else who may start work there",
      READER,
      "C1",
      [startIn(BINDING, READER), readAgent(READER)],
      "member",
      "FORBIDDEN role",
      0,
    ],
  ];
  test.each(resumes)(
    "turning on again by %s",
    async (_what, who, channelId, allowed, member, answer, asks) => {
      const made = routine({
        channelId,
        state: "paused",
        pausedReason: "person",
      });
      const at = world(allowed, [made], {}, REACH, member);
      expect(await outcome(at.service.resume(person(who), made.id))).toBe(
        answer,
      );
      expect(at.moves).toEqual(answer === "ok" ? [`${made.id} on`] : []);
      expect(at.memberAsks).toHaveLength(asks);
    },
  );

  test.each([
    ["no binding is live in its channel", false, "C-gone"],
    ["its channel is now bound to another agent", false, "C2"],
    ["a binding of its agent is live in its channel", true, "C1"],
  ])(
    "a manager turning it on again when %s counts its maker as asked: %s",
    async (_what, checked, channelId) => {
      const made = routine({
        channelId,
        state: "paused",
        pausedReason: "person",
        makerChecked: false,
      });
      const at = world([resumeAgent(MANAGER), readAgent(MANAGER)], [made]);
      await at.service.resume(person(MANAGER), made.id);
      expect(at.checks).toEqual([checked]);
    },
  );

  test("its maker who lost the right to start there still deletes it", async () => {
    const made = routine({ state: "paused", pausedReason: "person" });
    const { service, moves } = world([], [made]);
    await service.remove(person(MAKER), made.id);
    expect(moves).toEqual([`${made.id} deleted`]);
  });

  test("a routine of another workspace or a deleted one is not found, and nothing is judged", async () => {
    const elsewhere = routine({ workspaceId: crypto.randomUUID() });
    const gone = routine({ state: "deleted", deletedAt: NOW });
    const { service, asked, moves } = world(
      [manageAgent(MANAGER), readAgent(MANAGER)],
      [elsewhere, gone],
    );
    const tries = [elsewhere.id, gone.id].flatMap((id) => [
      service.get(person(MANAGER), id, { limit: 50 }),
      service.pause(person(MANAGER), id),
      service.resume(person(MANAGER), id),
      service.remove(person(MANAGER), id),
    ]);
    expect(await Promise.all(tries.map(outcome))).toEqual(
      Array(8).fill("NOT_FOUND"),
    );
    expect([asked, moves]).toEqual([[], []]);
  });

  test("a paused routine shows no next run time, though it keeps one; one that is on shows its own", async () => {
    const next = NOW + 3_600_000;
    const paused = routine({
      state: "paused",
      pausedReason: "misses",
      nextRunAt: next,
    });
    const on = routine({ nextRunAt: next });
    const { service } = world(
      [readAgent(READER), startIn(BINDING, READER)],
      [paused, on],
    );
    const shown = async (id: string) =>
      (await service.get(person(READER), id, { limit: 50 })).routine
        .next_run_at;
    expect([await shown(paused.id), await shown(on.id)]).toEqual([
      null,
      new Date(next).toISOString(),
    ]);
    expect(
      (await service.list(person(READER), AGENT)).items.map((r) => [
        r.state,
        r.next_run_at,
      ]),
    ).toEqual([
      ["paused", null],
      ["on", new Date(next).toISOString()],
    ]);
    // Stopping answers the routine as it now is.
    expect((await service.pause(person(READER), on.id)).routine).toMatchObject({
      state: "paused",
      next_run_at: null,
    });
    expect(paused.nextRunAt).toBe(next);
  });
});

describe("editing a routine and running it now", () => {
  const manager = [resumeAgent(MANAGER), readAgent(MANAGER)];
  const works =
    (at: ReturnType<typeof world>, who: string) =>
    (made: ChannelRoutineRecord) => ({
      edit: () => at.service.edit(person(who), made.id, editBody(made)),
      run: () => at.service.runNow(person(who), made.id),
    });

  test.each([
    ["its manager", MANAGER, "C1", manager, "member", "ok"],
    [
      "its maker",
      MAKER,
      "C1",
      [startIn(BINDING, MAKER), readAgent(MAKER)],
      "member",
      "ok",
    ],
    [
      "its maker in its private channel",
      MAKER,
      "C4",
      [startIn(PRIVATE_BINDING, MAKER), readAgent(MAKER)],
      "member",
      "ok",
    ],
    [
      "a manager out of its private channel",
      MANAGER,
      "C4",
      manager,
      "not_member",
      "FORBIDDEN not_channel_member",
    ],
    [
      "a manager Slack says nothing of",
      MANAGER,
      "C4",
      manager,
      "unconfirmed",
      "BACKEND_UNAVAILABLE",
    ],
    [
      "another who may start work there",
      READER,
      "C1",
      [startIn(BINDING, READER), readAgent(READER)],
      "member",
      "FORBIDDEN role",
    ],
    [
      "someone who cannot see the agent",
      OUTSIDER,
      "C1",
      [],
      "member",
      "NOT_FOUND",
    ],
  ] as const)(
    "%s: both are answered alike, and a refusal does neither",
    async (_what, who, channelId, allowed, member, answer) => {
      const made = routine({ channelId });
      const at = world(allowed, [made], {}, REACH, member);
      const { edit, run } = works(at, who)(made);
      expect([await outcome(edit()), await outcome(run())]).toEqual([
        answer,
        answer,
      ]);
      const done = answer === "ok" ? 1 : 0;
      expect([at.saved.length, at.ways.length]).toEqual([done, done]);
    },
  );

  test("a new schedule moves the next time, and the same one leaves it, on or paused; the paused one stays paused", async () => {
    const kept = NOW + 5 * 60_000;
    for (const state of ["on", "paused"] as const) {
      const made = routine({ state, nextRunAt: kept });
      const { service, saved } = world(manager, [made]);
      const save = (changed: Partial<EditRoutineRequest>) =>
        service.edit(person(MANAGER), made.id, editBody(made, changed));
      const same = await save({ name: "  weekly   report " });
      const moved = await save({
        schedule: { kind: "daily", time: "11:00" },
        time_zone: "UTC",
      });
      expect(saved).toEqual([
        {
          operation: "edit_routine",
          name: "weekly report",
          instructions: made.instructions,
          revision: 0,
        },
        expect.objectContaining({
          times: {
            schedule: daily("11:00"),
            timeZone: "UTC" as RoutineTimeZone,
            nextRunAt: Date.UTC(2026, 11, 14, 11),
          },
        }),
      ]);
      expect([same.routine.revision, moved.routine.state]).toEqual([1, state]);
      expect(moved.routine.next_run_at).toBe(
        state === "on" ? "2026-12-14T11:00:00.000Z" : null,
      );
    }
  });

  test("a schedule that cannot run is refused as when one is made, and nothing is saved", async () => {
    const made = routine();
    const { service, saved } = world(manager, [made]);
    const tried = [];
    for (const changed of [
      { time_zone: "Mars/Olympus" },
      { schedule: { kind: "once", date: "2026-02-30", time: "10:00" } },
      { schedule: { kind: "once", date: "2026-12-01", time: "10:00" } },
    ] as Partial<EditRoutineRequest>[]) {
      tried.push(
        await outcome(
          service.edit(person(MANAGER), made.id, editBody(made, changed)),
        ),
      );
    }
    expect(tried).toEqual([
      "BAD_REQUEST bad_time_zone",
      "BAD_REQUEST bad_date",
      "BAD_REQUEST no_run_left",
    ]);
    expect(saved).toEqual([]);
  });

  test("a save over another since it was read is refused, whether of everything or of the instructions", async () => {
    const made = routine({ revision: 4 });
    const { service, saved } = world(manager, [made]);
    const caller = person(MANAGER);
    const stale = { revision: 3 };
    expect([
      await outcome(service.edit(caller, made.id, editBody(made, stale))),
      await outcome(
        service.saveInstructions(caller, made.id, {
          instructions: "sum",
          ...stale,
        }),
      ),
    ]).toEqual(Array(2).fill("REVISION_CONFLICT routine_changed"));
    expect(saved).toEqual([]);
  });

  test("its maker who may still start work there but no longer sees the agent does neither, nor saves its instructions", async () => {
    const made = routine();
    const at = world([startIn(BINDING, MAKER)], [made]);
    const { edit, run } = works(at, MAKER)(made);
    expect([
      await outcome(edit()),
      await outcome(run()),
      await outcome(
        at.service.saveInstructions(person(MAKER), made.id, {
          instructions: "sum",
        }),
      ),
    ]).toEqual(Array(3).fill("NOT_FOUND"));
    expect([at.saved, at.ways]).toEqual([[], []]);
  });

  test("an ended one-time routine is neither edited nor run", async () => {
    const made = routine({ state: "ended", nextRunAt: null });
    const at = world(manager, [made]);
    const { edit, run } = works(at, MANAGER)(made);
    expect([await outcome(edit()), await outcome(run())]).toEqual(
      Array(2).fill("BAD_REQUEST no_run_left"),
    );
    expect([at.saved, at.ways]).toEqual([[], []]);
  });

  test.each([
    "guest_instructions",
    "writer_unconfirmed",
    "agent_stopped",
    "no_agent_admin",
    "place_unreachable",
    "thread_work_stopped",
    "budget_refused",
    "budget_zero",
    "provider_refused",
    "channel_shared",
    "sharing_unconfirmed",
  ] as const)(
    "a run now is refused for what stops a scheduled one: %s",
    async (block) => {
      const made = routine();
      const { service, judged, ways } = world(manager, [made]);
      judged.block = block;
      expect(await outcome(service.runNow(person(MANAGER), made.id))).toBe(
        `AGENT_NOT_RUNNABLE ${apiName(block)}`,
      );
      expect(ways).toEqual([{ block }]);
    },
  );

  test("a run now in a thread Slack no longer has is refused; one Slack could not be asked about opens", async () => {
    const gone = routine({ threadTs: "1.1" });
    const silent = routine({ threadTs: "2.2" });
    const { service } = world(manager, [gone, silent], {
      "C1/2.2": "unavailable",
    });
    expect([
      await outcome(service.runNow(person(MANAGER), gone.id)),
      await outcome(service.runNow(person(MANAGER), silent.id)),
    ]).toEqual(["AGENT_NOT_RUNNABLE place_unreachable", "ok"]);
  });

  test("a look-around run now opens whatever its places say, keeping what they said; one that cannot be read refuses it", async () => {
    const made = routine({
      kind: "look_around",
      sources: [{ id: "s-code", kind: "code", repositoryId: REPO }],
    });
    const { service, judged, ways } = world(manager, [made]);
    judged.watched = [
      { sourceId: "s-code", kind: "code", mark: "abc" },
    ] as typeof judged.watched;
    expect(await outcome(service.runNow(person(MANAGER), made.id))).toBe("ok");
    judged.watched = { unreadable: ["s-code"] };
    expect(await outcome(service.runNow(person(MANAGER), made.id))).toBe(
      "AGENT_NOT_RUNNABLE source_unreadable",
    );
    expect(ways).toEqual([
      {
        block: null,
        // The routine's own beside its places': the next one at its time does
        // not look again for a run that already did.
        marks: [
          { sourceId: "s-code", mark: "abc" },
          { sourceId: "routine", mark: lookAroundRoutineMark(made).mark },
        ],
      },
      { block: "source_unreadable" },
    ]);
  });

  test("a look-around with no place chosen yet is not run now, and says so", async () => {
    const made = routine({ kind: "look_around", sources: [] });
    const { service, ways } = world(manager, [made]);
    expect(await outcome(service.runNow(person(MANAGER), made.id))).toBe(
      "AGENT_NOT_RUNNABLE no_sources",
    );
    expect(ways).toEqual([{ block: "no_sources" }]);
  });
});

describe("what the list and the detail say the caller may do", () => {
  const callers = [
    { who: "its maker", id: MAKER },
    { who: "a manager", id: MANAGER },
    { who: "someone who only starts work in its channel", id: READER },
    { who: "someone who only reads the agent", id: OUTSIDER },
    { who: "someone with nothing", id: crypto.randomUUID() },
  ];
  const rules = [
    startIn(BINDING, READER),
    startIn(BINDING, MAKER),
    manageAgent(MANAGER),
    pauseAgent(MANAGER),
    resumeAgent(MANAGER),
    readAgent(MAKER),
    readAgent(MANAGER),
    readAgent(READER),
    readAgent(OUTSIDER),
  ];

  test.each(callers.slice(0, 4))(
    "$who: the same answers the server gives to stopping, turning on again, deleting and saving the instructions",
    async ({ id }) => {
      const made = routine();
      const { service } = world(rules, [made]);
      const caller = person(id);
      const said = (await service.get(caller, made.id, { limit: 50 })).routine
        .allowed;
      const tried = {
        pause: (await outcome(service.pause(caller, made.id))) === "ok",
        resume: (await outcome(service.resume(caller, made.id))) === "ok",
        delete: (await outcome(service.remove(caller, made.id))) === "ok",
        save_instructions:
          (await outcome(
            service.saveInstructions(caller, made.id, { instructions: "sum" }),
          )) === "ok",
        edit: (await outcome(service.runNow(caller, made.id))) === "ok",
      };
      expect(await outcome(service.edit(caller, made.id, editBody(made)))).toBe(
        tried.edit ? "ok" : "FORBIDDEN role",
      );
      expect(said).toEqual(tried);
      const listed = (await service.list(caller, AGENT)).items[0]?.allowed;
      expect(listed).toEqual(tried);
    },
  );

  test("the five callers get these answers, spelled out", async () => {
    const made = routine();
    const { service } = world(rules, [made]);
    const answers = [];
    for (const { id } of callers) {
      answers.push(
        (
          await service
            .get(person(id), made.id, { limit: 50 })
            .catch(() => null)
        )?.routine.allowed ?? null,
      );
    }
    const all = {
      pause: true,
      resume: true,
      delete: true,
      save_instructions: true,
      edit: true,
    };
    const none = {
      pause: false,
      resume: false,
      delete: false,
      save_instructions: false,
      edit: false,
    };
    expect(answers).toEqual([all, all, { ...none, pause: true }, none, null]);
  });

  test("an ended routine offers only deleting, to the same callers", async () => {
    const made = routine({ state: "ended" });
    const { service } = world(rules, [made]);
    const answers = [];
    for (const id of [MANAGER, READER]) {
      const detail = await service.get(person(id), made.id, { limit: 50 });
      answers.push(detail.routine.allowed);
    }
    const none = {
      pause: false,
      resume: false,
      save_instructions: false,
      edit: false,
    };
    expect(answers).toEqual([
      { ...none, delete: true },
      { ...none, delete: false },
    ]);
  });

  test("a routine that is on says while the agent's budget takes none of its runs, after what a member has to save", async () => {
    const made = [
      routine(),
      routine({ state: "paused" }),
      routine({ state: "ended" }),
      routine(),
    ];
    const { service, holds, budget } = world(rules, made);
    holds.set(made[3]?.id ?? "", "writer_unconfirmed");
    const caller = person(MANAGER);
    const said = async () =>
      (await service.list(caller, AGENT)).items.map((r) => r.held_reason);
    const held = (
      reason: "budget_refused" | "budget_zero" | null,
    ): Awaited<ReturnType<typeof said>> => [
      reason,
      null,
      null,
      "writer_unconfirmed",
    ];
    expect(await said()).toEqual(held(null));
    budget.stopped = true;
    expect(await said()).toEqual(held("budget_refused"));
    expect(
      (await service.get(caller, made[0]?.id ?? "", { limit: 50 })).routine
        .held_reason,
    ).toBe("budget_refused");
    budget.limit = 0;
    expect(await said()).toEqual(held("budget_zero"));
  });

  test("a held routine says why in the list and the detail until its instructions are saved; an ended one says nothing", async () => {
    const made = routine();
    const ended = routine({ state: "ended" });
    const { service, holds, saves } = world(rules, [made, ended]);
    holds.set(made.id, "writer_unconfirmed");
    holds.set(ended.id, "writer_unconfirmed");
    const caller = person(MANAGER);
    const said = async () =>
      (await service.list(caller, AGENT)).items.map((r) => r.held_reason);
    expect(await said()).toEqual(["writer_unconfirmed", null]);
    expect(
      (await service.get(caller, made.id, { limit: 50 })).routine.held_reason,
    ).toBe("writer_unconfirmed");
    const saved = await service.saveInstructions(caller, made.id, {
      instructions: made.instructions,
    });
    expect(saved.routine.held_reason).toBeNull();
    expect(saves).toEqual([`${made.id} ${MANAGER} ${made.instructions}`]);
    expect(await said()).toEqual([null, null]);
    expect(
      await outcome(
        service.saveInstructions(caller, ended.id, { instructions: "x" }),
      ),
    ).not.toBe("ok");
    expect(saves).toHaveLength(1);
  });

  const starts = (id: string) => startIn(id, MAKER);
  test.each([
    [
      "a maker who may not start work there",
      MAKER,
      "C1",
      [],
      "member",
      false,
      0,
    ],
    [
      "a maker who may, in a public channel",
      MAKER,
      "C1",
      [starts(BINDING)],
      "not_member",
      true,
      0,
    ],
    [
      "a maker who may, in it",
      MAKER,
      "C4",
      [starts(PRIVATE_BINDING)],
      "member",
      true,
      1,
    ],
    [
      "a maker who may, out of it",
      MAKER,
      "C4",
      [starts(PRIVATE_BINDING)],
      "not_member",
      false,
      1,
    ],
    [
      "a maker who may, no list kept",
      MAKER,
      "C4",
      [starts(PRIVATE_BINDING)],
      "pending",
      true,
      1,
    ],
    [
      "a maker who may, Slack silent",
      MAKER,
      "C4",
      [starts(PRIVATE_BINDING)],
      "unconfirmed",
      true,
      1,
    ],
    [
      "a manager, in a public channel",
      MANAGER,
      "C1",
      [],
      "not_member",
      true,
      0,
    ],
    ["a manager in the private channel", MANAGER, "C4", [], "member", true, 1],
    [
      "a manager out of the private channel",
      MANAGER,
      "C4",
      [],
      "not_member",
      false,
      1,
    ],
  ] as const)(
    "%s: turning on again and editing are offered from the kept member list alone",
    async (_what, who, channelId, allowed, member, resume, asks) => {
      const made = routine({ channelId });
      const { service, memberAsks } = world(
        [
          readAgent(who),
          manageAgent(MANAGER),
          pauseAgent(MANAGER),
          resumeAgent(MANAGER),
          ...allowed,
        ],
        [made],
        {},
        REACH,
        member,
      );
      const detail = await service.get(person(who), made.id, { limit: 50 });
      expect(detail.routine.allowed).toEqual({
        pause: true,
        resume,
        delete: true,
        save_instructions: resume,
        edit: resume,
        ...(!resume && asks === 1
          ? { outside_channel: ["resume", "edit"] }
          : {}),
      });
      expect(memberAsks).toEqual(Array(asks).fill(`cached C4 ${who}`));
    },
  );

  test("a channel no binding is live in does not let a start there stop it", async () => {
    const made = routine({ channelId: "C-gone" });
    const { service } = world(rules, [made]);
    const detail = await service.get(person(READER), made.id, { limit: 50 });
    expect(detail.routine.allowed).toEqual({
      pause: false,
      resume: false,
      delete: false,
      save_instructions: false,
      edit: false,
    });
  });

  test("two channels of one install are judged apart: each routine in the list says what pausing it does", async () => {
    // READER may start work in C1 but not in C3, both on the same install.
    const inC1 = routine({ channelId: "C1" });
    const inC3 = routine({ channelId: "C3" });
    const { service } = world(rules, [inC1, inC3]);
    const caller = person(READER);
    const said = (await service.list(caller, AGENT)).items.map(
      (item) => item.allowed?.pause,
    );
    const tried = [
      (await outcome(service.pause(caller, inC1.id))) === "ok",
      (await outcome(service.pause(caller, inC3.id))) === "ok",
    ];
    expect(tried).toEqual([true, false]);
    expect(said).toEqual(tried);
  });
});

describe("a routine's runs", () => {
  const run = (over: Partial<RoutineRunRead>): RoutineRunRead => ({
    id: crypto.randomUUID(),
    routineId: crypto.randomUUID(),
    scheduledAt: NOW,
    manual: false,
    state: "ended",
    reason: null,
    missedCount: 0,
    noticeTs: null,
    sessionId: null,
    turnSequence: null,
    sessionTokensAtStart: null,
    sessionTokensAtEnd: null,
    sessionTokensNow: null,
    costUsd: null,
    pausedForTokens: false,
    pausedForInput: false,
    unansweredCalls: 0,
    answerNotSaved: false,
    proposals: {
      open: 0,
      started: 0,
      expired: 0,
      withdrawn: 0,
      unposted: 0,
      unposted_channel_shared: 0,
      unposted_sharing_unconfirmed: 0,
      unposted_refused: 0,
      unread: 0,
    },
    channels: [],
    placeReads: null,
    underWay: null,
    endedAt: NOW,
    ...over,
  });

  test("a look-around routine says how each run's proposals stand, and its month from the first by its own clock; a task routine says neither", async () => {
    const watching = routine({
      kind: "look_around",
      sources: [{ id: crypto.randomUUID(), kind: "past_tasks" }],
    });
    const task = routine();
    const { service, runs, summedSince } = world(
      [readAgent(READER)],
      [watching, task],
    );
    const proposals = {
      open: 1,
      started: 2,
      expired: 3,
      withdrawn: 4,
      unposted: 5,
      unposted_channel_shared: 2,
      unposted_sharing_unconfirmed: 1,
      unposted_refused: 1,
      unread: 2,
    };
    runs.push(run({ proposals }));
    const read = (id: string) => service.get(person(READER), id, { limit: 20 });
    const seen = await read(watching.id);
    expect(seen.runs.map((r) => r.proposals)).toEqual([proposals]);
    expect(seen.this_month).toMatchObject({
      team_since: new Date(NOW).toISOString(),
      runs: 9,
      proposals: 3,
      started: 1,
    });
    // December 1st, 00:00 in Seoul.
    expect(summedSince).toEqual(["2026-11-30T15:00:00.000Z"]);
    const plain = await read(task.id);
    expect(plain.runs.map((r) => r.proposals)).toEqual([null]);
    expect(plain.this_month).toBeNull();
  });

  test("[보안] a run says how each channel it watched was read, to all but a guest", async () => {
    const watching = routine({ kind: "look_around", sources: [] });
    const { service, runs, authorization } = world(
      [readAgent(READER)],
      [watching],
    );
    const channel = { name: null, reason: null, posts: 0 };
    const channels: RoutineRunRead["channels"] = [
      { ...channel, channelId: "C1", name: "a", state: "read", posts: 3 },
      { ...channel, channelId: "C2", state: "skipped", reason: "channel_off" },
      { ...channel, channelId: "C3", state: "turn_queued" },
    ];
    runs.push(
      run({ channels, state: "open", endedAt: null }),
      run({ channels, state: "failed", reason: "error" as never }),
    );
    const said = async () =>
      (await service.get(person(READER), watching.id, { limit: 20 })).runs.map(
        (each) =>
          each.channels?.map(({ state, reason }) => `${state} ${reason}`),
      );
    const told = ["read null", "skipped channel_off"];
    expect(await said()).toEqual([
      [...told, "waiting null"],
      [...told, "skipped unavailable"],
    ]);
    authorization.conversationViewerOf = async () => ({
      userId: READER,
      agentIds: [AGENT],
      presentIn: [],
      guest: { dms: true, publicIn: ["C1", "C2", "C3"] },
    });
    expect(await said()).toEqual([undefined, undefined]);
  });

  test("[보안] why a run did not read a place is for members; a guest, or someone not confirmed, hears only of a place they may name", async () => {
    const watching = routine({ kind: "look_around", sources: [] });
    const { service, runs, authorization } = world(
      [readAgent(READER)],
      [watching],
    );
    const place = (kind: LookAroundPlaceRead["kind"]): LookAroundPlaceRead => ({
      sourceId: crypto.randomUUID(),
      kind,
      name: "",
      unread: "refused",
      unreadRuns: 1,
      notReadRuns: 0,
      told: null,
    });
    const issues = place("issues");
    const others = [place("connector"), place("channel")];
    runs.push(run({ placeReads: [issues, ...others] }));
    const said = async (caller = person(READER)) =>
      (await service.get(caller, watching.id, { limit: 20 })).runs[0]
        ?.unread_places;
    const viewer = { agentIds: [AGENT], presentIn: [] };
    authorization.conversationViewerOf = async () => ({
      ...viewer,
      userId: READER,
    });
    expect(await said()).toEqual(
      [issues, ...others].map(({ sourceId }) => ({
        source_id: sourceId,
        reason: "refused",
      })),
    );
    authorization.conversationViewerOf = async () => ({
      ...viewer,
      userId: READER,
      guest: { dms: true, publicIn: ["C1"] },
    });
    expect(await said()).toEqual([{ source_id: issues.sourceId }]);
    authorization.conversationViewerOf = async () => ({
      ...viewer,
      userId: null,
    });
    expect(await said()).toEqual([{ source_id: issues.sourceId }]);
    // A key is told what its maker is.
    const key = callerFor(
      {
        kind: "api_key",
        id: READER,
        owner_id: WORKSPACE,
        workspace_id: WORKSPACE,
        scopes: [...scopesForRole("member")],
      },
      { kind: "api" },
      crypto.randomUUID(),
    );
    expect(await said(key)).toHaveLength(3);
    authorization.privateChannelsOf = async () => ({
      conversationIds: [],
      pending: false,
      guest: { dms: true, publicIn: ["C1"] },
    });
    expect(await said(key)).toEqual([{ source_id: issues.sourceId }]);
  });

  test("[보안] someone not confirmed is given no channel by any part of the answer, as a guest is", async () => {
    const watching = routine({
      kind: "look_around",
      sources: [
        { id: crypto.randomUUID(), kind: "channel", channelId: "C0OTHER" },
      ],
    });
    const { service, runs, authorization, named } = world(
      [readAgent(READER)],
      [watching],
    );
    named.add("C0OTHER");
    runs.push(
      run({
        channels: [
          {
            channelId: "C0OTHER",
            name: "other-team",
            posts: 0,
            state: "read",
            reason: null,
          },
        ],
      }),
    );
    const shown = async () =>
      JSON.stringify(
        await service.get(person(READER), watching.id, { limit: 20 }),
      );
    expect(await shown()).toContain("C0OTHER");
    const viewer = { agentIds: [AGENT], presentIn: [] };
    for (const seen of [
      { userId: null },
      { userId: READER, guest: { dms: true, publicIn: ["C1"] } },
    ]) {
      authorization.conversationViewerOf = async () => ({ ...viewer, ...seen });
      expect(await shown()).not.toMatch(/C0OTHER|other-team/);
    }
  });

  test("[보안] an open pull request no session made goes to who is told of the routine's channel and to an owner signed in; a session's is as the store judged it", async () => {
    const made = routine({ updatesRepositoryId: REPO, channelId: "C4" });
    const owner = `workspace.manage workspace ${WORKSPACE} ${MANAGER}`;
    const { service, runs, named } = world(
      [readAgent(READER), readAgent(MANAGER), owner],
      [made],
    );
    const pullRequest = { number: 7, url: "https://example.invalid/pull/7" };
    const by = "pull_request" as const;
    runs.push(
      run({ underWay: { by, ofSession: false, pullRequest } }),
      run({ underWay: { by, ofSession: true, pullRequest } }),
    );
    const told = async (caller: Caller) =>
      (await service.get(caller, made.id, { limit: 20 })).runs.map(
        ({ update_under_way }) => update_under_way,
      );
    const whole = { by, pull_request: pullRequest };
    expect(await told(person(READER))).toEqual([
      { by, pull_request: null },
      whole,
    ]);
    expect(await told(person(MANAGER))).toEqual([whole, whole]);
    const key = callerFor(
      {
        kind: "api_key",
        id: MANAGER,
        owner_id: WORKSPACE,
        workspace_id: WORKSPACE,
        scopes: [...scopesForRole("owner")],
      },
      { kind: "api" },
      crypto.randomUUID(),
    );
    expect(await told(key)).toEqual([{ by, pull_request: null }, whole]);
    named.add("C4");
    expect(await told(person(READER))).toEqual([whole, whole]);
  });

  test("[보안] a run's channels are named as the reader may see them now, each asked once; what was kept stays as it was", async () => {
    const watching = routine({ kind: "look_around", sources: [] });
    const { service, runs, named, nameAsks, authorization } = world(
      [readAgent(READER)],
      [watching],
    );
    const channel = { state: "read", reason: null, posts: 1 } as const;
    const channels: RoutineRunRead["channels"] = [
      { ...channel, channelId: "C1", name: "open" },
      { ...channel, channelId: "C4", name: "kept-name" },
      { ...channel, channelId: "C5", name: null },
    ];
    runs.push(run({ channels }), run({ channels }));
    const said = async () =>
      (await service.get(person(READER), watching.id, { limit: 20 })).runs.map(
        (each) =>
          each.channels?.map(({ channel_id, name, is_private }) => [
            channel_id,
            name,
            is_private,
          ]),
      );
    named.add("C1");
    const withheld = [
      ["C1", "open", undefined],
      [null, null, true],
      [null, null, true],
    ];
    expect(await said()).toEqual([withheld, withheld]);
    expect(nameAsks[0]).toBe(`${READER} ${AGENT} C1,C4,C5`);
    named.add("C4").add("C5");
    expect((await said())[0]?.slice(1)).toEqual([
      ["C4", "kept-name", undefined],
      ["C5", null, undefined],
    ]);
    // A guest is told of none but where it posts, so no other is asked about.
    nameAsks.length = 0;
    authorization.conversationViewerOf = async () => ({
      userId: READER,
      agentIds: [AGENT],
      presentIn: [],
      guest: { dms: true, publicIn: ["C1"] },
    });
    expect(await said()).toEqual([undefined, undefined]);
    expect(new Set(nameAsks)).toEqual(new Set([`${READER} ${AGENT} C1`]));
  });

  test("what the month cost is said to those who read the agent's usage alone", async () => {
    const watching = routine({
      kind: "look_around",
      sources: [{ id: crypto.randomUUID(), kind: "past_tasks" }],
    });
    const { service } = world(
      [
        readAgent(READER),
        readAgent(MANAGER),
        `usage.agent_read agent ${AGENT} ${MANAGER}`,
      ],
      [watching],
    );
    const costFor = async (who: string) =>
      (await service.get(person(who), watching.id, { limit: 20 })).this_month
        ?.cost_usd;
    expect([await costFor(READER), await costFor(MANAGER)]).toEqual([
      null,
      "0.42",
    ]);
  });

  test("each run says the tokens it used and the server_down row its missed count", async () => {
    const made = routine();
    const { service, runs } = world([readAgent(READER)], [made]);
    runs.push(
      run({
        state: "open",
        sessionTokensAtStart: 100,
        sessionTokensNow: 250,
        pausedForTokens: true,
        endedAt: null,
      }),
      run({ sessionTokensAtStart: 100, sessionTokensAtEnd: 400 }),
      run({ state: "skipped", reason: "server_down", missedCount: 3 }),
    );
    const detail = await service.get(person(READER), made.id, { limit: 50 });
    expect(
      detail.runs.map((r) => [
        r.state,
        r.reason,
        r.missed_count,
        r.tokens_used,
        r.paused_for_tokens,
      ]),
    ).toEqual([
      ["open", null, 0, 150, true],
      ["ended", null, 0, 300, false],
      ["skipped", "server_down", 3, null, false],
    ]);
  });

  test("a run paused for an unanswered request, a run skipped behind one, and one whose answer was not saved say so; no run is blocked for GitHub", async () => {
    const made = routine();
    const { service, runs } = world([readAgent(READER)], [made]);
    runs.push(
      run({ state: "open", pausedForInput: true, endedAt: null }),
      run({
        state: "skipped",
        reason: "previous_run_open",
        pausedForInput: true,
      }),
      run({ answerNotSaved: true }),
    );
    const detail = await service.get(person(READER), made.id, { limit: 50 });
    expect(
      detail.runs.map((r) => [r.state, r.reason, r.paused_for_input]),
    ).toEqual([
      ["open", null, true],
      ["skipped", "previous_run_open", true],
      ["ended", null, false],
    ]);
    expect(detail.runs.map((r) => r.answer_not_saved)).toEqual([
      false,
      false,
      true,
    ]);
    expect(detail.runs.map((r) => r.github_write_blocked_at)).toEqual([
      null,
      null,
      null,
    ]);
  });
});
