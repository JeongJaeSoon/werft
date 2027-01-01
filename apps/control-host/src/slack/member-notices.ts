import { randomUUID } from "node:crypto";
import { scopesForRole } from "@werft-ai/contracts";
import {
  createPostgresMemberNoticeStore,
  type Database,
  findLiveRole,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type AuthorizationPolicy,
  callerFor,
  viewerFor,
} from "@werft-ai/platform";
import { secretRulesVersion } from "@werft-ai/system";
import {
  createSlackMemberNotices,
  type SlackBotSender,
} from "../wiring/chat-slack.ts";

/**
 * The pass's step that tells members, through the workspace's own app, what
 * was done to their account. It has its own table and sends for itself, so
 * neither the outbox nor what happened waits on it: one that fails is logged
 * and leaves the pass its other steps.
 */
export async function slackMemberNoticeStep(
  deps: {
    db: Database;
    authorization: AuthorizationPolicy;
    slack: Pick<SlackBotSender, "postMessage"> &
      Required<Pick<SlackBotSender, "editMessage">>;
    botToken(workspaceId: string, slackAppId: string): Promise<string | null>;
    consoleOrigin: string | null;
    logger: Pick<StructuredLogger, "info" | "warn">;
  },
  options: { limit: number; deadline: number },
): Promise<void> {
  const { db, authorization } = deps;
  try {
    const swept = await createSlackMemberNotices({
      ...deps,
      store: createPostgresMemberNoticeStore(db, undefined, {
        rules: secretRulesVersion(),
        async viewerOf(workspaceId, userId) {
          const role = await findLiveRole(db, userId, workspaceId);
          if (role === null) return null;
          const caller = callerFor(
            {
              kind: "user",
              id: userId,
              workspace_id: workspaceId,
              role,
              scopes: [...scopesForRole(role)],
            },
            { kind: "web" },
            randomUUID(),
          );
          return (await viewerFor(authorization, caller)).viewer;
        },
      }),
    }).sweep(options);
    if (swept.sent + swept.unsent > 0) {
      deps.logger.info("Slack member notices pass", swept);
    }
  } catch (error) {
    deps.logger.warn("Slack member notices pass failed", {
      error,
    });
  }
}
