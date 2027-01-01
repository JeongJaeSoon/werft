import type { SystemNoticeService } from "@werft-ai/platform";
import type { ApiRouter } from "../../app.ts";
import { systemNoticesApi } from "../../definitions/surface/system-notices.ts";
import { serve } from "../../serve.ts";

export function registerSystemNoticeRoutes(
  router: ApiRouter,
  notices: SystemNoticeService,
) {
  serve(router, systemNoticesApi, {
    listSystemNotices: async ({ context, caller, query }) => {
      const items = await notices.list(caller, query.locale);
      context.header("Cache-Control", "no-store");
      return { items };
    },
    markSystemNoticesRead: async ({ caller, body }) => {
      await notices.markRead(caller, body.ids);
      return undefined;
    },
  });
}
