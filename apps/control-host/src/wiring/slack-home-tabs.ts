import { randomUUID } from "node:crypto";
import {
  createPostgresLinkedAccountStore,
  createPostgresSlackHomePlaces,
  createPostgresSlackInboundEventStore,
  type Database,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import { createLinkedAccountService, messageOf } from "@werft-ai/platform";
import type { HomeAt } from "./chat-slack.ts";

/**
 * Has Home tabs drawn again: each is kept as if its person had opened it, so
 * the slack role draws it, and tries again when Slack does not take it. What
 * changed is done by then: a tab that cannot be kept is logged, and is drawn
 * when its person next opens it.
 */
export function slackHomeTabs(deps: {
  db: Database;
  logger: Pick<StructuredLogger, "warn">;
}) {
  const places = createPostgresSlackHomePlaces(deps.db);
  const inbox = createPostgresSlackInboundEventStore(deps.db);
  const missed = (error: unknown, fields: Record<string, unknown>) =>
    deps.logger.warn("Slack Home tab not drawn again", {
      ...fields,
      error: messageOf(error),
    });

  async function redraw(at: HomeAt): Promise<void> {
    try {
      await inbox.record({
        workspaceId: at.workspaceId,
        agentId: at.agentId,
        slackAppId: at.slackAppId,
        teamId: at.teamId,
        appId: at.appId,
        eventId: `home:${randomUUID()}`,
        eventType: "app_home_opened",
        eventSubtype: null,
        eventTime: null,
        status: "received",
        conversationKey: null,
        payload: {
          type: "event_callback",
          team_id: at.teamId,
          api_app_id: at.appId,
          event: { type: "app_home_opened", user: at.slackUserId, tab: "home" },
        },
      });
    } catch (error) {
      missed(error, { agent_id: at.agentId });
    }
  }

  return {
    redraw,
    /** The person's tab of every agent's app, once their accounts changed. */
    async redrawAll(workspaceId: string, userId: string): Promise<void> {
      try {
        const tabs = await places.tabsOf(workspaceId, userId);
        await Promise.all(tabs.map(redraw));
      } catch (error) {
        missed(error, { user_id: userId });
      }
    },
  };
}

/** The accounts people linked; a change draws their Home tabs again. */
export const wireLinkedAccounts = (
  deps: Parameters<typeof slackHomeTabs>[0] & {
    authorization: Parameters<
      typeof createLinkedAccountService
    >[0]["authorization"];
  },
) =>
  createLinkedAccountService({
    authorization: deps.authorization,
    store: createPostgresLinkedAccountStore(deps.db),
    changed: slackHomeTabs(deps).redrawAll,
  });
