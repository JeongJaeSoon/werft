import {
  isChannelThread,
  type ListSessionsResponse,
  listSessionsQuerySchema,
  parseUserId,
  type RoutineSchedule,
  sessionStateOf,
  slackMessageUrl,
} from "@werft-ai/contracts";
import {
  agentDoorOf,
  createPostgresGitHubOAuthStore,
  createPostgresPendingRequests,
  createPostgresSecretStore,
  createPostgresSlackAppStore,
  createPostgresSlackHomePlaces,
  createPostgresSlackOutboxStore,
  departedMembers,
  openTurnsSince,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type Caller,
  connectPathOf,
  createRequestsWaitingOn,
  type GitHubOAuthStore,
  routineNameFor,
  type SecretBox,
  type SessionService,
  type SurfaceProgressLink,
  wouldAllow,
} from "@werft-ai/platform";
import {
  consoleCallerOf,
  createSlackBotApi,
  type HomeAt,
  type HomePlace,
  type HomeRunning,
  type HomeScheduled,
  type HomeWaiting,
  type SlackHome,
  sessionUrl,
} from "./chat-slack.ts";
import { wireCompanyMasking } from "./masking-rules.ts";
import {
  consoleScheduledWork,
  MOVE_REFUSALS,
  refusedBy,
  type ScheduledWorkDeps,
} from "./scheduled-work.ts";
import { slackHomeTabs, wireLinkedAccounts } from "./slack-home-tabs.ts";
import { slackStartChannels } from "./slack-start-channels.ts";
import { wireAccountNotices } from "./waits.ts";

const ANSWER_REFUSALS = new Set(["NOT_FOUND", "REQUEST_EXPIRED"]);

type HomeDeps = Parameters<typeof slackHome>[0];
type StartedSession = ListSessionsResponse["items"][number];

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
export function slackHome(
  deps: ScheduledWorkDeps & {
    sessions: Pick<SessionService, "listSessions">;
    /** Whether the workspace is set up to link GitHub accounts. */
    githubOAuth: Pick<GitHubOAuthStore, "client">;
    consoleOrigin: string | null;
    logger: Pick<StructuredLogger, "warn">;
  },
): SlackHome {
  const { db, authorization } = deps;
  const { checked } = wireCompanyMasking(db);
  const places = createPostgresSlackHomePlaces(db);
  const outbox = createPostgresSlackOutboxStore(db);
  const waitingOn = createRequestsWaitingOn({
    authorization,
    store: createPostgresPendingRequests(db),
    departed: (workspaceId, userIds) =>
      departedMembers(db, workspaceId, userIds),
  });
  const accountNotices = wireAccountNotices(db, authorization);
  const scheduledWork = consoleScheduledWork(deps);
  const linkedAccounts = wireLinkedAccounts(deps);
  const webUrl = (sessionId: string) =>
    sessionUrl(deps.consoleOrigin, sessionId) ?? null;

  async function waiting(caller: Caller, at: HomeAt): Promise<HomeWaiting[]> {
    const open = await waitingOn(caller, {
      agentId: at.agentId,
      calls: (text) => text.includes(`<@${at.slackUserId}>`),
    });
    const sessionIds = [...new Set(open.map(({ sessionId }) => sessionId))];
    const [cards, threads, attached] = await Promise.all([
      places.cardsOf(
        at.agentId,
        open.map(({ sessionId, request }) => ({
          sessionId,
          requestId: request.request_id,
        })),
      ),
      places.threadsOf(at.agentId, sessionIds),
      places.attachedChannelsOf(at.agentId, sessionIds),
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
          place: placeOf(
            card?.channelId ??
              threads.get(sessionId)?.channelId ??
              attached.get(sessionId),
          ),
          askedAt: new Date(request.created_at),
          onCard,
          webUrl: webUrl(sessionId),
        };
      }),
    );
  }

  const accountsNeeded = async (
    caller: Caller,
    at: HomeAt,
  ): Promise<HomeWaiting[]> =>
    (await accountNotices.waitingOn(caller, at.agentId)).map(
      ({ account, channelId, ...one }) => ({
        ...one,
        kind: "account",
        place: placeOf(channelId),
        connectUrl:
          account === null || deps.consoleOrigin === null
            ? null
            : new URL(
                connectPathOf(account, at.agentId, one.serverName),
                deps.consoleOrigin,
              ).toString(),
      }),
    );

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
    const [threads, attached, open] = await Promise.all([
      places.threadsOf(at.agentId, ids),
      places.attachedChannelsOf(at.agentId, ids),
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
    // What was asked to stop leaves the list at the press, not once it ends.
    const going = sessions.filter(({ id }) => !open.get(id)?.stopping);
    return Promise.all(
      going.map(async (session) => {
        const link = threads.get(session.id);
        const web = webUrl(session.id);
        return {
          sessionId: session.id,
          title: session.title,
          place: placeOf(link?.channelId ?? attached.get(session.id)),
          state: session.state ?? sessionStateOf(session),
          since:
            session.status === "queued"
              ? null
              : (open.get(session.id)?.since ?? new Date(session.created_at)),
          // An attached session goes on, and is stopped, on the web alone; one
          // moved to a code channel goes on there, not where it began.
          permalink:
            attached.has(session.id) && web !== null
              ? null
              : link !== undefined && isChannelThread(link.threadId)
                ? slackMessageUrl(link.channelId, link.threadId)
                : session.slack_permalink,
          webUrl: web,
          stopLinkId: await stopLinkOf(session.id, link),
        };
      }),
    );
  }

  /**
   * Reads who is in the private channels the person's work stands in, for the
   * lists take only what is known by then and leave the rest out. False when
   * Slack did not say of one.
   */
  async function channelsRead(at: HomeAt, userId: string): Promise<boolean> {
    const { workspaceId } = at;
    const channels = await places.privateChannelsOf({
      workspaceId,
      agentId: at.agentId,
      userId,
      lookBacks: scheduledWork.lookBacksOn,
    });
    const answers = await Promise.all(
      channels.map(({ agentId, channelId }) =>
        deps.channelMembers.answerMembership({
          workspaceId,
          agentId,
          channelId,
          userId,
        }),
      ),
    );
    return answers.every((one) => one === "member" || one === "not_member");
  }

  /** What the person made or asked for of what the console lists for them. */
  async function scheduled(
    caller: Caller,
    at: HomeAt,
    userId: string,
  ): Promise<HomeScheduled[]> {
    const [{ routines, lookBacks }, own] = await Promise.all([
      scheduledWork.listed(caller, at.agentId),
      scheduledWork.own(at.workspaceId, at.agentId, parseUserId(userId)),
    ]);
    const named = await Promise.all(
      own.map(
        async (routine) =>
          [
            routine,
            await routineNameFor(
              checked,
              at.workspaceId,
              {
                name: routine.name,
                nameShownTo: routine.nameHiddenFromWriter ? null : userId,
              },
              userId,
            ),
          ] as const,
      ),
    );
    return [
      ...named.map(([routine, name]) => ({
        kind: "routine" as const,
        id: routine.id,
        name,
        channelId: null,
        schedule: routine.schedule,
        timeZone: routine.timeZone,
        paused: routine.state === "paused",
        // Started again on the web, where all of it is read.
        may: { pause: true, resume: false },
      })),
      ...routines
        .filter((routine) => routine.created_by_user_id === userId)
        .map((routine) => ({
          kind: "routine" as const,
          id: routine.id,
          name: routine.name,
          channelId: routine.channel_id,
          // As the store read it: the wire's type alone forgets that.
          schedule: routine.schedule as RoutineSchedule,
          timeZone: routine.time_zone,
          paused: routine.state === "paused",
          may: {
            pause: routine.allowed?.pause ?? false,
            resume: routine.allowed?.resume ?? false,
          },
        })),
      ...lookBacks
        .filter(
          ({ asked_by }) =>
            asked_by.kind === "user" && asked_by.user_id === userId,
        )
        .map((one) => ({
          kind: "follow_up" as const,
          id: one.id,
          note: one.note,
          channelId: one.slack_thread?.channel_id ?? null,
          dueAt: new Date(one.due_at),
        })),
    ];
  }

  return {
    async work(person, at) {
      const caller = consoleCallerOf(person, at.workspaceId);
      const read = await channelsRead(at, person.userId);
      const [asks, accounts, runs, times, ofAssistant] = await Promise.all([
        waiting(caller, at),
        accountsNeeded(caller, at),
        running(caller, at),
        scheduled(caller, at, person.userId),
        agentDoorOf(deps.db).assistant(at.workspaceId, at.agentId),
      ]);
      const held = new Set(asks.map(({ sessionId }) => sessionId));
      return {
        // As the web's inbox has them: requests, then accounts.
        waiting: [...asks, ...accounts],
        running: runs.filter(({ sessionId }) => !held.has(sessionId)),
        scheduled: times,
        unread: !read,
        ofAssistant,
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

    async answerAccount(person, at, askId, answer) {
      try {
        await accountNotices.answer(
          consoleCallerOf(person, at.workspaceId),
          askId,
          answer,
        );
        return "taken";
      } catch (error) {
        if (refusedBy(error, ANSWER_REFUSALS)) return "refused";
        throw error;
      }
    },

    codeChannels: places.codeChannelsOf,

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

    move: (person, at, move) =>
      scheduledWork.move(
        consoleCallerOf(person, at.workspaceId),
        at.agentId,
        move,
      ),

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

    redraw: slackHomeTabs(deps).redraw,
  };
}

/** The Home tab of the slack role, which draws it, over its own stores. */
export const slackRoleHome = ({
  secretKey,
  slackCalls,
  ...deps
}: Omit<HomeDeps, "githubOAuth" | "startChannels" | "logger"> & {
  secretKey: SecretBox;
  /** Where the Slack Web API is, and what sends to it when the role gives one. */
  slackCalls: Parameters<typeof createSlackBotApi>[0];
  logger: StructuredLogger;
}) =>
  slackHome({
    ...deps,
    githubOAuth: createPostgresGitHubOAuthStore(deps.db, secretKey),
    startChannels: slackStartChannels({
      api: createSlackBotApi(slackCalls),
      appStore: createPostgresSlackAppStore(deps.db, secretKey),
      secrets: () => createPostgresSecretStore(deps.db, secretKey),
      members: deps.channelMembers,
      logger: deps.logger,
    }),
  });
