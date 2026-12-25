import { endingNoticeParamsSchema } from "@werft-ai/contracts";
import {
  cancelWaitResponseSchema,
  listWatchesQuerySchema,
  listWatchesResponseSchema,
  waitParamsSchema,
} from "@werft-ai/contracts/watches-api";
import type {
  EndingNoticeService,
  StoppedWaitService,
  WatchService,
} from "@werft-ai/platform";
import { type ApiRouter, apiRoute, jsonWithSchema } from "../../app.ts";
import { requireParams, requireQuery } from "../errors.ts";

export function registerWatchRoutes(
  router: ApiRouter,
  service: WatchService,
  stoppedWaits: Pick<StoppedWaitService, "markSeen">,
  endingNotices: Pick<EndingNoticeService, "markSeen">,
) {
  apiRoute(router, "listWatches", async (context) => {
    const query = requireQuery(context, listWatchesQuerySchema);
    const page = await service.list(context.get("caller"), query);
    return jsonWithSchema(context, listWatchesResponseSchema, page);
  });

  apiRoute(router, "cancelWait", async (context) => {
    const params = requireParams(context, waitParamsSchema);
    const cancelled = await service.cancel(
      context.get("caller"),
      params.wait_id,
    );
    return jsonWithSchema(context, cancelWaitResponseSchema, cancelled);
  });

  apiRoute(router, "markWaitSeen", async (context) => {
    const params = requireParams(context, waitParamsSchema);
    await stoppedWaits.markSeen(context.get("caller"), params.wait_id);
    return context.body(null, 204);
  });

  apiRoute(router, "markSessionEndingSeen", async (context) => {
    const params = requireParams(context, endingNoticeParamsSchema);
    await endingNotices.markSeen(context.get("caller"), params.id);
    return context.body(null, 204);
  });
}
