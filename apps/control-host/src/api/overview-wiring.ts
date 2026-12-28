import {
  createPostgresOverviewStore,
  createPostgresTimelineStore,
  type Database,
} from "@werft-ai/db";
import {
  type AuthorizationPolicy,
  conversationChannels,
  createOverviewService,
  createTimelineService,
  type SessionStartChannels,
} from "@werft-ai/platform";
import type { ApiRouter } from "./app.ts";
import { registerOverviewRoutes } from "./routes/sessions/overview.ts";
import { registerTimelineRoutes } from "./routes/sessions/timeline.ts";

/** The overview's and the timeline's routes over Postgres. */
export function registerOverviewRoutesOn(
  db: Database,
  router: ApiRouter,
  authorization: AuthorizationPolicy,
  startChannels: SessionStartChannels,
): void {
  registerOverviewRoutes(
    router,
    createOverviewService({
      authorization,
      store: createPostgresOverviewStore(db),
      channels: conversationChannels(startChannels),
    }),
  );
  registerTimelineRoutes(
    router,
    createTimelineService({
      authorization,
      store: createPostgresTimelineStore(db),
    }),
  );
}
