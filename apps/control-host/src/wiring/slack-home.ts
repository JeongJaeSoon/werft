import {
  type ListSessionsResponse,
  listSessionsQuerySchema,
  type RoutineSchedule,
} from "@werft-ai/contracts";
import { listFollowUpsQuerySchema } from "@werft-ai/contracts/follow-ups-api";
import {
  createPostgresAgentGitHubStore,
  createPostgresAgentStore,
  createPostgresAgentWorkspaceMcpStore,
  createPostgresFollowUpStore,
  createPostgresGitHubOAuthStore,
  createPostgresLinkedAccountStore,
  createPostgresPendingRequests,
  createPostgresRoutineStore,
  createPostgresSlackHomePlaces,
  createPostgresSlackInboundEventStore,
  createPostgresSlackOutboxStore,
  createPostgresSurfaceBindingStore,
  type Database,
  departedMembers,
  openTurnsSince,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type AuthorizationPolicy,
  type Caller,
  type ChannelMemberCheckable,
  createConversationFollowUpService,
  createLinkedAccountService,
  createRequestsWaitingOn,
  createRoutineService,
  FOLLOW_UP_WAKING,
  type GitHubOAuthStore,
  type SecretKey,
  type SessionService,
  SessionServiceError,
  type SurfaceInboundEventStore,
  type SurfaceProgressLink,
  wouldAllow,
} from "@werft-ai/platform";
import {
  consoleCallerOf,
  type HomeAt,
  type HomePlace,
  type HomeRunning,
  type HomeScheduled,
  type HomeWaiting,
  type SlackHome,
  sessionUrl,
} from "./chat-slack.ts";
import { slackHomeTabs } from "./slack-home-tabs.ts";

type HomeDeps = Parameters<typeof slackHome>[0];
type StartedSession = ListSessionsResponse["items"][number];

// What a move is refused with, whatever the reason: that the person may not,
// that there is no such thing, or that it is past.
const MOVE_REFUSALS: ReadonlySet<string> = new Set([
  "FORBIDDEN",
  "NOT_FOUND",
  "BAD_REQUEST",
]);

const refusedBy = (error: unknown, codes: ReadonlySet<string>) =>
  error instanceof SessionServiceError && codes.has(error.code);

const placeOf = (channelId: string | undefined): HomePlace =>
  channelId === undefined
    ? { kind: "web" }
    : channelId.startsWith("D")
      ? { kind: "dm" }
      : { kind: "channel", channelId };

/**
 * What the Home tab shows a confirmed person of an agent, and what its buttons
 * do for them: all through the console's own services, as that person, so the
 * tab names and moves nothing the console would not. Both the slack role,
 * which draws the tab, and the api role, which takes its presses, use it.
 */
export function slackHome(deps: {
  db: Database;
  authorization: AuthorizationPolicy;
  sessions: Pick<SessionService, "listSessions">;
  /** Whether the person is in a private channel they turn a routine on in. */
  channelMembers: Pick<
    ChannelMemberCheckable,
    "answerMembership" | "cachedMembership"
  >;
  inbox: Pick<SurfaceInboundEventStore, "record">;
  /** Whether the workspace is set up to link GitHub accounts. */
  githubOAuth: Pick<GitHubOAuthStore, "client">;
  consoleOrigin: string | null;
  logger: Pick<StructuredLogger, "warn">;
  /** Whether a look back wakes its agent now; tests alone name another. */
  followUps?: typeof FOLLOW_UP_WAKING;
}): SlackHome {
  const { db, authorization } = deps;
  const followUpsOn = (deps.followUps ?? FOLLOW_UP_WAKING) === "on";
  const places = createPostgresSlackHomePlaces(db);
  const outbox = createPostgresSlackOutboxStore(db);
  const waitingOn = createRequestsWaitingOn({
    authorization,
    store: createPostgresPendingRequests(db),
    departed: (workspaceId, userIds) =>
      departedMembers(db, workspaceId, userIds),
  });
  const routines = createRoutineService({
    authorization,
    store: createPostgresRoutineStore(db),
    bindings: createPostgresSurfaceBindingStore(db),
    github: createPostgresAgentGitHubStore(db),
    workspaceMcp: createPostgresAgentWorkspaceMcpStore(db),
    members: deps.channelMembers,
    // Only a new routine asks these, and none is made here.
    threads: { find: async () => "unavailable" },
    sharingOf: async () => null,
    watchChannel: async () => "not_in_channel",
  });
  const followUps = createConversationFollowUpService({
    authorization,
    agents: createPostgresAgentStore(db),
    store: createPostgresFollowUpStore(db),
  });
  const tabs = slackHomeTabs(deps);
  const linkedAccounts = createLinkedAccountService({
    authorization,
    store: createPostgresLinkedAccountStore(db),
    changed: tabs.redrawAll,
  });
  const webUrl = (sessionId: string) =>
    sessionUrl(deps.consoleOrigin, sessionId) ?? null;

  async function waiting(caller: Caller, at: HomeAt): Promise<HomeWaiting[]> {
    const open = await waitingOn(caller, {
      agentId: at.agentId,
      calls: (text) => text.includes(`<@${at.slackUserId}>`),
    });
    const sessionIds = [...new Set(open.map(({ sessionId }) => sessionId))];
    const [cards, threads] = await Promise.all([
      places.cardsOf(
        at.agentId,
        open.map(({ sessionId, request }) => ({
          sessionId,
          requestId: request.request_id,
        })),
      ),
      places.threadsOf(at.agentId, sessionIds),
    ]);
    const cardOf = new Map(cards.map((card) => [card.requestId, card]));
    return Promise.all(
      open.map(async ({ sessionId, sessionTitle, request }) => {
        const requestId = request.request_id;
        const card = cardOf.get(requestId);
        // Shared from a DM, a session's requests are answered on the web.
        const onCard =
          card !== undefined &&
          (!card.channelId.startsWith("D") ||
            (await outbox.promptCard({ sessionId, ...card }))?.sessionShared ===
              false);
        return {
          sessionId,
          requestId,
          kind: request.kind,
          text:
            request.kind === "question"
              ? (request.questions[0]?.prompt ?? null)
              : sessionTitle,
          place: placeOf(card?.channelId ?? threads.get(sessionId)?.channelId),
          askedAt: new Date(request.created_at),
          onCard,
          webUrl: webUrl(sessionId),
        };
      }),
    );
  }

  /** What the person started and has not ended, of every page. */
  async function started(caller: Caller, at: HomeAt) {
    const items: StartedSession[] = [];
    let cursor: string | undefined;
    do {
      const page = await deps.sessions.listSessions(
        caller,
        listSessionsQuerySchema.parse({
          relation: "started",
          agent_id: at.agentId,
          status: "queued,running,needs_input",
          limit: 100,
          ...(cursor === undefined ? {} : { cursor }),
        }),
      );
      items.push(...page.items);
      cursor = page.next_cursor ?? undefined;
    } while (cursor !== undefined);
    return items;
  }

  async function running(caller: Caller, at: HomeAt): Promise<HomeRunning[]> {
    const sessions = await started(caller, at);
    const ids = sessions.map(({ id }) => id);
    const [threads, since] = await Promise.all([
      places.threadsOf(at.agentId, ids),
      openTurnsSince(db, ids),
    ]);
    const stopLinkOf = async (id: string, link?: SurfaceProgressLink) =>
      link !== undefined &&
      (await wouldAllow(authorization, caller, "session.control", {
        kind: "session",
        id,
        session_act: "interrupt",
      }))
        ? link.id
        : null;
    return Promise.all(
      sessions.map(async (session) => {
        const link = threads.get(session.id);
        return {
          sessionId: session.id,
          title: session.title,
          place: placeOf(link?.channelId),
          since: since.get(session.id) ?? new Date(session.created_at),
          permalink: session.slack_permalink,
          webUrl: webUrl(session.id),
          stopLinkId: await stopLinkOf(session.id, link),
        };
      }),
    );
  }

  async function routinesOf(
    caller: Caller,
    at: HomeAt,
    userId: string,
  ): Promise<HomeScheduled[]> {
    const { items } = await routines.list(caller, at.agentId);
    return items.flatMap((routine) =>
      routine.created_by_user_id === userId && routine.state !== "ended"
        ? [
            {
              kind: "routine" as const,
              id: routine.id,
              name: routine.name,
              channelId: routine.channel_id,
              // As the store read it: the wire's type alone forgets that.
              schedule: routine.schedule as RoutineSchedule,
              paused: routine.state === "paused",
              may: {
                pause: routine.allowed?.pause ?? false,
                resume: routine.allowed?.resume ?? false,
              },
            },
          ]
        : [],
    );
  }

  /** None until they wake their agent: a promise nobody keeps is not shown. */
  async function looksBack(
    caller: Caller,
    at: HomeAt,
    userId: string,
  ): Promise<HomeScheduled[]> {
    if (!followUpsOn) return [];
    const mine: HomeScheduled[] = [];
    let cursor: string | undefined;
    do {
      const page = await followUps.list(
        caller,
        at.agentId,
        listFollowUpsQuerySchema.parse({
          state: "pending",
          limit: 100,
          ...(cursor === undefined ? {} : { cursor }),
        }),
      );
      for (const one of page.items) {
        if (one.asked_by.kind !== "user" || one.asked_by.user_id !== userId) {
          continue;
        }
        mine.push({
          kind: "follow_up",
          id: one.id,
          note: one.note,
          channelId: one.slack_thread?.channel_id ?? null,
          dueAt: new Date(one.due_at),
        });
      }
      cursor = page.next_cursor ?? undefined;
    } while (cursor !== undefined);
    return mine;
  }

  async function scheduled(
    caller: Caller,
    at: HomeAt,
    userId: string,
  ): Promise<HomeScheduled[]> {
    try {
      const [routines, backs] = await Promise.all([
        routinesOf(caller, at, userId),
        looksBack(caller, at, userId),
      ]);
      return [...routines, ...backs];
    } catch (error) {
      // One who may not see the agent itself may still have work with it.
      if (refusedBy(error, new Set(["FORBIDDEN", "NOT_FOUND"]))) return [];
      throw error;
    }
  }

  return {
    async work(person, at) {
      const caller = consoleCallerOf(person, at.workspaceId);
      const [asks, runs, times] = await Promise.all([
        waiting(caller, at),
        running(caller, at),
        scheduled(caller, at, person.userId),
      ]);
      const held = new Set(asks.map(({ sessionId }) => sessionId));
      return {
        waiting: asks,
        running: runs.filter(({ sessionId }) => !held.has(sessionId)),
        scheduled: times,
      };
    },

    async accounts(person, at) {
      const [{ items }, github] = await Promise.all([
        linkedAccounts.listLinkedAccounts(
          consoleCallerOf(person, at.workspaceId),
        ),
        // The console sends the person to GitHub and takes them back.
        deps.consoleOrigin === null
          ? null
          : deps.githubOAuth.client(at.workspaceId),
      ]);
      const live = items.filter(({ status }) => status === "active");
      const accountOf = (found: (typeof live)[number] | undefined) =>
        found === undefined
          ? null
          : {
              id: found.id,
              name: found.external_user_name,
              tenant:
                found.provider === "slack" ? found.external_tenant_name : null,
            };
      return {
        slack: accountOf(
          live.find(
            (one) =>
              one.provider === "slack" && one.external_tenant === at.teamId,
          ),
        ),
        github: accountOf(live.find((one) => one.provider === "github")),
        githubLinkable: github !== null,
      };
    },

    async cardOf(agentId, { s: sessionId, r: requestId }) {
      const [card] = await places.cardsOf(agentId, [{ sessionId, requestId }]);
      if (card === undefined) return null;
      const [asked, posted] = await Promise.all([
        places.askedOf({ sessionId, requestId }),
        outbox.promptCard({ sessionId, ...card }),
      ]);
      return asked === null
        ? null
        : {
            channelId: card.channelId,
            threadTs: card.threadTs,
            messageTs: card.messageTs,
            asked,
            conversationScope: posted?.conversationScope ?? null,
          };
    },

    async move(person, at, { act, id }) {
      const caller = consoleCallerOf(person, at.workspaceId);
      try {
        switch (act) {
          case "routine_pause":
            await routines.pause(caller, id);
            break;
          case "routine_resume":
            await routines.resume(caller, id);
            break;
          case "follow_up_stop":
            await followUps.cancel(caller, at.agentId, id);
        }
        return "moved";
      } catch (error) {
        if (refusedBy(error, MOVE_REFUSALS)) return "refused";
        throw error;
      }
    },

    async unlink(person, at, linkedAccountId) {
      try {
        await linkedAccounts.unlinkAccount(
          consoleCallerOf(person, at.workspaceId),
          linkedAccountId,
        );
        return "unlinked";
      } catch (error) {
        if (refusedBy(error, MOVE_REFUSALS)) return "refused";
        throw error;
      }
    },

    redraw: tabs.redraw,
  };
}

/** The Home tab of the slack role, which draws it, over its own stores. */
export const slackRoleHome = (
  deps: Omit<HomeDeps, "inbox" | "githubOAuth"> & {
    secretKey: SecretKey | null;
  },
) =>
  slackHome({
    ...deps,
    inbox: createPostgresSlackInboundEventStore(deps.db),
    githubOAuth: createPostgresGitHubOAuthStore(deps.db, deps.secretKey),
  });
