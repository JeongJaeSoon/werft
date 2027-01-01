import {
  listSystemNoticesQuerySchema,
  listSystemNoticesResponseSchema,
  markSystemNoticesReadRequestSchema,
} from "@werft-ai/contracts";
import type { SystemNoticeService } from "@werft-ai/platform";
import {
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import { mapped, requireQuery } from "../errors.ts";

export function registerSystemNoticeRoutes(
  router: ApiRouter,
  notices: SystemNoticeService,
) {
  apiRoute(router, "listSystemNotices", async (context) => {
    const { locale } = requireQuery(context, listSystemNoticesQuerySchema);
    const items = await mapped(() =>
      notices.list(context.get("caller"), locale),
    );
    context.header("Cache-Control", "no-store");
    return jsonWithSchema(context, listSystemNoticesResponseSchema, { items });
  });

  apiRoute(router, "markSystemNoticesRead", async (context) => {
    const { ids } = await parseJsonBody(
      context,
      markSystemNoticesReadRequestSchema,
    );
    await mapped(() => notices.markRead(context.get("caller"), ids));
    return context.body(null, 204);
  });
}
