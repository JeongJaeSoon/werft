import { DEFAULT_USER_LOCALE } from "@werft-ai/contracts";
import {
  type SurfaceOutboxDue,
  type SurfaceOutboxWriter,
  type SurfaceOwnerPrompt,
  surfaceDmRow,
} from "@werft-ai/platform";
import {
  endedRow,
  enqueueEachOrThrow,
  type SlackEnqueueEach,
} from "./slack-enqueue-each.ts";
import { sessionUrl, slackOutboxGuard } from "./slack-outbox-render.ts";
import { slackPromptSays } from "./slack-prompt-said.ts";
import { slackPromptMessage } from "./slack-prompts.ts";
import { slackThreadPostCard } from "./slack-thread-post-card.ts";

export const slackOwnerPromptDedupeKey = (
  sessionId: string,
  requestId: string,
) => `owner_prompt:${sessionId}:${requestId}`;

/**
 * The cards of sessions attached to a thread for their requester alone: a
 * `notice` only that requester sees in the thread, never posted to it when
 * Slack will not show it to them. A post of the session's waits under its own
 * card; any other request has the card a linked thread gets. Its tool input
 * and the classifier's reason are theirs to see.
 */
export function enqueueSlackOwnerPrompts(deps: {
  outbox: Pick<SurfaceOutboxDue, "unpromptedOwnerRequests"> &
    Pick<SurfaceOutboxWriter, "enqueue">;
  each?: SlackEnqueueEach;
  consoleOrigin: string | null;
  limit: number;
}): Promise<number> {
  const row = (due: SurfaceOwnerPrompt) => ({
    kind: "notice" as const,
    surfaceUserId: due.requesterSlackUserId,
    dedupeKey: slackOwnerPromptDedupeKey(due.sessionId, due.prompt.requestId),
  });
  const put = async (due: SurfaceOwnerPrompt) => {
    const locale = due.locale ?? DEFAULT_USER_LOCALE;
    const link_url = sessionUrl(deps.consoleOrigin, due.sessionId);
    const { guard } = slackOutboxGuard({
      kind: "notice",
      channelId: due.channelId,
      conversationScope: due.conversationScope ?? null,
    });
    const prompt = { ...due.prompt, sessionId: due.sessionId };
    const linkUrl = link_url === undefined ? {} : { linkUrl: link_url };
    const post = slackThreadPostCard(prompt, {
      locale,
      threadTs: due.threadTs,
      used: {
        slackUserId: due.requesterSlackUserId,
        servers: due.accountServers,
      },
      ...linkUrl,
      guard,
    });
    const message =
      post ??
      slackPromptMessage(prompt, {
        locale,
        requesterSlackUserId: due.requesterSlackUserId,
        ...linkUrl,
        guard,
      });
    const card = { text: message.text, locale, blocks: message.blocks };
    const alone = {
      workspaceId: due.workspaceId,
      agentId: due.agentId,
      appId: due.slackAppId,
      installationId: due.installationId,
      channelId: due.channelId,
      threadTs: due.threadTs,
      sessionId: due.sessionId,
      sessionLinkId: null,
      ...row(due),
      sources: due.sources,
      sourcesTurn: due.sourcesTurn,
    };
    if (post === null) {
      await deps.outbox.enqueue({
        ...alone,
        body: { ...card, ...slackPromptSays(prompt) },
      });
      return true;
    }
    const held = {
      ...alone,
      body: { ...card, tells: "account.hold" },
    } as const;
    // First: once the card itself is queued, the request is not read again.
    await deps.outbox.enqueue(surfaceDmRow(held, true));
    await deps.outbox.enqueue(held);
    return true;
  };
  return (deps.each ?? enqueueEachOrThrow)({
    name: "owner_prompts",
    limit: deps.limit,
    read: (limit) => deps.outbox.unpromptedOwnerRequests(limit),
    endsAs: (due) => endedRow(due, row(due)),
    put,
  });
}
