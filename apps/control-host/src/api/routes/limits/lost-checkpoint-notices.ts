import type { ApiRouter } from "../../app.ts";
import { lostCheckpointNoticesApi } from "../../definitions/limits/lost-checkpoint-notices.ts";
import type { LostCheckpointNoticesAdmin } from "../../lost-checkpoint-notices.ts";
import { serve } from "../../serve.ts";

/** The console's banner for checkpoints a test installation gave up at start. */
export function registerLostCheckpointNoticeRoutes(
  router: ApiRouter,
  admin: LostCheckpointNoticesAdmin,
) {
  serve(router, lostCheckpointNoticesApi, {
    listLostCheckpointNotices: ({ caller }) => admin.read(caller),
    closeLostCheckpointNotices: ({ caller, body }) => admin.close(caller, body),
  });
}
