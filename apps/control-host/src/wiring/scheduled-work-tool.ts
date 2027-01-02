import type { UserId } from "@werft-ai/contracts";
import {
  agentDoorOf,
  createPostgresFollowUpStore,
  createPostgresScheduledWork,
  lookBackStoppedKey,
  slackAskerOf,
} from "@werft-ai/db";
import {
  askerCaller,
  type ConversationToolTurn,
  createScheduledWorkTool,
  type LookBack,
  type ScheduledWorkAsker,
  type SurfaceAppLookup,
} from "@werft-ai/platform";
import {
  confirmSlackPerson,
  consoleCallerOf,
  slackBotToken,
} from "./chat-slack.ts";
import {
  channelNamedIn,
  consoleScheduledWork,
  hasAssistantIn,
  hasSlackAppIn,
  type ScheduledWorkDeps,
} from "./scheduled-work.ts";
import type { SecretStoreSource } from "./slack-api.ts";

type ToolDeps = Parameters<typeof createScheduledWorkTool>[0];
type SlackPersonDeps = Parameters<typeof confirmSlackPerson>[0];

/**
 * What a person asks an agent in words of its work at set times: who they are
 * is asked of Slack and their link at each call, and what they do is done
 * through the console's own rules.
 */
export function wireScheduledWorkTool(
  deps: Pick<
    ToolDeps,
    | "consoleOrigin"
    | "door"
    | "outsidersIn"
    | "routineCards"
    | "sharingOf"
    | "store"
    | "timeZoneOf"
  > &
    ScheduledWorkDeps &
    Pick<Parameters<typeof channelNamedIn>[0], "channelIdOf"> & {
      appStore: Pick<SurfaceAppLookup, "findForAgent">;
      secrets: SecretStoreSource;
      botApi: SlackPersonDeps["slack"];
      links: SlackPersonDeps["links"];
      logger: SlackPersonDeps["logger"];
    },
) {
  const { db } = deps;
  const stored = createPostgresScheduledWork(db);
  const console = consoleScheduledWork(deps);
  const channelNamed = channelNamedIn(deps);

  /** Who asks, as far as they can be known, and where Werft writes to them. */
  async function personOf(turn: ConversationToolTurn): Promise<
    | (Pick<ScheduledWorkAsker, "standing" | "caller" | "say"> & {
        slackUserId: string | null;
      })
    | null
  > {
    const { workspaceId, agentId, turnId, place, thread, requester } = turn;
    const slackUserId = await slackAskerOf(db, turnId);
    if (slackUserId === null) {
      // Written on the web, where they are signed in, in their own talk.
      return requester.kind === "user" &&
        place.kind === "dm" &&
        requester.id === place.personUserId
        ? {
            standing: "confirmed",
            caller: askerCaller(
              workspaceId,
              { userId: requester.id, auth: null },
              crypto.randomUUID(),
            ),
            say: async () => {},
            slackUserId,
          }
        : null;
    }
    const app = await deps.appStore.findForAgent(workspaceId, agentId);
    // A team's talk is not in Slack: nobody there is asked of it.
    const channel =
      place.kind === "team"
        ? undefined
        : place.kind === "dm"
          ? place.channel
          : place;
    if (channel === undefined || !app?.appId) return null;
    const botToken = await slackBotToken(deps.secrets(), workspaceId, app.id);
    const person =
      botToken === null
        ? ({ kind: "unconfirmed" } as const)
        : await confirmSlackPerson(
            { slack: deps.botApi, links: deps.links, logger: deps.logger },
            { workspaceId, teamId: channel.teamId, slackUserId, botToken },
          );
    const confirmed = person.kind === "confirmed" ? person : null;
    const at = {
      workspaceId,
      agentId,
      teamId: channel.teamId,
      channelId: channel.channelId,
      threadTs: thread?.ts ?? "",
    };
    return {
      standing:
        person.kind === "confirmed" || person.kind === "unconfirmed"
          ? person.kind
          : "unlinked",
      caller: confirmed && consoleCallerOf(confirmed, workspaceId),
      say: (work, what) =>
        stored.say(at, work, {
          ...(what === "stopped"
            ? { stopped: { by: slackUserId, at: new Date() } }
            : {}),
          userId: confirmed?.userId ?? null,
          dedupeKey:
            what === "stopped" && work.kind === "follow_up"
              ? lookBackStoppedKey(work.id)
              : `scheduled-work-${what}:${turnId}:${work.id}`,
        }),
      slackUserId,
    };
  }

  /**
   * Who writes in the agent's talk with its team: on the web alone, where they
   * are signed in. The turn ran because the talk is theirs, and what they do
   * is judged for them again.
   */
  const inTeamTalk = ({
    workspaceId,
    place,
    requester,
  }: ConversationToolTurn): Awaited<ReturnType<typeof personOf>> =>
    place.kind === "team" && requester.kind === "user"
      ? {
          standing: "confirmed",
          caller: askerCaller(
            workspaceId,
            { userId: requester.id, auth: null },
            crypto.randomUUID(),
          ),
          say: async () => {},
          slackUserId: null,
        }
      : null;

  async function askerOf(
    turn: ConversationToolTurn,
  ): Promise<ScheduledWorkAsker | null> {
    const { workspaceId, agentId } = turn;
    const person = inTeamTalk(turn) ?? (await personOf(turn));
    if (person === null) return null;
    const { slackUserId, ...asker } = person;
    const { caller } = asker;
    const userId = (caller?.actor?.userId ?? null) as UserId | null;
    return {
      ...asker,
      asked: ({ askedBy }) =>
        askedBy.id === (askedBy.kind === "user" ? userId : slackUserId),
      shown: async (privateChannels) =>
        caller === null
          ? { ids: new Set(), unread: false }
          : console.shown(caller, agentId, privateChannels),
      manages: async () =>
        caller !== null && (await console.manages(caller, agentId)),
      async stopLookBack(work: LookBack) {
        if (caller !== null && work.askedBy.kind === "user") {
          if (
            !work.public &&
            work.channelId !== null &&
            !(await console.placeKnown(caller, agentId, work.channelId))
          ) {
            return "unavailable";
          }
          const moved = await console.move(caller, agentId, {
            act: "follow_up_stop",
            id: work.id,
          });
          return moved === "moved"
            ? "stopped"
            : moved === "unchanged"
              ? "already_stopped"
              : "out_of_sight";
        }
        // Asked for by the Slack account alone, which no console knows.
        const ended = await createPostgresFollowUpStore(db).cancelAtomic({
          workspaceId,
          target: { id: work.id },
          by: { kind: "person", userId },
        });
        return ended === null ? "already_stopped" : "stopped";
      },
    };
  }

  return {
    ...createScheduledWorkTool({
      store: deps.store,
      door: deps.door,
      sharingOf: deps.sharingOf,
      outsidersIn: deps.outsidersIn,
      timeZoneOf: deps.timeZoneOf,
      routineCards: deps.routineCards,
      consoleOrigin: deps.consoleOrigin,
      channelName: async ({ workspaceId, agentId, requester }, channelId) => {
        const channel = await deps.startChannels.named({
          workspaceId,
          agentId,
          channelId,
          viewerUserId: requester.kind === "user" ? requester.id : null,
        });
        return channel?.name ?? null;
      },
      askerOf,
      ofAssistant: ({ workspaceId, agentId }) =>
        agentDoorOf(db).assistant(workspaceId, agentId),
      channelNamed: (turn, caller, name) =>
        channelNamed(turn, caller.actor?.userId ?? null, name),
      talkTeamOf: stored.talkTeamOf,
      hasAssistant: hasAssistantIn(db),
      hasSlackApp: hasSlackAppIn(deps.appStore),
      workOf: async ({ workspaceId, agentId }) => [
        ...(await stored.routines(workspaceId, agentId)),
        ...(console.lookBacksOn
          ? await stored.lookBacks(workspaceId, agentId)
          : []),
      ],
    }),
    /** Who says to stop something, for the tools beside it. */
    personOf,
  };
}
