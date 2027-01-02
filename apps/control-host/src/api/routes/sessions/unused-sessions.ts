import { UNUSED_SESSIONS_COUNTED_MAX } from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  requirePermitted,
  type SessionCleanup,
} from "@werft-ai/platform";
import type { ApiRouter } from "../../app.ts";
import { unusedSessionsApi } from "../../definitions/sessions/unused-sessions.ts";
import { serve } from "../../serve.ts";

export function registerUnusedSessionRoutes(
  router: ApiRouter,
  authorization: AuthorizationPolicy,
  cleanup: Pick<SessionCleanup, "unused">,
) {
  serve(router, unusedSessionsApi, {
    async countUnusedSessions({ caller, query }) {
      const workspaceId = caller.ownerId;
      await requirePermitted(authorization, caller, "session_cleanup.manage", {
        kind: "workspace",
        id: workspaceId,
      });
      return cleanup.unused({
        workspaceId,
        periodDays: query.after_days,
        atMost: UNUSED_SESSIONS_COUNTED_MAX,
      });
    },
  });
}
