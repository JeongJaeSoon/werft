import {
  timelineQuerySchema,
  timelineResponseSchema,
} from "@werft-ai/contracts";
import type { TimelineService } from "@werft-ai/platform";
import {
  ApiHttpError,
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
} from "../../app.ts";
import { mapped, requireQuery } from "../errors.ts";

/** What happened in the workspace, for a person at the console. */
export function registerTimelineRoutes(
  router: ApiRouter,
  timeline: TimelineService,
) {
  apiRoute(router, "readTimeline", async (context) => {
    const principal = context.get("principal");
    const session = context.get("webSession");
    if (principal.kind !== "user" || !session) {
      throw new ApiHttpError(
        403,
        "FORBIDDEN",
        "The timeline is read from a person's own session only",
      );
    }
    const query = requireQuery(context, timelineQuerySchema);
    const page = await mapped(() =>
      timeline.read(context.get("caller"), session.userId, query),
    );
    context.header("Cache-Control", "no-store");
    return jsonWithSchema(context, timelineResponseSchema, page);
  });
}
