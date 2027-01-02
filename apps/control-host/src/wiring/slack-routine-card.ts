import { createPostgresRoutineCardStore, type Database } from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type LinkedAccountStore,
  type RoutineCards,
  type RoutineRequestRefusal,
  routineRefusalOf,
} from "@werft-ai/platform";
import {
  confirmSlackPerson,
  consoleCallerOf,
  type RoutineCardPresser,
  type SlackPerson,
} from "./chat-slack.ts";

type Pressed = Awaited<ReturnType<RoutineCardPresser["press"]>>;

const REFUSED: Record<RoutineRequestRefusal, Pressed> = {
  no_right: "no_right",
  // Nobody is told of a routine they may not see.
  not_found: "no_right",
  not_channel_member: "not_in_channel",
  no_run_left: "time_past",
  bad_time: "time_past",
  running: "running",
  not_runnable: "unavailable",
  unavailable: "unavailable",
  place_needed: "unavailable",
  // A card is not put up for these, and one already so settles as done.
  already_stopped: "over",
  already_on: "over",
  nothing_to_change: "over",
  holds_update: "over",
};

const UNCONFIRMED: Record<
  Exclude<SlackPerson["kind"], "confirmed">,
  Pressed
> = {
  unlinked: "unlinked",
  stale: "unlinked",
  unconfirmed: "unavailable",
};

/**
 * What a press of a routine's card does: who pressed is asked of Slack and
 * their link then and there, and the card is pressed as them.
 */
export function slackRoutineCardPresser(deps: {
  db: Database;
  routineCards: Pick<RoutineCards, "press">;
  botApi: Parameters<typeof confirmSlackPerson>[0]["slack"];
  links: Pick<LinkedAccountStore, "resolveLinkedSubject">;
  botTokenOf(workspaceId: string, slackAppId: string): Promise<string | null>;
  logger: Pick<StructuredLogger, "warn">;
}): RoutineCardPresser {
  const cards = createPostgresRoutineCardStore(deps.db);
  return {
    async press(pressed) {
      const { workspaceId, agentId, cardId, version } = pressed;
      const card = await cards.find(workspaceId, cardId);
      // A card goes up in its own agent's name.
      if (card?.agentId.toLowerCase() !== agentId.toLowerCase()) {
        return "unavailable";
      }
      const botToken = await deps.botTokenOf(workspaceId, pressed.slackAppId);
      if (botToken === null) return "unavailable";
      const person = await confirmSlackPerson(
        { slack: deps.botApi, links: deps.links, logger: deps.logger },
        { ...pressed, botToken },
      );
      if (person.kind !== "confirmed") return UNCONFIRMED[person.kind];
      try {
        const { outcome, unposted } = await deps.routineCards.press(
          consoleCallerOf(person, workspaceId),
          cardId,
          version,
        );
        return unposted ? "done_unposted" : outcome;
      } catch (error) {
        const refused = REFUSED[routineRefusalOf(error)];
        return refused === "no_right" && card.act === "make"
          ? "no_right_to_make"
          : refused;
      }
    },
  };
}
