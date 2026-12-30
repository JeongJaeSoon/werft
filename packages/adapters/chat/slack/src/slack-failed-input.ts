import type { SurfaceInboundClaim } from "@werft-ai/platform";
import {
  SlackInboundDeferred,
  SlackInboundDropped,
  slackInboundLastTry,
} from "./slack-inbox.ts";
import type { SlackSessionHandlerDeps } from "./slack-session-handler-deps.ts";

/** The error ends the row `failed` on its last try: the writer is told. */
export async function tellFailedInput(
  { logger }: Pick<SlackSessionHandlerDeps, "logger">,
  claim: SurfaceInboundClaim,
  addressed: { tell?: () => Promise<void>; told?: boolean },
  error: unknown,
): Promise<void> {
  if (
    addressed.tell === undefined ||
    addressed.told === true ||
    !slackInboundLastTry(claim.attempts) ||
    error instanceof SlackInboundDeferred ||
    error instanceof SlackInboundDropped
  ) {
    return;
  }
  await addressed.tell().catch((told: unknown) =>
    logger.warn("Slack failed input not told", {
      id: claim.id,
      event_id: claim.eventId,
      error: told,
    }),
  );
}
