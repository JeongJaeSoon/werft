import { apiName, isRoutineRunWhy } from "@werft-ai/contracts";
import {
  createPostgresAgentStore,
  createPostgresRoutineCardStore,
  createPostgresRoutineStore,
  type Database,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type LinkedAccountStore,
  type RoutineCards,
  type RoutineRequestRefusal,
  reasonCodeOf,
  routineRefusalOf,
  SessionServiceError,
  type SurfaceBindingLookup,
} from "@werft-ai/platform";
import {
  budgetZeroNoticeTo,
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
  // Where it names no reason there are words for.
  not_runnable: "unavailable",
  unavailable: "unavailable",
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
  outsider: "no_right",
  unconfirmed: "unavailable",
};

/** Why no run opened, of a refusal that says; null for any other. */
function whyNotOpened(error: unknown, lookAround: boolean) {
  if (
    !(error instanceof SessionServiceError) ||
    error.code !== "AGENT_NOT_RUNNABLE"
  ) {
    return null;
  }
  const details = error.details as { update_under_way?: string } | undefined;
  const reason = reasonCodeOf(details) ?? "";
  const why =
    details?.update_under_way !== undefined
      ? `update_${details.update_under_way}`
      : reason === apiName("no_agent_admin")
        ? "no_agent_admin"
        : // A task watches no place: what was not read is its packages.
          reason === "source_unreadable" && !lookAround
          ? "packages_unread"
          : reason;
  return isRoutineRunWhy(why) ? why : null;
}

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
  bindings: Pick<SurfaceBindingLookup, "findLiveSlackChannel">;
  consoleOrigin: string | null;
  logger: Pick<StructuredLogger, "warn">;
}): RoutineCardPresser {
  const cards = createPostgresRoutineCardStore(deps.db);
  const routines = createPostgresRoutineStore(deps.db);
  return {
    async press(pressed) {
      const { workspaceId, agentId, cardId, version } = pressed;
      const card = await cards.find(workspaceId, cardId);
      // A card goes up in its own agent's name.
      if (card?.agentId.toLowerCase() !== agentId.toLowerCase()) {
        return "gone";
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
        if (refused === "unavailable" && card.routineId !== null) {
          const routine = await routines.find(workspaceId, card.routineId);
          const why = whyNotOpened(error, routine?.kind === "look_around");
          if (why === "budget_zero" && routine !== null) {
            return {
              notOpened: why,
              budget: await budgetZeroNoticeTo(
                {
                  bindings: deps.bindings,
                  agentDetails: createPostgresAgentStore(deps.db),
                  consoleOrigin: deps.consoleOrigin,
                },
                {
                  workspaceId,
                  agentId,
                  installationId: routine.installationId,
                },
                {
                  channelId: pressed.channelId,
                  userKind: "member",
                  userId: person.userId,
                },
              ),
            };
          }
          if (why !== null) return { notOpened: why };
        }
        return refused === "no_right" && card.act === "make"
          ? "no_right_to_make"
          : refused;
      }
    },
  };
}
