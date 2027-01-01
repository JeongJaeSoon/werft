import { isDeepStrictEqual } from "node:util";
import type {
  CreateRoutineRequest,
  DeleteRoutineResponse,
  EditRoutineRequest,
  GetRoutineQuery,
  ListRoutinesResponse,
  LookAroundSource,
  PreviewRoutineRequest,
  ResumeRoutineResponse,
  Routine,
  RoutineAllowed,
  RoutineChannelRefusal,
  RoutineCounts,
  RoutineDetail,
  RoutineReceiptResponse,
  RoutineRun,
  RoutineSchedule,
  RoutineTimeZone,
  RunRoutineResponse,
  SaveRoutineInstructionsRequest,
  SetRoutineChannelsRequest,
  SetRoutineChannelsResponse,
} from "@werft-ai/contracts";
import {
  apiName,
  normalizeSessionTitle,
  storedAgentGitHubSettingsSchema,
  TURN_AGENT_DELETED_REASON,
} from "@werft-ai/contracts";
import {
  type Caller,
  type ChannelNameGate,
  conversationViewerFor,
  NOT_FOUND,
  type ReadingPolicy,
  requirePermitted,
  SessionServiceError,
  unlessUnseen,
  wouldAllow,
} from "../access-control/index.ts";
import type { AgentBudgetStore } from "../agents/ports/agent-budget-store.ts";
import type { AgentWorkspaceMcpStore } from "../extensions/ports/agent-workspace-mcp-store.ts";
import type { AgentGitHubStore } from "../github/ports/agent-github-store.ts";
import { agentWorkBudget } from "../limits/index.ts";
import { LIST_CHANGED, listChangeOf } from "../list-change.ts";
import type { UpdateUnderWay } from "../package-security/index.ts";
import { payloadHash } from "../payload-hash.ts";
import { viewerFor } from "../sessions/index.ts";
import type { ChannelSharingNow, WatchedChannel } from "../surface/index.ts";
import type { ChannelGuestsReadable } from "../surface/ports/channel-kind-readable.ts";
import type {
  ChannelMemberCheckable,
  ChannelMemberReads,
} from "../surface/ports/channel-member-checkable.ts";
import type {
  SurfaceBindingLookup,
  SurfaceBindingReads,
  SurfaceBindingRecord,
} from "../surface/ports/surface-binding-store.ts";
import { keptOffChannel, onlyMembersIn } from "./kept-off-channel.ts";
import { watchedChannels, watchesNothing } from "./look-around-channels.ts";
import { lookAroundRoutineMark } from "./look-around-rules.ts";
import type { LookAroundPlaceRead } from "./ports/look-around-read-store.ts";
import type {
  RoutineRecord,
  RoutineRight,
  RoutineRunRead,
  RoutineSave,
  RoutineStore,
  RoutineTurnOn,
} from "./ports/routine-store.ts";
import { packagesToUpdate, type RoutinePassDeps } from "./routine-pass.ts";
import { routineCounts } from "./routine-schedule.ts";
import { runTokensUsed } from "./routine-stop.ts";
import { badRequest, nextRunOf, scheduleOf } from "./routine-times.ts";
import { instantOf, localDateTimeAt } from "./zoned-time.ts";

/** What the judgements a list shows of each routine are read through. */
type RoutineReads = {
  authorization: ReadingPolicy;
  store: Pick<RoutineStore, "holdOf" | "teamOf">;
  bindings: Pick<SurfaceBindingLookup, "findLiveSlackChannel">;
  members: Pick<ChannelMemberCheckable, "cachedMembership">;
  channelNames: ChannelNameGate;
};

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

const iso = (ms: number) => new Date(ms).toISOString();

const sourceView = (
  source: LookAroundSource,
  told: ToldChannel,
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
      return {
        id: source.id,
        kind: source.kind,
        channel_id: told(source.channelId) ? source.channelId : null,
      };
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

/** Whether the caller is told of a channel, by its id or its name. */
type ToldChannel = (channelId: string) => boolean;

/** A run over before a channel was read left it unread. */
const runChannels = (
  { state, channels }: Pick<RoutineRunRead, "state" | "channels">,
  told: ToldChannel,
): NonNullable<RoutineDetail["runs"][number]["channels"]> =>
  channels.map(({ channelId, name, ...channel }) => ({
    ...(told(channelId)
      ? { channel_id: channelId, name }
      : { channel_id: null, name: null, is_private: true }),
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
  {
    readable,
    guest,
    told,
  }: {
    readable: boolean;
    guest: boolean;
    told: ToldChannel;
  },
): Routine {
  if (routine.state === "deleted") throw NOT_FOUND();
  const found = readable && !guest ? routine.foundBySearch : null;
  const toldOf = <Channel extends { id: string }>(channel: Channel) =>
    told(channel.id)
      ? channel
      : { ...channel, id: null, name: null, is_private: true };
  return {
    id: routine.id,
    agent_id: routine.agentId,
    name: routine.name,
    instructions: readable ? routine.instructions : null,
    found_by_search: found && {
      ...found,
      history: found.history.map(toldOf),
      search: found.search.map(toldOf),
    },
    schedule: routine.schedule as Routine["schedule"],
    time_zone: routine.timeZone,
    channel_id: told(routine.channelId) ? routine.channelId : null,
    thread_ts: routine.threadTs,
    run_token_max: routine.runTokenMax,
    kind: routine.kind,
    sources:
      readable && routine.sources !== null
        ? routine.sources
            .filter((source) => !guest || source.kind !== "channel")
            .map((source) => sourceView(source, told))
        : null,
    updates_repository_id: readable ? routine.updatesRepositoryId : null,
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
    revision: routine.revision,
  };
}

/** Whether the caller is a guest of the agent's; one who cannot be told is. */
export async function isGuestOf(
  authorization: ReadingPolicy,
  caller: Caller,
  agentId: string,
): Promise<boolean> {
  const viewer = await conversationViewerFor(authorization, caller, [agentId]);
  // A key's own reading of sessions says whether its maker is.
  return (
    viewer.guest !== undefined ||
    (caller.subject.principal?.kind === "user"
      ? viewer.userId === null
      : (await viewerFor(authorization, caller)).viewer.guest !== undefined)
  );
}

/**
 * Routines from the console. Making one is for those inside its agent who may
 * start work in its channel; stopping one is also for those with
 * `routine.pause` on its agent and the person who made it, who need no
 * channel; turning one on again is for those with `routine.manage` and for its
 * maker while they may still make one in its channel; deleting it is for those with `routine.manage` and its maker.
 * Whoever may turn it on again and sees its agent also edits it and runs it
 * now. In a private channel, bound or not, only one who is in it makes one,
 * turns one on again, edits it, sets what it watches or runs it now; one not
 * in it, or not told to be, is left with stopping and deleting. Its runs go on when its maker leaves. Reading,
 * instructions included, is for whoever sees the agent. A look-around
 * routine is made only by whoever also sees the agent, and watches only what
 * the agent may read when it is made: a repository its GitHub settings turn
 * on, a workspace MCP server it has on.
 */
export function createRoutineService(deps: {
  authorization: ReadingPolicy;
  store: RoutineStore;
  bindings: Pick<SurfaceBindingLookup, "findBinding" | "findLiveSlackChannel"> &
    SurfaceBindingReads;
  github: Pick<AgentGitHubStore, "enabled" | "settings">;
  workspaceMcp: Pick<AgentWorkspaceMcpStore, "list">;
  threads: RoutineThreadFinder;
  budgets: Pick<AgentBudgetStore, "get">;
  members: Pick<
    ChannelMemberCheckable,
    "answerMembership" | "cachedMembership"
  > &
    ChannelMemberReads<"cachedMembership">;
  channelNames: ChannelNameGate;
  /**
   * Asked for a look-around routine, one that updates packages, and one no
   * guest is to know of.
   */
  sharingOf: ChannelSharingNow;
  /** Asked for the last two of those alone. */
  guestsIn: ChannelGuestsReadable["guestsIn"];
  /** Gets the agent into a channel to watch; else why it is not taken. */
  watchChannel(
    caller: Caller,
    channel: WatchedChannel,
  ): Promise<RoutineChannelRefusal | null>;
  /** What a scheduled run is judged by, for one a person starts. */
  runs: Pick<RoutinePassDeps, "placeOf" | "watched" | "packageUpdates">;
  now?: () => number;
}) {
  const { authorization, store, bindings, github, workspaceMcp } = deps;
  const now = deps.now ?? Date.now;

  const pauses = (caller: Caller, agentId: string) =>
    wouldAllow(authorization, caller, "routine.pause", {
      kind: "agent",
      id: agentId,
    });

  const isGuest = (caller: Caller, agentId: string) =>
    isGuestOf(authorization, caller, agentId);

  /** `routines` of the agent without those the caller, a guest, is not to know of. */
  const seenBy = async (
    caller: Caller,
    agentId: string,
    routines: readonly RoutineRecord[],
  ) =>
    routines.some(({ closedToGuests }) => closedToGuests) &&
    (await isGuest(caller, agentId))
      ? routines.filter(({ closedToGuests }) => !closedToGuests)
      : routines;

  /** `routines` and `runs`: those it will be asked for, for their channels. */
  const viewFor = async (
    caller: Caller,
    agentId: string,
    routines: readonly RoutineRecord[],
    runs: readonly RoutineRunRead[] = [],
  ) => {
    const readable = await wouldAllow(authorization, caller, "agent.read", {
      kind: "agent",
      id: agentId,
    });
    const guest = await isGuest(caller, agentId);
    const channels = new Set(routines.map(({ channelId }) => channelId));
    if (readable && !guest) {
      for (const { foundBySearch: found, sources } of routines) {
        for (const { id } of [
          ...(found?.history ?? []),
          ...(found?.search ?? []),
        ]) {
          channels.add(id);
        }
        for (const { channelId } of watchedChannels(sources)) {
          channels.add(channelId);
        }
      }
      for (const run of runs) {
        for (const { channelId } of run.channels) channels.add(channelId);
      }
    }
    const named = await deps.channelNames(caller, agentId, [...channels]);
    const told: ToldChannel = (channelId) => named.has(channelId);
    return Object.assign(
      (routine: RoutineRecord) =>
        routineView(routine, { readable, guest, told }),
      {
        guest,
        told,
        /**
         * What the caller is told of a place a run did not read: why, unless
         * they are a guest, who hears only of a place whose name is theirs to
         * see.
         */
        unread: ({
          sourceId,
          kind,
          unread,
        }: LookAroundPlaceRead): NonNullable<RoutineRun["unread_places"]> => {
          if (!unread) return [];
          if (!guest) return [{ source_id: sourceId, reason: unread }];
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
   * A list passes what it reads through, made for it and dropped with it.
   */
  const allowedFor = async (
    caller: Caller,
    agentId: string,
    {
      authorization,
      store,
      bindings,
      members,
      channelNames,
    }: RoutineReads = deps,
  ) => {
    const agent = { kind: "agent", id: agentId } as const;
    const manager = await wouldAllow(
      authorization,
      caller,
      "routine.manage",
      agent,
    );
    const pauser = await pauses(caller, agentId);
    const resumer = await wouldAllow(
      authorization,
      caller,
      "routine.resume",
      agent,
    );
    type LiveChannel = {
      binding: SurfaceBindingRecord | null;
      /** The caller may make routines there. */
      makes: boolean;
    };
    const channels = new Map<string, Promise<LiveChannel>>();
    const channelNow = (routine: RoutineRecord) => {
      const key = `${routine.installationId} ${routine.channelId}`;
      let known = channels.get(key);
      if (known === undefined) {
        known = bindings
          .findLiveSlackChannel(routine.installationId, routine.channelId)
          .then(async (binding) => ({
            binding,
            makes:
              binding !== null &&
              (await wouldAllow(authorization, caller, "session.submit", {
                kind: "surface_binding",
                id: binding.id,
                channel_change: true,
              })),
          }));
        channels.set(key, known);
      }
      return known;
    };
    const liveIn = ({ binding }: LiveChannel) =>
      binding?.agentId.toLowerCase() === agentId ? binding : null;
    /** Out of the routine's private channel, or of one not told to be public. */
    const outsideOf = async (routine: RoutineRecord) => {
      const kind = liveIn(await channelNow(routine))?.channelKind;
      if (kind !== "private_channel") {
        return membersOnly(caller, routine, kind, channelNames);
      }
      const userId = personOf(caller);
      return (
        userId === null ||
        (await members.cachedMembership({
          workspaceId: caller.ownerId,
          agentId,
          channelId: routine.channelId,
          userId,
        })) === "not_member"
      );
    };
    const reader = await wouldAllow(authorization, caller, "agent.read", agent);
    return async (routine: RoutineRecord): Promise<RoutineAllowed> => {
      const maker = madeBy(caller, routine);
      const ended = routine.state === "ended";
      const lookAround = routine.kind === "look_around";
      const channel = await channelNow(routine);
      const resumes =
        !ended &&
        (resumer ||
          (liveIn(channel) !== null &&
            channel.makes &&
            maker &&
            !(await store.teamOf(routine.id)).madeForEarlier));
      const watches = lookAround && (manager || (maker && pauser));
      const outside = (resumes || watches) && (await outsideOf(routine));
      const resume = resumes && !outside;
      const edit = reader && resume;
      return {
        ...(lookAround ? { set_channels: watches && !outside } : {}),
        ...(outside
          ? {
              outside_channel: [
                ...(resumes ? (["resume"] as const) : []),
                ...(resumes && reader ? (["edit"] as const) : []),
                ...(watches ? (["set_channels"] as const) : []),
              ],
            }
          : {}),
        pause: !ended && (pauser || maker || channel.makes),
        resume,
        delete: manager || maker,
        save_instructions: edit,
        edit,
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
   * Whether only its channel's members do more to a routine than stop or
   * delete it: a private channel's, and one whose kind its live binding does
   * not say (`kind`) and Slack does not tell to be public.
   */
  const membersOnly = async (
    caller: Caller,
    { agentId, channelId }: Pick<RoutineRecord, "agentId" | "channelId">,
    kind: SurfaceBindingRecord["channelKind"] | undefined,
    channelNames = deps.channelNames,
  ) =>
    kind === "private_channel" ||
    (kind !== "public_channel" &&
      !(await channelNames(caller, agentId, [channelId])).has(channelId));

  /**
   * A private channel's routine posts there whether or not its maker stays,
   * so only one who is in it turns it on, says what it does, or runs it.
   */
  const requireInChannel = async (
    caller: Caller,
    { agentId, channelId }: Pick<RoutineRecord, "agentId" | "channelId">,
    userId = personOf(caller),
  ) => {
    const answer =
      userId === null
        ? "not_member"
        : await deps.members.answerMembership({
            workspaceId: caller.ownerId,
            agentId,
            channelId,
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
        "Only a member of the private channel turns on, edits or runs a routine there, or sets what it watches",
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

  const requireOwner = (caller: Caller): Promise<void> =>
    requirePermitted(authorization, caller, "workspace.manage", {
      kind: "workspace",
      id: caller.ownerId,
    });

  /** Only an owner has an agent keep a repository's packages updated. */
  const requireMayUpdate = async (
    caller: Caller,
    agentId: string,
    body: CreateRoutineRequest,
  ): Promise<void> => {
    await requireOwner(caller);
    if (body.kind !== "task" || body.thread_ts !== null) {
      throw badRequest(
        "updates_not_task",
        "A routine that updates packages is a task made in a channel",
      );
    }
    const repositories = await repositoriesOf(caller.ownerId, agentId);
    if (!repositories.has(body.updates_repository_id ?? "")) {
      throw badRequest(
        "repository_not_on",
        "The repository is not one the agent's GitHub settings turn on",
      );
    }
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
    const sharing = await deps.sharingOf(place, "listen");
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
    const seen = await seenBy(caller, routine.agentId.toLowerCase(), [routine]);
    if (seen.length === 0) throw NOT_FOUND();
    return routine;
  };

  /**
   * Tells whoever could turn the routine on that its agent is deleted; the
   * judgement after this one finds no agent for anyone else.
   */
  const refuseOfDeletedAgent = async (
    caller: Caller,
    routine: RoutineRecord,
  ) => {
    if (
      (await store.teamOf(routine.id)).agentDeleted &&
      (await wouldAllow(authorization, caller, "routine.resume", {
        kind: "agent",
        id: routine.agentId,
      }))
    ) {
      throw new SessionServiceError(
        "FORBIDDEN",
        "The agent of this routine was deleted; the routine runs no more",
        undefined,
        { reason_code: TURN_AGENT_DELETED_REASON },
      );
    }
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

  /** The live binding of the routine's agent in its channel. */
  const liveBindingOf = async (routine: RoutineRecord) => {
    const found = await bindings.findLiveSlackChannel(
      routine.installationId,
      routine.channelId,
    );
    return found?.agentId.toLowerCase() === routine.agentId.toLowerCase()
      ? found
      : null;
  };

  /**
   * The managing team it was judged under, and whether the routine's channel
   * was asked about, which a live binding does.
   */
  const requireToResume = async (caller: Caller, routine: RoutineRecord) => {
    let asked = false;
    let right: RoutineRight = "routine.resume";
    const team = await store.teamOf(routine.id);
    await unlessUnseen(authorization, caller, routine.agentId, async () => {
      const live = await liveBindingOf(routine);
      const resumer = resumerOf(caller);
      const agent = { kind: "agent", id: routine.agentId } as const;
      if (
        live !== null &&
        resumer !== null &&
        resumer === routine.createdByUserId &&
        !team.madeForEarlier &&
        !(await wouldAllow(authorization, caller, "routine.resume", agent))
      ) {
        right = "session.submit";
        await requirePermitted(authorization, caller, right, {
          kind: "surface_binding",
          id: live.id,
          channel_change: true,
        });
      } else {
        await requirePermitted(authorization, caller, right, agent);
      }
      if (await membersOnly(caller, routine, live?.channelKind)) {
        await requireInChannel(caller, routine, resumer);
      }
      asked = live !== null;
    });
    return { makerChecked: asked, teamChangedAt: team.changedAt, right };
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

  // An ended routine runs no more, whoever saves it; a paused one waits for a
  // person before it waits for a budget.
  const heldReasonIn = async (workspaceId: string, agentId: string) => {
    const budget = await deps.budgets.get(workspaceId, agentId);
    const short =
      agentWorkBudget(budget) === "short" ||
      (budget?.usage.shortOfPercent ?? null) !== null;
    return async (
      routine: RoutineRecord,
      from: Pick<RoutineStore, "holdOf"> = store,
    ) => {
      if (routine.state === "ended") return null;
      const hold = await from.holdOf(routine.id);
      if (hold !== null || routine.state !== "on") return hold;
      if (budget?.limit.costUsd === 0) return "budget_zero";
      return short ? "budget_refused" : null;
    };
  };

  /** The right to what only an owner sets, when a request names it. */
  const ownerRight = (named: unknown): RoutineRight[] =>
    named === undefined ? [] : ["workspace.manage"];

  const audit = (caller: Caller, ...rights: RoutineRight[]) => ({
    principal: caller,
    receiptId: crypto.randomUUID(),
    ...(rights.length > 0 && { rights }),
  });

  /** The routine, for whoever may edit it and run it now. */
  const editable = async (caller: Caller, routineId: string) => {
    const routine = await liveRoutine(caller, routineId);
    await refuseOfDeletedAgent(caller, routine);
    await requirePermitted(authorization, caller, "agent.read", {
      kind: "agent",
      id: routine.agentId,
    });
    const { teamChangedAt, right } = await requireToResume(caller, routine);
    if (routine.state === "ended") {
      throw badRequest("no_run_left", "The schedule's one run is past");
    }
    return { routine, teamChangedAt, right };
  };

  const save = async (
    caller: Caller,
    { routine, teamChangedAt, right }: Awaited<ReturnType<typeof editable>>,
    changes: RoutineSave,
    operation: Parameters<RoutineStore["saveAudited"]>[3]["operation"],
  ): Promise<RoutineReceiptResponse> => {
    const saved = await store.saveAudited(caller.ownerId, routine.id, changes, {
      ...audit(caller, right, ...ownerRight(changes.includesDependabotAlerts)),
      operation,
      teamChangedAt,
    });
    if (saved === null) throw NOT_FOUND();
    if (saved === "team_changed") throw TEAM_CHANGED();
    if (saved === "moved") {
      throw new SessionServiceError(
        "REVISION_CONFLICT",
        "Someone saved the routine since you read it: read it again",
        undefined,
        { reason_code: "routine_changed" },
      );
    }
    const view = await viewFor(caller, routine.agentId, [saved.routine]);
    return {
      routine: {
        ...view(saved.routine),
        held_reason: await (
          await heldReasonIn(routine.workspaceId, routine.agentId)
        )(saved.routine),
      },
      receipt_id: saved.receiptId,
    };
  };

  /**
   * Why a run a person starts may not open, as a scheduled one is judged; a
   * look-around opens though nothing it watches changed.
   */
  const runWay = async (
    routine: RoutineRecord,
  ): Promise<
    Parameters<RoutineStore["runNowAudited"]>[2] & { underWay?: UpdateUnderWay }
  > => {
    const { block } = await deps.runs.placeOf(routine);
    if (block !== null) return { block };
    const updates = await packagesToUpdate(deps.runs.packageUpdates, routine);
    if (updates.block !== null) return updates;
    const { threadTs } = routine;
    if (
      threadTs !== null &&
      (await deps.threads.find({ ...routine, threadTs })) === "not_found"
    ) {
      return { block: "place_unreachable" };
    }
    if (routine.kind !== "look_around") return { block };
    if (watchesNothing(routine)) return { block: "no_sources" };
    const marks = await deps.runs.watched(routine);
    return "unreadable" in marks
      ? { block: "source_unreadable" }
      : {
          block,
          marks: [...marks, lookAroundRoutineMark(routine)].map(
            ({ sourceId, mark }) => ({ sourceId, mark }),
          ),
        };
  };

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
      const all = await store.list(caller.ownerId, agentId);
      const routines = await seenBy(caller, agentId, all);
      const view = await viewFor(caller, agentId, routines);
      const reading: RoutineReads = {
        authorization: authorization.forOneRead?.() ?? authorization,
        store: store.forOneRead?.() ?? store,
        bindings: bindings.forOneRead(),
        members: deps.members.forOneRead(),
        channelNames: deps.channelNames.forOneRead?.() ?? deps.channelNames,
      };
      const allowed = await allowedFor(caller, agentId, reading);
      const heldReason = await heldReasonIn(caller.ownerId, agentId);
      return {
        items: await Promise.all(
          routines.map(async (routine) => ({
            ...view(routine),
            held_reason: await heldReason(routine, reading.store),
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
      const all = await store.list(caller.ownerId, agentId);
      return countsOf(await seenBy(caller, agentId, all), adding);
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
      if (
        body.updates_repository_id !== undefined ||
        body.includes_dependabot_alerts !== undefined
      ) {
        await requireMayUpdate(caller, agentId, body);
      }
      if (body.kind === "look_around") {
        // Its places are for those who see the agent: refused before they
        // are judged, no refusal tells anyone else what the agent may read.
        await requirePermitted(authorization, caller, "agent.read", {
          kind: "agent",
          id: agentId,
        });
      }
      if (place.binding.channelKind === "private_channel") {
        await requireInChannel(caller, { agentId, channelId: place.channelId });
      }
      if (
        body.updates_repository_id !== undefined &&
        !(await onlyMembersIn(deps, {
          ...place.binding,
          channelId: place.channelId,
        }))
      ) {
        throw badRequest(
          "channel_guests",
          "A guest or someone of another organization is in the channel, or Slack could not say that none is: choose another channel",
        );
      }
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
      const first = nextRunOf({ schedule, timeZone }, now());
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
          updatesRepositoryId: body.updates_repository_id ?? null,
          includesDependabotAlerts: body.includes_dependabot_alerts ?? false,
          nextRunAt: first,
        },
        teamChangedAt,
        {
          ...audit(
            caller,
            "session.submit",
            ...ownerRight(
              body.updates_repository_id ?? body.includes_dependabot_alerts,
            ),
          ),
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
      const view = await viewFor(caller, agentId, [made.routine]);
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
      const view = await viewFor(caller, routine.agentId, [routine], page.runs);
      const allowed = await allowedFor(caller, routine.agentId);
      const lookAround = routine.kind === "look_around";
      // A pull request no session made is as open as the routine's channel.
      const toldOfUpdates =
        view.told(routine.channelId) ||
        (personOf(caller) !== null &&
          (await wouldAllow(authorization, caller, "workspace.manage", {
            kind: "workspace",
            id: caller.ownerId,
          })));
      return {
        routine: {
          ...view(routine),
          held_reason: await (
            await heldReasonIn(routine.workspaceId, routine.agentId)
          )(routine),
          allowed: await allowed(routine),
        },
        people: await view.maker(routine),
        runs: page.runs.map((run) => ({
          id: run.id,
          scheduled_at: iso(run.scheduledAt),
          state: run.state,
          reason: run.reason && apiName(run.reason),
          missed_count: run.missedCount,
          manual: run.manual,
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
          refused_unanswered: run.unansweredCalls,
          ended_at: run.endedAt === null ? null : iso(run.endedAt),
          update_under_way: run.underWay && {
            by: run.underWay.by,
            pull_request:
              run.underWay.ofSession || toldOfUpdates
                ? run.underWay.pullRequest
                : null,
          },
          proposals: lookAround ? run.proposals : null,
          ...(view.guest ? {} : { channels: runChannels(run, view.told) }),
          ...(run.placeReads === null
            ? {}
            : {
                unread_places: run.placeReads.flatMap(view.unread),
              }),
          github_write_blocked_at: null,
        })),
        runs_total: page.total,
        next_cursor: page.nextCursor,
        this_month: lookAround ? await monthOf(caller, routine) : null,
      };
    },

    /**
     * Anyone who may make routines in its channel, who has `routine.pause` on
     * its agent, or who made it: a maker who lost the channel can still stop their own routine.
     */
    async pause(
      caller: Caller,
      routineId: string,
    ): Promise<RoutineReceiptResponse> {
      const routine = await liveRoutine(caller, routineId);
      if (!madeBy(caller, routine)) {
        const binding = (await pauses(caller, routine.agentId))
          ? null
          : await bindings.findLiveSlackChannel(
              routine.installationId,
              routine.channelId,
            );
        await unlessUnseen(authorization, caller, routine.agentId, () =>
          requirePermitted(
            authorization,
            caller,
            binding === null ? "routine.pause" : "session.submit",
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

    /** `unposted`: its runs post nothing in its channel (`keptOffChannel`). */
    async resume(
      caller: Caller,
      routineId: string,
    ): Promise<ResumeRoutineResponse> {
      const routine = await liveRoutine(caller, routineId);
      await refuseOfDeletedAgent(caller, routine);
      const { right, ...judged } = await requireToResume(caller, routine);
      const next = nextRunOf(routine, now());
      const live = routine.closedToGuests ? await liveBindingOf(routine) : null;
      const unposted =
        live !== null &&
        (await keptOffChannel(deps, routine.closedToGuests, {
          ...live,
          channelId: routine.channelId,
        }));
      return {
        ...(await moved(
          caller,
          routine,
          { to: "on", nextRunAt: next, ...judged },
          right,
        )),
        ...(unposted && { unposted }),
      };
    },

    /**
     * Adds to and takes from the public channels a look-around routine's runs
     * read: for those with `routine.manage` on its agent, and for its maker
     * while they are of the agent's teams and see it. Each new one is judged
     * and the agent gets into it first; one that is not taken is told of and
     * left out, the others saved. One already watched stays whatever became of
     * it: a run skips it and says why. Of a channel the caller is not told of,
     * the answer is the same whether it is watched or not: one to watch is
     * judged anew, one to take away changes nothing, and no list with it in is
     * the saved one.
     */
    async setChannels(
      caller: Caller,
      routineId: string,
      {
        channel_ids: whole,
        add_channel_ids: added = [],
        remove_channel_ids: removed,
      }: SetRoutineChannelsRequest,
    ): Promise<SetRoutineChannelsResponse> {
      const routine = await liveRoutine(caller, routineId);
      await refuseOfDeletedAgent(caller, routine);
      let right: RoutineRight = "routine.pause";
      await unlessUnseen(authorization, caller, routine.agentId, async () => {
        const agent = { kind: "agent", id: routine.agentId } as const;
        if (
          !madeBy(caller, routine) ||
          !(await pauses(caller, routine.agentId)) ||
          !(await wouldAllow(authorization, caller, "agent.read", agent))
        ) {
          right = "routine.manage";
          await requirePermitted(authorization, caller, right, agent);
        }
        const live = await liveBindingOf(routine);
        if (await membersOnly(caller, routine, live?.channelKind)) {
          await requireInChannel(caller, routine);
        }
      });
      if (routine.kind !== "look_around") {
        throw badRequest(
          "sources_not_look_around",
          "Only a look-around routine watches places",
        );
      }
      const told = await deps.channelNames(caller, routine.agentId, [
        ...new Set([...added, ...(removed ?? []), ...(whole ?? [])]),
      ]);
      if (whole?.some((id) => !told.has(id))) throw LIST_CHANGED();
      const watched = new Set(
        watchedChannels(routine.sources)
          .map((source) => source.channelId)
          .filter((id) => told.has(id)),
      );
      const refused: SetRoutineChannelsResponse["refused"] = [];
      // A whole list is saved only when it is the saved one: it adds nothing.
      for (const channelId of new Set(added)) {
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
        listChangeOf(
          whole,
          added.filter((id) => !refused.some((one) => one.channel_id === id)),
          removed?.filter((id) => told.has(id)),
        ),
        audit(caller, right),
      );
      if (set === null) throw NOT_FOUND();
      if (set === "list_changed") throw LIST_CHANGED();
      const view = await viewFor(caller, routine.agentId, [set.routine]);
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
      const judged = await editable(caller, routineId);
      return save(caller, judged, body, "save_routine_instructions");
    },

    /**
     * Its name, instructions and schedule; the instructions are the caller's
     * word from then on, whichever of them changed. Its next time moves only
     * with its schedule, and a paused one stays paused.
     */
    async edit(
      caller: Caller,
      routineId: string,
      body: EditRoutineRequest,
    ): Promise<RoutineReceiptResponse> {
      const judged = await editable(caller, routineId);
      const { routine } = judged;
      const { schedule, timeZone } = scheduleOf(body.schedule, body.time_zone);
      const changes: RoutineSave = {
        name: normalizeSessionTitle(body.name),
        instructions: body.instructions,
        revision: body.revision,
      };
      if (body.includes_dependabot_alerts !== undefined) {
        // Everyone in the channel sees them, which only an owner agrees to.
        await requireOwner(caller);
        if (routine.updatesRepositoryId === null) {
          throw badRequest(
            "updates_not_task",
            "Only a routine that updates packages includes Dependabot alerts",
          );
        }
        changes.includesDependabotAlerts = body.includes_dependabot_alerts;
      }
      if (
        timeZone !== routine.timeZone ||
        !isDeepStrictEqual(schedule, routine.schedule)
      ) {
        const next = nextRunOf({ schedule, timeZone }, now());
        changes.times = { schedule, timeZone, nextRunAt: next };
      }
      return save(caller, judged, changes, "edit_routine");
    },

    /** One run now, whether it is on or paused; its next time is as it was. */
    async runNow(
      caller: Caller,
      routineId: string,
    ): Promise<RunRoutineResponse> {
      const { routine, teamChangedAt, right } = await editable(
        caller,
        routineId,
      );
      const receipt = audit(caller, right);
      const way = await runWay(routine);
      const opened = await store.runNowAudited(
        caller.ownerId,
        routine.id,
        way,
        { ...receipt, teamChangedAt },
      );
      if (opened === null) throw NOT_FOUND();
      if (opened === "team_changed") throw TEAM_CHANGED();
      if ("block" in opened) {
        throw new SessionServiceError(
          "AGENT_NOT_RUNNABLE",
          "No run of the routine opens now",
          undefined,
          {
            reason_code: apiName(opened.block),
            ...(opened.block === "unchanged" &&
              way.underWay && { update_under_way: way.underWay.by }),
          },
        );
      }
      return { run_id: opened.runId, receipt_id: receipt.receiptId };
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
    ...rights: RoutineRight[]
  ): Promise<RoutineReceiptResponse> {
    const result = await store.moveAudited(
      caller.ownerId,
      routine.id,
      move,
      audit(caller, ...rights),
    );
    if (result === "team_changed") throw TEAM_CHANGED();
    if (result === null || result.routine.state === "deleted") {
      throw NOT_FOUND();
    }
    const view = await viewFor(caller, routine.agentId, [result.routine]);
    return { routine: view(result.routine), receipt_id: result.receiptId };
  }
}

export type RoutineService = ReturnType<typeof createRoutineService>;
