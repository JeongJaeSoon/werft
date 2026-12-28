import { type Database, slackAskerOf, slackIdOfWaitAsker } from "@werft-ai/db";
import {
  clockOfConversationTurn,
  clockOfSessionTurn,
  type TurnClockRead,
} from "@werft-ai/db/turn-clock";
import {
  type ConversationToolTurn,
  clockNote,
  type WaitAskerTimeZone,
} from "@werft-ai/platform";
import { agentSlackBotToken, type SlackTimeZoneApi } from "./chat-slack.ts";
import type { SecretStoreSource } from "./slack-api.ts";

export type SlackTimeZoneDeps = {
  db: Database;
  appStore: Parameters<typeof agentSlackBotToken>[0]["apps"];
  secrets: SecretStoreSource;
  slack: SlackTimeZoneApi;
  logger: { warn(message: string, fields: Record<string, unknown>): void };
};

/** The zone in the person's Slack profile; null when Slack does not say. */
async function profileTimeZone(
  deps: SlackTimeZoneDeps,
  { workspaceId, agentId }: { workspaceId: string; agentId: string },
  slackUserIdOf: () => Promise<string | null>,
  failed: { message: string; fields: Record<string, unknown> },
): Promise<string | null> {
  const slackUserId = await slackUserIdOf();
  if (slackUserId === null) return null;
  try {
    const token = await agentSlackBotToken(
      { apps: deps.appStore, secrets: deps.secrets() },
      workspaceId,
      agentId,
    );
    return token === null
      ? null
      : await deps.slack.timeZoneOf(token, slackUserId);
  } catch (error) {
    deps.logger.warn(failed.message, {
      ...failed.fields,
      error: error instanceof Error ? error.name : "error",
    });
    return null;
  }
}

/**
 * The time zone in the Slack profile of whoever a turn answers; null for a
 * turn no Slack message asked for, and when Slack does not say.
 */
export const slackTimeZoneOf =
  (deps: SlackTimeZoneDeps) =>
  (turn: ConversationToolTurn): Promise<string | null> =>
    profileTimeZone(deps, turn, () => slackAskerOf(deps.db, turn.turnId), {
      message: "Slack time zone not read for a routine",
      fields: { turn_id: turn.turnId },
    });

/** The same of the person a wait or a follow-up is for, by their linked Slack account. */
export const waitAskerTimeZoneOf =
  (deps: SlackTimeZoneDeps): WaitAskerTimeZone =>
  (asker) =>
    profileTimeZone(deps, asker, () => slackIdOfWaitAsker(deps.db, asker), {
      message: "Slack time zone not read for a wait, a reminder or a turn",
      fields: { agent_id: asker.agentId },
    });

/** How long a turn waits for Slack to say a person's zone. */
const TURN_ZONE_WAIT_MS = 2_000;

/**
 * What a turn is told of the time as it is handed out, on the clock of its
 * routine or its person; in UTC when that is no one's, or not known in time.
 * Beside it, the zone of that clock, for the days a turn is told later.
 */
export function turnClockNotes(
  deps: SlackTimeZoneDeps & { now?: () => Date; zoneWaitMs?: number },
) {
  const personZone = waitAskerTimeZoneOf(deps);
  const zoneOn = async (
    reading: Promise<TurnClockRead>,
    turn: { session_id?: string; turn_id: string },
  ): Promise<string | null> => {
    const zone = reading
      .then((clock) => {
        if (clock === "turn_not_found") {
          deps.logger.warn("Turn not found for its time zone: told UTC", turn);
          return null;
        }
        if (clock === null) return null;
        return "timeZone" in clock ? clock.timeZone : personZone(clock.person);
      })
      .catch((error: unknown) => {
        deps.logger.warn("Time zone of a turn not read", {
          ...turn,
          error: error instanceof Error ? error.name : "error",
        });
        return null;
      });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(
        () => resolve(null),
        deps.zoneWaitMs ?? TURN_ZONE_WAIT_MS,
      );
    });
    const known = await Promise.race([zone, late]);
    clearTimeout(timer);
    return known;
  };
  const noteIn = (zone: string | null) =>
    clockNote(deps.now?.() ?? new Date(), zone);
  const zoneOfConversation = (turnId: string) =>
    zoneOn(clockOfConversationTurn(deps.db, turnId), { turn_id: turnId });
  return {
    zoneOfConversation,
    ofSession: async (sessionId: string, turnId: string) =>
      noteIn(
        await zoneOn(clockOfSessionTurn(deps.db, { sessionId, turnId }), {
          session_id: sessionId,
          turn_id: turnId,
        }),
      ),
    ofConversation: async (turnId: string) =>
      noteIn(await zoneOfConversation(turnId)),
  };
}
