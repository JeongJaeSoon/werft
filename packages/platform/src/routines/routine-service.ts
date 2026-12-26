import type {
  CreateRoutineRequest,
  DeleteRoutineResponse,
  GetRoutineQuery,
  ListRoutinesResponse,
  LookAroundSource,
  PreviewRoutineRequest,
  Routine,
  RoutineAllowed,
  RoutineChannelRefusal,
  RoutineCounts,
  RoutineDetail,
  RoutineReceiptResponse,
  RoutineRun,
  RoutineSchedule,
  RoutineScheduleInput,
  RoutineTimeZone,
  SaveRoutineInstructionsRequest,
  SetRoutineChannelsRequest,
  SetRoutineChannelsResponse,
} from "@werft-ai/contracts";
import {
  normalizeSessionTitle,
  storedAgentGitHubSettingsSchema,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  conversationViewerFor,
  NOT_FOUND,
  requirePermitted,
  SessionServiceError,
  unlessUnseen,
  wouldAllow,
} from "../access-control/index.ts";
import type { AgentWorkspaceMcpStore } from "../extensions/ports/agent-workspace-mcp-store.ts";
import type { AgentGitHubStore } from "../github/ports/agent-github-store.ts";
import { payloadHash } from "../payload-hash.ts";
import { viewerFor } from "../sessions/index.ts";
import type { ChannelSharingNow, WatchedChannel } from "../surface/index.ts";
import type { ChannelMemberCheckable } from "../surface/ports/channel-member-checkable.ts";
import type {
  SurfaceBindingLookup,
  SurfaceBindingRecord,
} from "../surface/ports/surface-binding-store.ts";
import { watchedChannels } from "./look-around-channels.ts";
import type { LookAroundPlaceRead } from "./ports/look-around-read-store.ts";
import type {
  RoutineRecord,
  RoutineRunRead,
  RoutineStore,
  RoutineTurnOn,
} from "./ports/routine-store.ts";
import {
  nextRunAt,
  readRoutineSchedule,
  routineCounts,
} from "./routine-schedule.ts";
import { runTokensUsed } from "./routine-stop.ts";
import { instantOf, localDateTimeAt } from "./zoned-time.ts";

const badRequest = (reason: string, message: string) =>
  new SessionServiceError("BAD_REQUEST", message, undefined, {
    reason_code: reason,
  });

/** The person behind a signed-in caller; null for a key or anyone else. */
const personOf = (caller: Caller): string | null =>
  caller.subject.principal?.kind === "user"
    ? (caller.actor?.userId ?? null)
    : null;

/**
 * Who turns a routine on again: the signed-in person, or on Slack the member
 * the press's linked account named, whom the policy reads again on each
 * decision it makes for the press.
 */
const resumerOf = (caller: Caller): string | null =>
  personOf(caller) ??
  (caller.subject.surface.kind === "slack" &&
  caller.subject.principal?.kind === "installation" &&
  caller.subject.linked_account !== undefined
    ? (caller.subject.actor_user_id ?? null)
    : null);

function scheduleOf(
  input: RoutineScheduleInput,
  rawTimeZone: string,
): { schedule: RoutineSchedule; timeZone: RoutineTimeZone } {
  const read = readRoutineSchedule(input, rawTimeZone);
  if (!("problem" in read)) return read;
  switch (read.problem) {
    case "bad_time_zone":
      throw badRequest(read.problem, "The time zone is not one known here");
    case "bad_date":
      throw badRequest(read.problem, "The date is not a day of the calendar");
    default:
      throw badRequest(read.problem, "The schedule can never run as written");
  }
}

const iso = (ms: number) => new Date(ms).toISOString();

const sourceView = (
  source: LookAroundSource,
): NonNullable<Routine["sources"]>[number] => {
  switch (source.kind) {
    case "code":
    case "issues":
    case "ci":
      return {
        id: source.id,
        kind: source.kind,
        repository_id: source.repositoryId,
      };
    case "connector":
      return { id: source.id, kind: source.kind, server_id: source.serverId };
    case "past_tasks":
      return { id: source.id, kind: source.kind };
    case "channel":
      return { id: source.id, kind: source.kind, channel_id: source.channelId };
  }
};

/**
 * Whether the thread a routine is made in starts with a message of its
 * channel, as Slack answers the agent's app now. Slack takes a reply to a
 * thread it does not have without a refusal, so a run there would end quietly.
 */
export type RoutineThreadFinder = {
  find(input: {
    workspaceId: string;
    agentId: string;
    channelId: string;
    threadTs: string;
  }): Promise<
    // `retryAfterSeconds`: Slack rate limited the ask and said how long to wait.
    "found" | "not_found" | "unavailable" | { retryAfterSeconds: number }
  >;
};

/** A run over before a channel was read left it unread. */
const runChannels = ({
  state,
  channels,
}: Pick<RoutineRunRead, "state" | "channels">): NonNullable<
  RoutineDetail["runs"][number]["channels"]
> =>
  channels.map((channel) => ({
    channel_id: channel.channelId,
    // One that turned private is not named to people who are not in it.
    name: channel.reason === "private_channel" ? null : channel.name,
    posts: channel.posts,
    ...(channel.state === "read"
      ? { state: channel.state, reason: null }
      : channel.state === "skipped" || state !== "open"
        ? { state: "skipped", reason: channel.reason ?? "unavailable" }
        : { state: "waiting", reason: null }),
  }));

/** What was judged was judged for a team that manages the agent no more. */
const TEAM_CHANGED = () =>
  new SessionServiceError(
    "REVISION_CONFLICT",
    "The agent's managing team changed meanwhile; try again",
  );

/**
 * `readable`: the caller may read the agent; a start-only caller gets no
 * instructions or places. `guest`: a Slack guest, who is not told of the
 * channels among its places.
 */
function routineView(
  routine: RoutineRecord,
  { readable, guest }: { readable: boolean; guest: boolean },
): Routine {
  if (routine.state === "deleted") throw NOT_FOUND();
  return {
    id: routine.id,
    agent_id: routine.agentId,
    name: routine.name,
    instructions: readable ? routine.instructions : null,
    schedule: routine.schedule as Routine["schedule"],
    time_zone: routine.timeZone,
    channel_id: routine.channelId,
    thread_ts: routine.threadTs,
    run_token_max: routine.runTokenMax,
    kind: routine.kind,
    sources:
      readable && routine.sources !== null
        ? routine.sources
            .filter((source) => !guest || source.kind !== "channel")
            .map(sourceView)
        : null,
    state: routine.state,
    paused_reason: routine.pausedReason,
    // A paused routine keeps its next time for resuming, but will not run then.
    next_run_at:
      routine.state === "paused" || routine.nextRunAt === null
        ? null
        : iso(routine.nextRunAt),
    consecutive_misses: routine.consecutiveMisses,
    created_by_user_id: routine.createdByUserId,
    created_at: iso(routine.createdAt),
  };
}

/**
 * Routines from the console. Making one is for those inside its agent who may
 * start work in its channel; stopping one is also for those with
 * `routine.manage` on its agent and the person who made it, who need no
 * channel; turning one on again is for those with `routine.manage` and for its
 * maker while they may still make one in its channel; deleting it is for those with `routine.manage` and its maker.
 * In a private channel only one who is in it makes one, or turns their own on
 * again. Its runs go on when its maker leaves. Reading,
 * instructions included, is for whoever sees the agent. A look-around
 * routine is made only by whoever also sees the agent, and watches only what
 * the agent may read when it is made: a repository its GitHub settings turn
 * on, a workspace MCP server it has on.
 */
export function createRoutineService(deps: {
  authorization: AuthorizationPolicy;
  store: RoutineStore;
  bindings: Pick<SurfaceBindingLookup, "findBinding" | "findLiveSlackChannel">;
  github: Pick<AgentGitHubStore, "enabled" | "settings">;
  workspaceMcp: Pick<AgentWorkspaceMcpStore, "list">;
  threads: RoutineThreadFinder;
  members: Pick<
    ChannelMemberCheckable,
    "answerMembership" | "cachedMembership"
  >;
  /** Asked for a look-around routine alone. */
  sharingOf: ChannelSharingNow;
  /** Gets the agent into a channel to watch; else why it is not taken. */
  watchChannel(
    caller: Caller,
    channel: WatchedChannel,
  ): Promise<RoutineChannelRefusal | null>;
  now?: () => number;
}) {
  const { authorization, store, bindings, github, workspaceMcp } = deps;
  const now = deps.now ?? Date.now;

  const manages = (caller: Caller, agentId: string) =>
    wouldAllow(authorization, caller, "routine.manage", {
      kind: "agent",
      id: agentId,
    });

  const viewFor = async (caller: Caller, agentId: string) => {
    const readable = await wouldAllow(authorization, caller, "agent.read", {
      kind: "agent",
      id: agentId,
    });
    const viewer = await conversationViewerFor(authorization, caller, [
      agentId,
    ]);
    // A key's own reading of sessions says whether its maker is a guest.
    const person = caller.subject.principal?.kind === "user";
    const guest =
      viewer.guest !== undefined ||
      (!person &&
        (await viewerFor(authorization, caller)).viewer.guest !== undefined);
    return Object.assign(
      (routine: RoutineRecord) => routineView(routine, { readable, guest }),
      {
        guest,
        /**
         * What the caller is told of a place a run did not read: why, unless
         * they are a guest or cannot be told not to be one, who hear only of
         * a place whose name is theirs to see.
         */
        unread: ({
          sourceId,
          kind,
          unread,
        }: LookAroundPlaceRead): NonNullable<RoutineRun["unread_places"]> => {
          if (!unread) return [];
          if (!guest && !(person && viewer.userId === null)) {
            return [{ source_id: sourceId, reason: unread }];
          }
          return kind === "channel" || kind === "connector"
            ? []
            : [{ source_id: sourceId }];
        },
        // Whoever is told less than the whole routine is not told whose it is.
        maker: async (routine: RoutineRecord) =>
          readable && !guest ? store.makerOf(routine) : [],
      },
    );
  };

  /**
   * What the caller may do to a routine, with the judgements pause, resume
   * and remove make, but for one: the private channel's member list is only
   * read as cached, so a list never waits on Slack, and `resume` then decides.
   */
  const allowedFor = async (caller: Caller, agentId: string) => {
    const manager = await manages(caller, agentId);
    const resumer = await wouldAllow(authorization, caller, "routine.resume", {
      kind: "agent",
      id: agentId,
    });
    const channels = new Map<string, Promise<SurfaceBindingRecord | null>>();
    /** The routine's live channel, when the caller may make routines there. */
    const routinesIn = (routine: RoutineRecord) => {
      const key = `${routine.installationId} ${routine.channelId}`;
      let known = channels.get(key);
      if (known === undefined) {
        known = bindings
          .findLiveSlackChannel(routine.installationId, routine.channelId)
          .then(async (binding) =>
            binding !== null &&
            (await wouldAllow(authorization, caller, "session.submit", {
              kind: "surface_binding",
              id: binding.id,
              channel_change: true,
            }))
              ? binding
              : null,
          );
        channels.set(key, known);
      }
      return known;
    };
    const makerMayResume = async (routine: RoutineRecord) => {
      const userId = personOf(caller);
      if (userId === null || userId !== routine.createdByUserId) return false;
      if ((await store.teamOf(routine.id)).madeForEarlier) return false;
      const binding = await routinesIn(routine);
      if (binding === null || binding.agentId.toLowerCase() !== agentId) {
        return false;
      }
      return (
        binding.channelKind !== "private_channel" ||
        (await deps.members.cachedMembership({
          workspaceId: caller.ownerId,
          agentId,
          channelId: routine.channelId,
          userId,
        })) !== "not_member"
      );
    };
    const reader = await wouldAllow(authorization, caller, "agent.read", {
      kind: "agent",
      id: agentId,
    });
    return async (routine: RoutineRecord): Promise<RoutineAllowed> => {
      const owner = manager || madeBy(caller, routine);
      const channels =
        routine.kind === "look_around" ? { set_channels: manager } : {};
      if (routine.state === "ended") {
        return {
          ...channels,
          pause: false,
          resume: false,
          delete: owner,
          save_instructions: false,
        };
      }
      const resume = resumer || (await makerMayResume(routine));
      return {
        ...channels,
        pause: owner || (await routinesIn(routine)) !== null,
        resume,
        delete: owner,
        save_instructions: reader && resume,
      };
    };
  };

  const countsOf = (
    routines: readonly RoutineRecord[],
    adding?: { schedule: RoutineSchedule; timeZone: RoutineTimeZone },
  ): RoutineCounts => {
    const counted = routineCounts(
      adding === undefined
        ? routines
        : [...routines, { state: "on", ...adding }],
      now(),
    );
    return { on_count: counted.on, runs_within_day: counted.runsWithinDay };
  };

  /** The agent's live channel binding the request names, judged as a routine made there. */
  const channelOf = async (
    caller: Caller,
    agentId: string,
    bindingId: string,
  ) => {
    await requirePermitted(authorization, caller, "session.submit", {
      kind: "surface_binding",
      id: bindingId,
      channel_change: true,
    });
    const binding = await bindings.findBinding(caller.ownerId, bindingId);
    if (
      binding === null ||
      binding.revokedAt !== null ||
      binding.agentId.toLowerCase() !== agentId
    ) {
      throw NOT_FOUND();
    }
    if (binding.installationId === null || binding.channelId === null) {
      throw badRequest(
        "binding_not_channel",
        "A routine posts in a Slack channel, not in direct messages",
      );
    }
    return {
      installationId: binding.installationId,
      channelId: binding.channelId,
      binding,
    };
  };

  /**
   * A private channel's routine posts there whether or not its maker stays,
   * so only one who is in it turns it on.
   */
  const requireInPrivateChannel = async (
    caller: Caller,
    binding: SurfaceBindingRecord,
    userId = personOf(caller),
  ) => {
    if (
      binding.channelKind !== "private_channel" ||
      binding.channelId === null
    ) {
      return;
    }
    const answer =
      userId === null
        ? "not_member"
        : await deps.members.answerMembership({
            workspaceId: caller.ownerId,
            agentId: binding.agentId,
            channelId: binding.channelId,
            userId,
          });
    if (answer === "unconfirmed") {
      throw new SessionServiceError(
        "BACKEND_UNAVAILABLE",
        "Slack could not say whether you are in the channel, retry later",
        { afterSeconds: 1 },
      );
    }
    if (answer !== "member") {
      throw new SessionServiceError(
        "FORBIDDEN",
        "Only a member of the private channel turns a routine on there",
        undefined,
        { reason_code: "not_channel_member" },
      );
    }
  };

  /** Catalog ids of the repositories the agent may read now; none while its GitHub is off. */
  const repositoriesOf = async (workspaceId: string, agentId: string) => {
    if ((await github.enabled(workspaceId, agentId)) !== true) {
      return new Set<string>();
    }
    const row = await github.settings(agentId);
    const listed = storedAgentGitHubSettingsSchema.shape.repositories.safeParse(
      row?.repositories,
    );
    return new Set(listed.success ? listed.data : []);
  };

  const serversOnOf = async (workspaceId: string, agentId: string) => {
    const rows = await workspaceMcp.list(workspaceId, agentId);
    if (rows === null) throw NOT_FOUND();
    return new Set(
      rows
        .filter((row) => row.on && !row.unchecked)
        .map((row) => row.serverId.toLowerCase()),
    );
  };

  /** The places a look-around routine is made with, each under a new id; null for a task routine. */
  const sourcesOf = async (
    workspaceId: string,
    agentId: string,
    body: CreateRoutineRequest,
    place: Parameters<ChannelSharingNow>[0],
  ): Promise<LookAroundSource[] | null> => {
    if (body.kind === "task") {
      if (body.sources !== null) {
        throw badRequest(
          "sources_not_look_around",
          "Only a look-around routine watches places",
        );
      }
      return null;
    }
    if (body.sources === null) {
      throw badRequest(
        "no_sources",
        "A look-around routine watches one place or more",
      );
    }
    if (body.thread_ts !== null) {
      throw badRequest(
        "look_around_in_thread",
        "A look-around routine is made in a channel, not in a thread",
      );
    }
    const sharing = await deps.sharingOf(place);
    if (sharing === null) {
      throw new SessionServiceError(
        "BACKEND_UNAVAILABLE",
        "Slack could not say whether another organization shares the channel, retry later",
        { afterSeconds: 1 },
        { reason_code: "sharing_unconfirmed" },
      );
    }
    if (sharing === "external") {
      throw badRequest(
        "look_around_shared_channel",
        "A look-around routine is not made in a channel another organization shares",
      );
    }
    const named = body.sources.map((source) =>
      "repository_id" in source
        ? { ...source, place: source.repository_id }
        : "server_id" in source
          ? { ...source, place: source.server_id.toLowerCase() }
          : { ...source, place: null },
    );
    const seen = new Set<string>();
    for (const [index, source] of named.entries()) {
      const key = JSON.stringify([source.kind, source.place]);
      if (seen.has(key)) {
        throw badRequest(
          "source_repeated",
          `sources.${index} names a place named before it`,
        );
      }
      seen.add(key);
    }
    const repositories = named.some((source) => "repository_id" in source)
      ? await repositoriesOf(workspaceId, agentId)
      : new Set<string>();
    const servers = named.some((source) => "server_id" in source)
      ? await serversOnOf(workspaceId, agentId)
      : new Set<string>();
    return named.map((source, index): LookAroundSource => {
      const id = crypto.randomUUID();
      if (source.kind === "past_tasks") return { id, kind: source.kind };
      if (source.kind === "connector") {
        if (!servers.has(source.place)) {
          throw badRequest(
            "source_unreadable",
            `sources.${index} is not a workspace MCP server the agent has on`,
          );
        }
        return { id, kind: source.kind, serverId: source.place };
      }
      if (!repositories.has(source.repository_id)) {
        throw badRequest(
          "source_unreadable",
          `sources.${index} is not a repository the agent's GitHub settings turn on`,
        );
      }
      return { id, kind: source.kind, repositoryId: source.repository_id };
    });
  };

  const liveRoutine = async (caller: Caller, routineId: string) => {
    const routine = await store.find(caller.ownerId, routineId);
    if (routine === null || routine.state === "deleted") throw NOT_FOUND();
    return routine;
  };

  const madeBy = (caller: Caller, routine: RoutineRecord) => {
    const person = personOf(caller);
    return person !== null && person === routine.createdByUserId;
  };

  /** routine.manage on its agent, or the person who made it. */
  const requireOwnerOrManager = (caller: Caller, routine: RoutineRecord) =>
    unlessUnseen(authorization, caller, routine.agentId, async () => {
      if (madeBy(caller, routine)) return;
      await requirePermitted(authorization, caller, "routine.manage", {
        kind: "agent",
        id: routine.agentId,
      });
    });

  /**
   * The managing team it was judged under, and whether the routine's channel
   * was asked about, which a live binding does.
   */
  const requireToResume = async (caller: Caller, routine: RoutineRecord) => {
    let asked = false;
    const team = await store.teamOf(routine.id);
    await unlessUnseen(authorization, caller, routine.agentId, async () => {
      const found = await bindings.findLiveSlackChannel(
        routine.installationId,
        routine.channelId,
      );
      const live =
        found?.agentId.toLowerCase() === routine.agentId.toLowerCase()
          ? found
          : null;
      const resumer = resumerOf(caller);
      const agent = { kind: "agent", id: routine.agentId } as const;
      if (
        live !== null &&
        resumer !== null &&
        resumer === routine.createdByUserId &&
        !team.madeForEarlier &&
        !(await wouldAllow(authorization, caller, "routine.resume", agent))
      ) {
        await requirePermitted(authorization, caller, "session.submit", {
          kind: "surface_binding",
          id: live.id,
          channel_change: true,
        });
      } else {
        await requirePermitted(authorization, caller, "routine.resume", agent);
      }
      if (live !== null) await requireInPrivateChannel(caller, live, resumer);
      asked = live !== null;
    });
    return { makerChecked: asked, teamChangedAt: team.changedAt };
  };

  /**
   * The routine's calendar month so far, by its own clock, from when the
   * present managing team came to it in one that saw a change. What it cost is
   * for those who read the agent's usage, as the agent's own cost is.
   */
  const monthOf = async (caller: Caller, routine: RoutineRecord) => {
    const { year, month } = localDateTimeAt(routine.timeZone, now());
    const first = { year, month, day: 1, hour: 0, minute: 0 };
    const sums = await store.runSums(
      routine.id,
      instantOf(routine.timeZone, first),
    );
    const costs = await wouldAllow(authorization, caller, "usage.agent_read", {
      kind: "agent",
      id: routine.agentId,
    });
    return {
      team_since: sums.teamSince?.toISOString() ?? null,
      runs: sums.runs,
      proposals: sums.proposals,
      started: sums.started,
      cost_usd: costs ? sums.costUsd : null,
    };
  };

  // An ended routine runs no more, whoever saves it.
  const heldReason = async (routine: RoutineRecord) =>
    routine.state === "ended" ? null : store.holdOf(routine.id);

  const audit = (caller: Caller) => ({
    principal: caller,
    receiptId: crypto.randomUUID(),
  });

  return {
    async list(
      caller: Caller,
      rawAgentId: string,
    ): Promise<ListRoutinesResponse> {
      const agentId = rawAgentId.toLowerCase();
      await requirePermitted(authorization, caller, "agent.read", {
        kind: "agent",
        id: agentId,
      });
      const routines = await store.list(caller.ownerId, agentId);
      const view = await viewFor(caller, agentId);
      const allowed = await allowedFor(caller, agentId);
      return {
        items: await Promise.all(
          routines.map(async (routine) => ({
            ...view(routine),
            held_reason: await heldReason(routine),
            allowed: await allowed(routine),
          })),
        ),
        ...countsOf(routines),
      };
    },

    /** The counts making this routine would show; saves nothing. */
    async preview(
      caller: Caller,
      rawAgentId: string,
      body: PreviewRoutineRequest,
    ): Promise<RoutineCounts> {
      const agentId = rawAgentId.toLowerCase();
      await channelOf(caller, agentId, body.binding_id);
      const adding = scheduleOf(body.schedule, body.time_zone);
      return countsOf(await store.list(caller.ownerId, agentId), adding);
    },

    /** Turns a routine on; however many the agent has, it is not refused. */
    async create(
      caller: Caller,
      rawAgentId: string,
      input: { idempotencyKey: string; body: CreateRoutineRequest },
    ): Promise<{ created: boolean; response: RoutineReceiptResponse }> {
      const agentId = rawAgentId.toLowerCase();
      const { body } = input;
      const teamChangedAt = await store.teamChangedAt(agentId);
      const place = await channelOf(caller, agentId, body.binding_id);
      if (body.kind === "look_around") {
        // Its places are for those who see the agent: refused before they
        // are judged, no refusal tells anyone else what the agent may read.
        await requirePermitted(authorization, caller, "agent.read", {
          kind: "agent",
          id: agentId,
        });
      }
      await requireInPrivateChannel(caller, place.binding);
      if (body.thread_ts !== null) {
        const thread = await deps.threads.find({
          workspaceId: caller.ownerId,
          agentId,
          channelId: place.channelId,
          threadTs: body.thread_ts,
        });
        if (thread === "not_found") {
          throw badRequest(
            "thread_not_found",
            "The thread is not a message of the routine's channel",
          );
        }
        if (thread !== "found") {
          throw new SessionServiceError(
            "BACKEND_UNAVAILABLE",
            "Slack could not be asked for the thread, retry later",
            {
              afterSeconds:
                thread === "unavailable" ? 1 : thread.retryAfterSeconds,
            },
          );
        }
      }
      const { schedule, timeZone } = scheduleOf(body.schedule, body.time_zone);
      const first = nextRunAt(schedule, timeZone, now());
      if (first === null) {
        throw badRequest("no_run_left", "The schedule's one run is past");
      }
      const sources = await sourcesOf(caller.ownerId, agentId, body, {
        ...place.binding,
        channelId: place.channelId,
      });
      const made = await store.createAudited(
        {
          id: crypto.randomUUID(),
          workspaceId: caller.ownerId,
          agentId,
          createdByUserId: caller.actor?.userId ?? null,
          name: normalizeSessionTitle(body.name),
          instructions: body.instructions,
          schedule,
          timeZone,
          installationId: place.installationId,
          channelId: place.channelId,
          threadTs: body.thread_ts,
          runTokenMax: body.run_token_max,
          kind: body.kind,
          sources,
          nextRunAt: first,
        },
        teamChangedAt,
        {
          ...audit(caller),
          idempotencyKey: input.idempotencyKey,
          payloadHash: payloadHash(body),
        },
      );
      if (made.outcome === "conflict") {
        throw new SessionServiceError(
          "IDEMPOTENCY_CONFLICT",
          "This Idempotency-Key was used with a different body",
        );
      }
      if (made.outcome === "team_changed") throw TEAM_CHANGED();
      const view = await viewFor(caller, agentId);
      return {
        created: made.outcome === "created",
        response: { routine: view(made.routine), receipt_id: made.receiptId },
      };
    },

    async get(
      caller: Caller,
      routineId: string,
      query: GetRoutineQuery,
    ): Promise<RoutineDetail> {
      const routine = await liveRoutine(caller, routineId);
      await requirePermitted(authorization, caller, "agent.read", {
        kind: "agent",
        id: routine.agentId,
      });
      const { viewer } = await viewerFor(authorization, caller);
      const page = await store.runPage(routine.id, {
        viewer,
        ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
        size: query.limit,
      });
      const view = await viewFor(caller, routine.agentId);
      const allowed = await allowedFor(caller, routine.agentId);
      const lookAround = routine.kind === "look_around";
      return {
        routine: {
          ...view(routine),
          held_reason: await heldReason(routine),
          allowed: await allowed(routine),
        },
        people: await view.maker(routine),
        runs: page.runs.map((run) => ({
          id: run.id,
          scheduled_at: iso(run.scheduledAt),
          state: run.state,
          reason: run.reason,
          missed_count: run.missedCount,
          session_id: run.sessionId,
          tokens_used: runTokensUsed({
            state: run.state,
            startTokens: run.sessionTokensAtStart,
            endTokens: run.sessionTokensAtEnd,
            nowTokens: run.sessionTokensNow,
          }),
          cost_usd: run.costUsd,
          paused_for_tokens: run.pausedForTokens,
          paused_for_input: run.pausedForInput,
          ended_at: run.endedAt === null ? null : iso(run.endedAt),
          proposals: lookAround ? run.proposals : null,
          ...(view.guest ? {} : { channels: runChannels(run) }),
          ...(run.placeReads === null
            ? {}
            : {
                unread_places: run.placeReads.flatMap(view.unread),
              }),
          github_write_blocked_at: null,
        })),
        next_cursor: page.nextCursor,
        this_month: lookAround ? await monthOf(caller, routine) : null,
      };
    },

    /**
     * Anyone who may make routines in its channel, who manages it, or who made
     * it: a maker who lost the channel can still stop their own routine.
     */
    async pause(
      caller: Caller,
      routineId: string,
    ): Promise<RoutineReceiptResponse> {
      const routine = await liveRoutine(caller, routineId);
      if (!madeBy(caller, routine)) {
        const binding = (await manages(caller, routine.agentId))
          ? null
          : await bindings.findLiveSlackChannel(
              routine.installationId,
              routine.channelId,
            );
        await unlessUnseen(authorization, caller, routine.agentId, () =>
          requirePermitted(
            authorization,
            caller,
            binding === null ? "routine.manage" : "session.submit",
            binding === null
              ? { kind: "agent", id: routine.agentId }
              : {
                  kind: "surface_binding",
                  id: binding.id,
                  channel_change: true,
                },
          ),
        );
      }
      return moved(caller, routine, { to: "paused" });
    },

    async resume(
      caller: Caller,
      routineId: string,
    ): Promise<RoutineReceiptResponse> {
      const routine = await liveRoutine(caller, routineId);
      const judged = await requireToResume(caller, routine);
      const next = nextRunAt(routine.schedule, routine.timeZone, now());
      if (next === null) {
        throw badRequest("no_run_left", "The schedule's one run is past");
      }
      return moved(caller, routine, { to: "on", nextRunAt: next, ...judged });
    },

    /**
     * The public channels a look-around routine's runs read, whole. Each new
     * one is judged and the agent gets into it first; one that is not taken
     * is told of and left out, the others saved. One already watched stays
     * whatever became of it: a run skips it and says why.
     */
    async setChannels(
      caller: Caller,
      routineId: string,
      { channel_ids: asked }: SetRoutineChannelsRequest,
    ): Promise<SetRoutineChannelsResponse> {
      const routine = await liveRoutine(caller, routineId);
      await unlessUnseen(authorization, caller, routine.agentId, () =>
        requirePermitted(authorization, caller, "routine.manage", {
          kind: "agent",
          id: routine.agentId,
        }),
      );
      if (routine.kind !== "look_around") {
        throw badRequest(
          "sources_not_look_around",
          "Only a look-around routine watches places",
        );
      }
      const watched = new Set(
        watchedChannels(routine.sources).map((source) => source.channelId),
      );
      const refused: SetRoutineChannelsResponse["refused"] = [];
      for (const channelId of new Set(asked)) {
        if (watched.has(channelId)) continue;
        const reason = await deps.watchChannel(caller, {
          agentId: routine.agentId,
          installationId: routine.installationId,
          channelId,
        });
        if (reason !== null) refused.push({ channel_id: channelId, reason });
      }
      const set = await store.setChannelsAudited(
        caller.ownerId,
        routine.id,
        asked.filter((id) => !refused.some((one) => one.channel_id === id)),
        audit(caller),
      );
      if (set === null) throw NOT_FOUND();
      const view = await viewFor(caller, routine.agentId);
      return {
        routine: view(set.routine),
        receipt_id: set.receiptId,
        refused,
      };
    },

    /**
     * Keeps its instructions as the caller's word, changed or not: for whoever
     * reads them and may turn it on again, which is what this can do.
     */
    async saveInstructions(
      caller: Caller,
      routineId: string,
      body: SaveRoutineInstructionsRequest,
    ): Promise<RoutineReceiptResponse> {
      const routine = await liveRoutine(caller, routineId);
      await requirePermitted(authorization, caller, "agent.read", {
        kind: "agent",
        id: routine.agentId,
      });
      await requireToResume(caller, routine);
      if (routine.state === "ended") {
        throw badRequest("no_run_left", "The schedule's one run is past");
      }
      const saved = await store.saveInstructionsAudited(
        caller.ownerId,
        routine.id,
        body.instructions,
        audit(caller),
      );
      if (saved === null) throw NOT_FOUND();
      const view = await viewFor(caller, routine.agentId);
      return {
        routine: {
          ...view(saved.routine),
          held_reason: await heldReason(saved.routine),
        },
        receipt_id: saved.receiptId,
      };
    },

    async remove(
      caller: Caller,
      routineId: string,
    ): Promise<DeleteRoutineResponse> {
      const routine = await liveRoutine(caller, routineId);
      await requireOwnerOrManager(caller, routine);
      const result = await store.moveAudited(
        caller.ownerId,
        routine.id,
        { to: "deleted" },
        audit(caller),
      );
      if (result === "team_changed" || result?.receiptId == null) {
        throw NOT_FOUND();
      }
      return { receipt_id: result.receiptId };
    },
  };

  async function moved(
    caller: Caller,
    routine: RoutineRecord,
    move: { to: "paused" } | RoutineTurnOn,
  ): Promise<RoutineReceiptResponse> {
    const result = await store.moveAudited(
      caller.ownerId,
      routine.id,
      move,
      audit(caller),
    );
    if (result === "team_changed") throw TEAM_CHANGED();
    if (result === null || result.routine.state === "deleted") {
      throw NOT_FOUND();
    }
    const view = await viewFor(caller, routine.agentId);
    return { routine: view(result.routine), receipt_id: result.receiptId };
  }
}

export type RoutineService = ReturnType<typeof createRoutineService>;
