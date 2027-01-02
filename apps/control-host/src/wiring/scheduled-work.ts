import { SLACK_BINDING_LIST_LIMIT, type UserId } from "@werft-ai/contracts";
import type {
  FollowUpItem,
  ListFollowUpsResponse,
} from "@werft-ai/contracts/follow-ups-api";
import { listFollowUpsQuerySchema } from "@werft-ai/contracts/follow-ups-api";
import {
  createPostgresAgentBudgetStore,
  createPostgresAgentGitHubStore,
  createPostgresAgentStore,
  createPostgresAgentWorkspaceMcpStore,
  createPostgresAssistantStore,
  createPostgresFollowUpStore,
  createPostgresPersonRoutineStore,
  createPostgresRoutineStore,
  createPostgresSharedChannelReader,
  createPostgresSurfaceBindingStore,
  createPostgresTeamTalkReadStore,
  type Database,
} from "@werft-ai/db";
import {
  type AuthorizationPolicy,
  type Caller,
  type ChannelGuestsReadable,
  type ChannelSharingReadable,
  channelNameGate,
  channelSharingNow,
  createConversationFollowUpService,
  createPersonRoutineService,
  createRoutineService,
  FOLLOW_UP_WAKING,
  type NamedChannel,
  SessionServiceError,
  type SessionStartChannels,
  type SurfaceAppLookup,
  type SurfaceBindingReads,
  type SurfaceBindingStore,
  wouldAllow,
} from "@werft-ai/platform";
import type { HomeMove } from "./chat-slack.ts";

export type ScheduledWorkDeps = {
  db: Database;
  authorization: AuthorizationPolicy;
  /** Whether the person is in a private channel they turn a routine on in. */
  channelMembers: Parameters<typeof createRoutineService>[0]["members"];
  /** Tells a public channel from one only its members turn a routine on in. */
  startChannels: SessionStartChannels;
  bindings?: SurfaceBindingStore & SurfaceBindingReads;
  /** Who is in the channel a routine is turned back on in; for a role that takes such a press. */
  sharing?: ChannelSharingReadable;
  guestsIn?: ChannelGuestsReadable["guestsIn"];
  /** Whether a look back wakes its agent now; tests alone name another. */
  followUps?: typeof FOLLOW_UP_WAKING;
};

/** What a move is refused with: that the person may not, that there is no such thing, or that it is past. */
export const MOVE_REFUSALS: ReadonlySet<string> = new Set([
  "FORBIDDEN",
  "NOT_FOUND",
  "BAD_REQUEST",
]);
const UNSEEN: ReadonlySet<string> = new Set(["FORBIDDEN", "NOT_FOUND"]);

export const refusedBy = (error: unknown, codes: ReadonlySet<string>) =>
  error instanceof SessionServiceError && codes.has(error.code);

/**
 * The channel a person asks a routine's results into, among those the agent is
 * in. `viewerUserId`: who may be told of a private one, none where others read.
 */
export function channelNamedIn(
  deps: Pick<
    ScheduledWorkDeps,
    "db" | "bindings" | "channelMembers" | "startChannels"
  > & {
    channelIdOf(
      agent: { workspaceId: string; agentId: string },
      name: string,
    ): Promise<string | null | "unavailable">;
  },
) {
  const bindings = deps.bindings ?? createPostgresSurfaceBindingStore(deps.db);
  return async (
    agent: { workspaceId: string; agentId: string },
    viewerUserId: string | null,
    name: string,
  ): Promise<NamedChannel> => {
    const channelId = await deps.channelIdOf(agent, name);
    if (channelId === null || channelId === "unavailable") return channelId;
    const { workspaceId, agentId } = agent;
    const bound = (
      await bindings.list(workspaceId, agentId, SLACK_BINDING_LIST_LIMIT)
    ).find(
      (one) =>
        one.channelId === channelId &&
        one.status === "ready" &&
        (one.membership === null || one.membership.state === "joined"),
    );
    if (bound === undefined) return null;
    // First: what names it below knows only who was asked of by then.
    const membership =
      viewerUserId === null
        ? null
        : await deps.channelMembers.answerMembership({
            workspaceId,
            agentId,
            channelId,
            userId: viewerUserId,
          });
    const told = await deps.startChannels.named({
      workspaceId,
      agentId,
      channelId,
      viewerUserId,
    });
    // Only who is in it is told that there is such a channel to try again for:
    // to anyone else the answer is the one a name nobody uses has.
    if (told?.unconfirmed) {
      return membership === "member" ? "unavailable" : null;
    }
    return told === null || told.name === null
      ? null
      : { bindingId: bound.id, channelId };
  };
}

/** Whether the person may use the workspace's assistant, once it is on. */
export const hasAssistantIn =
  (db: Database) => async (workspaceId: string, userId: string) =>
    (await createPostgresAssistantStore(db).find(workspaceId, userId))
      ?.usable === true;

/** Whether the agent's own Slack app is installed, so its DM has a Tasks tab. */
export const hasSlackAppIn =
  (apps: Pick<SurfaceAppLookup, "findForAgent">) =>
  async (workspaceId: string, agentId: string) => {
    const app = await apps.findForAgent(workspaceId, agentId);
    return app?.state === "created" && app.secrets.slack_bot_token !== null;
  };

/**
 * An agent's routines and look backs as the console gives them to a confirmed
 * person, listed and moved. The Home tab, the buttons in a thread and what is
 * said to the agent in words all come here, so none does what another would
 * not.
 */
export function consoleScheduledWork(deps: ScheduledWorkDeps) {
  const { db, authorization } = deps;
  const lookBacksOn = (deps.followUps ?? FOLLOW_UP_WAKING) === "on";
  const routines = createRoutineService({
    authorization,
    store: createPostgresRoutineStore(db),
    bindings: deps.bindings ?? createPostgresSurfaceBindingStore(db),
    github: createPostgresAgentGitHubStore(db),
    workspaceMcp: createPostgresAgentWorkspaceMcpStore(db),
    budgets: createPostgresAgentBudgetStore(db),
    members: deps.channelMembers,
    channelNames: channelNameGate(deps.startChannels),
    sharingOf:
      deps.sharing === undefined
        ? async () => null
        : channelSharingNow({
            sharing: deps.sharing,
            switchesOf: createPostgresSharedChannelReader(db).switchesOf,
          }),
    guestsIn: deps.guestsIn ?? (async () => "unknown"),
    teamTalk: createPostgresTeamTalkReadStore(db).teamTalk,
    // Only making a routine and running one now ask these, and neither is
    // done here.
    threads: { find: async () => "unavailable" },
    watchChannel: async () => "not_in_channel",
    runs: {
      placeOf: async () => ({ block: "place_unreachable" }),
      talkPlaceOf: async () => ({ block: "place_unreachable" }),
      watched: async () => ({ unreadable: [] }),
      packageUpdates: async () => ({ block: "unchanged" }),
    },
  });
  const personRoutineStore = createPostgresPersonRoutineStore(db);
  const personRoutines = createPersonRoutineService({
    authorization,
    assistants: createPostgresAssistantStore(db),
    store: personRoutineStore,
  });
  const followUps = createConversationFollowUpService({
    authorization,
    agents: createPostgresAgentStore(db),
    store: createPostgresFollowUpStore(db),
  });

  /** `own`: those they asked for alone, of an agent that may not be theirs to see. */
  async function openLookBacks(caller: Caller, agentId: string, own: boolean) {
    const items: FollowUpItem[] = [];
    let cursor: string | undefined;
    do {
      const page: ListFollowUpsResponse = await followUps.list(
        caller,
        agentId,
        listFollowUpsQuerySchema.parse({
          state: "pending",
          limit: 100,
          ...(cursor === undefined ? {} : { cursor }),
        }),
        { own },
      );
      items.push(...page.items);
      cursor = page.next_cursor ?? undefined;
    } while (cursor !== undefined);
    return items;
  }

  /**
   * All the console lists for the person. The agent is its managing team's
   * to see: anyone else has what they asked it for themselves.
   */
  async function listed(caller: Caller, agentId: string) {
    const lookBacks = async (own: boolean) =>
      lookBacksOn ? openLookBacks(caller, agentId, own) : [];
    try {
      const [{ items }, open] = await Promise.all([
        routines.list(caller, agentId),
        lookBacks(false),
      ]);
      return {
        routines: items.filter(({ state }) => state !== "ended"),
        lookBacks: open,
      };
    } catch (error) {
      if (!refusedBy(error, UNSEEN)) throw error;
      return { routines: [], lookBacks: await lookBacks(true) };
    }
  }

  /** Whether Slack says if they are in the channel, and has it read. */
  async function placeKnown(
    caller: Caller,
    agentId: string,
    channelId: string,
  ): Promise<boolean> {
    const userId = caller.actor?.userId ?? null;
    if (userId === null) return false;
    const answer = await deps.channelMembers.answerMembership({
      workspaceId: caller.ownerId,
      agentId,
      channelId,
      userId,
    });
    return answer === "member" || answer === "not_member";
  }

  return {
    /** Off until they wake their agent: a promise nobody keeps is not told. */
    lookBacksOn,

    listed,
    placeKnown,

    /**
     * The ids of what is listed. `unread`: whether they are in one of the
     * `privateChannels` could not be told, so what is there is left out.
     */
    async shown(
      caller: Caller,
      agentId: string,
      privateChannels: readonly string[],
    ) {
      // First: the console lists what is known by then, and no more.
      const known = await Promise.all(
        privateChannels.map((channel) => placeKnown(caller, agentId, channel)),
      );
      const { routines, lookBacks } = await listed(caller, agentId);
      return {
        ids: new Set([...routines, ...lookBacks].map(({ id }) => id)),
        unread: known.includes(false),
      };
    },

    /** The person's own routines with the assistant; none of another agent. */
    async own(workspaceId: string, agentId: string, userId: UserId) {
      const read = await personRoutineStore.ofPerson({
        workspaceId,
        agentId,
        userId,
      });
      return read.flatMap(({ routine }) =>
        routine.state === "on" || routine.state === "paused" ? [routine] : [],
      );
    },

    /** Whether the person may stop a look back someone else asked for. */
    manages: (caller: Caller, agentId: string) =>
      wouldAllow(authorization, caller, "routine.pause", {
        kind: "agent",
        id: agentId,
      }),

    /**
     * `unchanged`: another press moved it there first. `refused` says
     * neither why nor whether there is such a thing. `moved_unposted`: a
     * routine on again whose runs post nothing in its channel.
     */
    async move(
      caller: Caller,
      agentId: string,
      { act, id }: HomeMove,
    ): Promise<"moved" | "moved_unposted" | "unchanged" | "refused"> {
      try {
        const answer = await (act === "follow_up_stop"
          ? followUps.cancel(caller, agentId, id)
          : act === "routine_pause"
            ? routines.pause(caller, id).catch((error: unknown) => {
                if (!refusedBy(error, UNSEEN)) throw error;
                return personRoutines.pause(caller, id);
              })
            : routines.resume(caller, id));
        if (answer.receipt_id === null) return "unchanged";
        return "unposted" in answer && answer.unposted
          ? "moved_unposted"
          : "moved";
      } catch (error) {
        if (refusedBy(error, MOVE_REFUSALS)) return "refused";
        throw error;
      }
    },
  };
}
