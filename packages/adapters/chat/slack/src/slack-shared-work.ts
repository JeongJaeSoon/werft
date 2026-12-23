import { SlackInboundDeferred } from "./slack-inbox.ts";
import type { SlackSessionHandlerDeps } from "./slack-session-handler-deps.ts";

/**
 * A DM thread leaves work more than its person sees: its link is closed, and
 * the message, looked at again, opens another session.
 */
export async function leaveSharedWork(
  deps: Pick<SlackSessionHandlerDeps, "sessionLinks" | "logger">,
  ids: Record<string, unknown>,
  id: string,
  sessionId: string,
): Promise<void> {
  if (!(await deps.sessionLinks.closeUnlessPrivate({ id, sessionId }))) return;
  deps.logger.info("Slack DM thread left its shared work", {
    ...ids,
    session_id: sessionId,
  });
  throw new SlackInboundDeferred(0);
}
