import {
  accountAskParamsSchema,
  answerAccountAskRequestSchema,
  endingNoticeParamsSchema,
  type SessionId,
  sessionIdParamsSchema,
} from "@werft-ai/contracts";
import {
  cancelWaitResponseSchema,
  listSessionRestartsResponseSchema,
  listWatchesQuerySchema,
  listWatchesResponseSchema,
  rearmSessionWaitRequestSchema,
  rearmSessionWaitResponseSchema,
  waitParamsSchema,
} from "@werft-ai/contracts/watches-api";
import type {
  AccountNoticeService,
  EndingNoticeService,
  SessionRestartService,
  StoppedWaitService,
  WatchService,
} from "@werft-ai/platform";
import {
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import { watchesApi } from "../../definitions/surface/watches.ts";
import { serve } from "../../serve.ts";
import { requireParams, requireQuery } from "../errors.ts";

export function registerWatchRoutes(
  router: ApiRouter,
  service: WatchService,
  stoppedWaits: Pick<StoppedWaitService, "markSeen">,
  restarts: SessionRestartService,
  endingNotices: Pick<EndingNoticeService, "markSeen">,
  accountNotices: Pick<AccountNoticeService, "answer">,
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

  serve(router, watchesApi, {
    turnOnWait: ({ caller, params }) => service.turnOn(caller, params.wait_id),
  });

  apiRoute(router, "markWaitSeen", async (context) => {
    const params = requireParams(context, waitParamsSchema);
    await stoppedWaits.markSeen(context.get("caller"), params.wait_id);
    return context.body(null, 204);
  });

  apiRoute(router, "listSessionRestarts", async (context) => {
    const params = requireParams(context, sessionIdParamsSchema);
    const listed = await restarts.list(
      context.get("caller"),
      params.id as SessionId,
    );
    return jsonWithSchema(context, listSessionRestartsResponseSchema, listed);
  });

  apiRoute(router, "rearmSessionWait", async (context) => {
    const params = requireParams(context, sessionIdParamsSchema);
    const item = await parseJsonBody(context, rearmSessionWaitRequestSchema);
    const armed = await restarts.rearm(
      context.get("caller"),
      params.id as SessionId,
      item,
    );
    return jsonWithSchema(context, rearmSessionWaitResponseSchema, armed);
  });

  apiRoute(router, "markSessionEndingSeen", async (context) => {
    const params = requireParams(context, endingNoticeParamsSchema);
    await endingNotices.markSeen(context.get("caller"), params.id);
    return context.body(null, 204);
  });

  apiRoute(router, "answerAccountAsk", async (context) => {
    const params = requireParams(context, accountAskParamsSchema);
    const answer = await parseJsonBody(context, answerAccountAskRequestSchema);
    await accountNotices.answer(context.get("caller"), params.id, answer);
    return context.body(null, 204);
  });
}
