import {
  createHandoffSaidStops,
  createPostgresAssistantRoutineCalls,
  createPostgresScheduledWork,
  createPostgresSessionStops,
  createPostgresWorkReadStore,
  type Database,
} from "@werft-ai/db";
import { worksForMention } from "@werft-ai/db/github-work";
import {
  askerCaller,
  createSessionStop,
  createWorkStops,
  sessionRoutinesPart,
  sessionStopWorkPart,
  type WerftMcpCall,
  type WerftMcpPart,
} from "@werft-ai/platform";
import {
  channelNamedIn,
  consoleScheduledWork,
  hasAssistantIn,
  hasSlackAppIn,
  type ScheduledWorkDeps,
} from "./scheduled-work.ts";
import {
  type SlackTimeZoneDeps,
  turnClockNotes,
  waitAskerTimeZoneOf,
} from "./slack-time-zone.ts";

type PartDeps = Parameters<typeof sessionRoutinesPart>[0];

/** What stops work in words, by the console's own way. */
export const wireWorkStops = ({
  db,
  authorization,
  interrupts,
}: Omit<Parameters<typeof createSessionStop>[0], "stops"> & {
  db: Database;
}) =>
  createWorkStops({
    sessions: createSessionStop({
      authorization,
      stops: createPostgresSessionStops(db),
      interrupts,
    }),
    handoffs: createHandoffSaidStops(db),
    authorization,
  });

/**
 * What a session's person asks its agent in words: of the agent's routines,
 * and to stop what it handed on.
 */
export function saidWorkParts(
  { channelIdOf }: Pick<Parameters<typeof channelNamedIn>[0], "channelIdOf">,
  deps: ScheduledWorkDeps &
    SlackTimeZoneDeps &
    Pick<PartDeps, "cards" | "consoleOrigin" | "readers"> &
    Pick<Parameters<typeof sessionStopWorkPart>[0], "handoffs" | "stops">,
): WerftMcpPart[] {
  const { db, readers } = deps;
  const stored = createPostgresScheduledWork(db);
  const console = consoleScheduledWork(deps);
  const channelNamed = channelNamedIn({ ...deps, channelIdOf });
  const clock = turnClockNotes(deps);
  const zoneOf = waitAskerTimeZoneOf(deps);
  const reads = createPostgresWorkReadStore(db);
  const callerOf: PartDeps["callerOf"] = (workspaceId, userId, requestId) =>
    askerCaller(workspaceId, { userId, auth: null }, requestId);
  const assistant = createPostgresAssistantRoutineCalls(db);
  const parts = [
    sessionRoutinesPart({
      cards: deps.cards,
      reads,
      readers,
      routinesOf: ({ workspaceId, agentId }) =>
        stored.routines(workspaceId, agentId),
      shownTo: ({ workspaceId, agentId, userId }, privateChannels) =>
        console.shown(
          callerOf(workspaceId, userId, crypto.randomUUID()),
          agentId,
          privateChannels,
        ),
      threadOf: stored.threadOf,
      talkTeamOf: stored.talkTeamOf,
      inTeamTalk: stored.inTeamTalk,
      channelName: async ({ workspaceId, agentId, userId }, channelId) =>
        (
          await deps.startChannels.named({
            workspaceId,
            agentId,
            channelId,
            viewerUserId: userId,
          })
        )?.name ?? null,
      timeZoneOf: async ({ workspaceId, agentId, userId }, call) =>
        (await clock.zoneOfSessionCall(call)) ??
        zoneOf({
          workspaceId,
          agentId,
          askedBy: { kind: "user", id: userId },
        }),
      channelNamed: ({ userId, ...agent }, name) =>
        channelNamed(agent, userId, name),
      hasAssistant: hasAssistantIn(db),
      hasSlackApp: hasSlackAppIn(deps.appStore),
      callerOf,
      consoleOrigin: deps.consoleOrigin,
    }),
    sessionStopWorkPart({
      stops: deps.stops,
      handoffs: deps.handoffs,
      reads,
      readers,
      callerOf,
    }),
  ];
  // The assistant has tools of its own for its person's routines, and hands
  // no work on that could be stopped. A comment on GitHub has neither: both
  // are asked for in Slack or the console.
  return parts.map(({ tools = [], ...part }) => ({
    ...part,
    tools: tools.map((tool) => ({
      ...tool,
      availableTo: async (call: WerftMcpCall) =>
        !(await assistant.availableTo(call.sessionId)) &&
        !(await worksForMention(db, call.sessionId)) &&
        (tool.availableTo === undefined || (await tool.availableTo(call))),
    })),
  }));
}
