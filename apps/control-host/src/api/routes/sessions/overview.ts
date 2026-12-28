import {
  listConversationRepliesQuerySchema,
  listConversationRepliesResponseSchema,
  overviewQuerySchema,
  overviewResponseSchema,
} from "@werft-ai/contracts";
import { type OverviewService, SessionServiceError } from "@werft-ai/platform";
import type { Context } from "hono";
import {
  type ApiEnvironment,
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
} from "../../app.ts";
import { mapped, requireQuery } from "../errors.ts";

/** The console's overview, for a person at it. */
export function registerOverviewRoutes(
  router: ApiRouter,
  overview: OverviewService,
) {
  const reader = (context: Context<ApiEnvironment>): string => {
    const session = context.get("webSession");
    if (context.get("principal").kind !== "user" || !session) {
      throw new SessionServiceError(
        "FORBIDDEN",
        "The overview is read from a person's own session only",
      );
    }
    return session.userId;
  };

  apiRoute(router, "readOverview", async (context) => {
    const query = requireQuery(context, overviewQuerySchema);
    const read = await mapped(() =>
      overview.read(context.get("caller"), reader(context), query),
    );
    context.header("Cache-Control", "no-store");
    return jsonWithSchema(context, overviewResponseSchema, read);
  });

  apiRoute(router, "listConversationReplies", async (context) => {
    const query = requireQuery(context, listConversationRepliesQuerySchema);
    const page = await mapped(() =>
      overview.replies(context.get("caller"), reader(context), query),
    );
    context.header("Cache-Control", "no-store");
    return jsonWithSchema(context, listConversationRepliesResponseSchema, page);
  });
}
