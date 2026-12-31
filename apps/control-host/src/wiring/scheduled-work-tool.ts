import type { UserId } from "@werft-ai/contracts";
import {
  createPostgresFollowUpStore,
  createPostgresScheduledWork,
  lookBackStoppedKey,
  slackAskerOf,
} from "@werft-ai/db";
import {
  type ConversationToolTurn,
  createScheduledWorkTool,
  type ScheduledWorkAsker,
  type SurfaceAppLookup,
} from "@werft-ai/platform";
import {
  confirmSlackPerson,
  consoleCallerOf,
  slackBotToken,
} from "./chat-slack.ts";
import { consoleScheduledWork } from "./scheduled-work.ts";
import { slackRoutinePauser } from "./slack-routine-pause.ts";

type ToolDeps = Parameters<typeof createScheduledWorkTool>[0];
type PauserDeps = Parameters<typeof slackRoutinePauser>[0];

/**
 * What a person asks an agent in words of its work at set times: who they are
 * is asked of Slack and their link at each call, and what they stop is stopped
 * through the button's own rule, as if they had pressed it where they wrote.
 */
export function wireScheduledWorkTool(
  deps: Pick<
    ToolDeps,
    "store" | "door" | "sharingOf" | "outsidersIn" | "timeZoneOf"
  > &
    PauserDeps & {
      appStore: Pick<SurfaceAppLookup, "findForAgent">;
    },
) {
  const { db } = deps;
  const stored = createPostgresScheduledWork(db);
  const console = consoleScheduledWork(deps);
  const pauser = slackRoutinePauser(deps);

  async function askerOf(
    turn: ConversationToolTurn,
  ): Promise<ScheduledWorkAsker | null> {
    const { workspaceId, agentId, turnId, place, thread } = turn;
    const slackUserId = await slackAskerOf(db, turnId);
    const app = await deps.appStore.findForAgent(workspaceId, agentId);
    // A team's talk is not in Slack: nobody there is asked of it.
    const channel =
      place.kind === "team"
        ? undefined
        : place.kind === "dm"
          ? place.channel
          : place;
    if (slackUserId === null || channel === undefined || !app?.appId) {
      return null;
    }
    const { appId } = app;
    const botToken = await slackBotToken(deps.secrets(), workspaceId, app.id);
    const person =
      botToken === null
        ? ({ kind: "unconfirmed" } as const)
        : await confirmSlackPerson(
            { slack: deps.botApi, links: deps.links, logger: deps.logger },
            { workspaceId, teamId: channel.teamId, slackUserId, botToken },
          );
    const confirmed = person.kind === "confirmed" ? person : null;
    const caller = confirmed && consoleCallerOf(confirmed, workspaceId);
    const at = {
      workspaceId,
      agentId,
      teamId: channel.teamId,
      channelId: channel.channelId,
      threadTs: thread?.ts ?? "",
    };
    /** Whether Slack says if they are in the channel, and has it read. */
    const placeKnown = async (channelId: string) => {
      if (confirmed === null) return false;
      const { userId } = confirmed;
      const answer = await deps.channelMembers.answerMembership({
        workspaceId,
        agentId,
        channelId,
        userId,
      });
      return answer === "member" || answer === "not_member";
    };
    const asked: ScheduledWorkAsker["asked"] = ({ askedBy }) =>
      askedBy.id ===
      (askedBy.kind === "user" ? confirmed?.userId : slackUserId);
    return {
      standing:
        person.kind === "confirmed" || person.kind === "unconfirmed"
          ? person.kind
          : "unlinked",
      asked,
      async shown(privateChannels) {
        if (caller === null) return { ids: new Set(), unread: false };
        // First: the console lists what is known by then, and no more.
        const known = await Promise.all(privateChannels.map(placeKnown));
        const { routines, lookBacks } = await console.listed(caller, agentId);
        return {
          ids: new Set([...routines, ...lookBacks].map(({ id }) => id)),
          unread: known.includes(false),
        };
      },
      manages: async () =>
        caller !== null && (await console.manages(caller, agentId)),
      async stop(work) {
        if (work.kind === "follow_up") {
          if (caller !== null && work.askedBy.kind === "user") {
            if (
              !work.public &&
              work.channelId !== null &&
              !(await placeKnown(work.channelId))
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
            by: {
              kind: "person",
              userId: (confirmed?.userId ?? null) as UserId | null,
            },
          });
          return ended === null ? "already_stopped" : "stopped";
        }
        const paused = await pauser.pause({
          ...at,
          slackAppId: app.id,
          appId,
          slackUserId,
          // Said, not pressed: no run's line is meant.
          messageTs: "",
          routineId: work.id,
        });
        switch (paused) {
          case "paused":
            return "stopped";
          case "already_paused":
            return "already_stopped";
          case "unavailable":
            return confirmed === null ? "refused" : "unavailable";
          default:
            return "refused";
        }
      },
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
    };
  }

  return createScheduledWorkTool({
    store: deps.store,
    door: deps.door,
    sharingOf: deps.sharingOf,
    outsidersIn: deps.outsidersIn,
    timeZoneOf: deps.timeZoneOf,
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
    workOf: async ({ workspaceId, agentId }) => [
      ...(await stored.routines(workspaceId, agentId)),
      ...(console.lookBacksOn
        ? await stored.lookBacks(workspaceId, agentId)
        : []),
    ],
  });
}
