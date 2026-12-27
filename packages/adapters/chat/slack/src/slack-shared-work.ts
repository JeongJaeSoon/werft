import type { Caller, SessionLinkRecord } from "@werft-ai/platform";
import { SlackInboundDeferred } from "./slack-inbox.ts";
import type { SlackThreadNoticeRecord } from "./slack-notice-sink.ts";
import { sessionUrl } from "./slack-outbox-render.ts";
import type { SlackSessionHandlerDeps } from "./slack-session-handler-deps.ts";

type Deps = Pick<
  SlackSessionHandlerDeps,
  "sessionLinks" | "sessions" | "notices" | "connectUrl" | "logger"
>;
/** The DM thread, and who wrote in it. */
type Writer = Omit<
  SlackThreadNoticeRecord,
  "sessionId" | "sessionLinkId" | "notice" | "onceKey"
> & { caller: Caller };

/**
 * A DM thread leaves work more than its person sees: its link is closed, the
 * thread is told, and the message, looked at again, opens another session.
 */
export async function leaveShared(
  deps: Deps,
  writer: Writer,
  linkId: string,
  sessionId: string,
): Promise<void> {
  const link = { id: linkId, sessionId };
  if (!(await deps.sessionLinks.closeUnlessPrivate(link))) return;
  const left = {
    agent_id: writer.agentId,
    session_link_id: linkId,
    session_id: sessionId,
  };
  deps.logger.info("Slack DM thread left its shared work", left);
  // Untold, the message still opens its session.
  await tellLeft(deps, writer, linkId, sessionId).catch((error) =>
    deps.logger.warn("Slack DM thread not told it left its work", {
      ...left,
      error: error instanceof Error ? error.name : "error",
    }),
  );
  throw new SlackInboundDeferred(0);
}

/**
 * A message found its thread's link, and hearing who shares the channel since
 * took the thread from its work (`detachChannelThreads`): it is looked at
 * again, as a message of a thread with no work.
 */
export async function leaveDetached(
  deps: Pick<SlackSessionHandlerDeps, "threadSessions">,
  found: Pick<SessionLinkRecord, "id" | "installationId" | "surfaceRef"> | null,
): Promise<void> {
  if (found === null) return;
  const { installationId, surfaceRef } = found;
  const now = await deps.threadSessions.route(installationId, surfaceRef);
  if (now !== "revoked" && now.link?.id !== found.id) {
    throw new SlackInboundDeferred(0);
  }
}

/** Once a link; the session left is named to a writer who may read it. */
async function tellLeft(
  deps: Deps,
  { caller, ...at }: Writer,
  linkId: string,
  sessionId: string,
): Promise<void> {
  const readable = await deps.sessions.getSession(caller, sessionId).then(
    () => true,
    () => false,
  );
  const url = readable
    ? sessionUrl(
        deps.connectUrl === "" ? null : new URL(deps.connectUrl).origin,
        sessionId,
      )
    : undefined;
  await deps.notices.recordInThread({
    ...at,
    sessionId: null,
    sessionLinkId: null,
    notice: {
      message: readable ? "threadMovedOn" : "threadMovedOnAlone",
      ...(url === undefined ? {} : { link_url: url }),
    },
    onceKey: `${at.installationId}:moved_on:${linkId}`,
  });
}
