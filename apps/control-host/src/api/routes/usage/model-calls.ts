import {
  MODEL_CALL_REPEATED_FILTERS,
  modelCallBusyQuerySchema,
  modelCallBusyResponseSchema,
  modelCallConnectionsQuerySchema,
  modelCallConnectionsResponseSchema,
  modelCallDetailResponseSchema,
  modelCallDurationResponseSchema,
  modelCallFileQuerySchema,
  modelCallFindQuerySchema,
  modelCallFindResponseSchema,
  modelCallIdParamsSchema,
  modelCallListQuerySchema,
  modelCallListResponseSchema,
  modelCallSummaryQuerySchema,
  modelCallSummaryResponseSchema,
} from "@werft-ai/contracts";
import type { ModelCallService } from "@werft-ai/platform";
import { type ApiRouter, apiRoute, jsonWithSchema } from "../../app.ts";
import { requireParams, requireQuery } from "../errors.ts";
import { attachmentDisposition } from "../sessions/outputs.ts";
import { modelCallsHeading, modelCallsLines } from "./model-calls-file.ts";

export function registerModelCallRoutes(
  router: ApiRouter,
  service: ModelCallService,
) {
  apiRoute(router, "getModelCallSummary", async (context) => {
    const query = requireQuery(
      context,
      modelCallSummaryQuerySchema,
      MODEL_CALL_REPEATED_FILTERS,
    );
    const summary = await service.getModelCallSummary(
      context.get("caller"),
      query,
    );
    return jsonWithSchema(context, modelCallSummaryResponseSchema, summary);
  });

  apiRoute(router, "getModelCallDuration", async (context) => {
    const query = requireQuery(
      context,
      modelCallSummaryQuerySchema,
      MODEL_CALL_REPEATED_FILTERS,
    );
    const duration = await service.getModelCallDuration(
      context.get("caller"),
      query,
    );
    return jsonWithSchema(context, modelCallDurationResponseSchema, duration);
  });

  apiRoute(router, "getModelCallConnections", async (context) => {
    const query = requireQuery(context, modelCallConnectionsQuerySchema);
    const connections = await service.getModelCallConnections(
      context.get("caller"),
      query,
    );
    return jsonWithSchema(
      context,
      modelCallConnectionsResponseSchema,
      connections,
    );
  });

  apiRoute(router, "getModelCallBusy", async (context) => {
    const query = requireQuery(
      context,
      modelCallBusyQuerySchema,
      MODEL_CALL_REPEATED_FILTERS,
    );
    const busy = await service.getModelCallBusy(context.get("caller"), query);
    return jsonWithSchema(context, modelCallBusyResponseSchema, busy);
  });

  apiRoute(router, "findModelCalls", async (context) => {
    const query = requireQuery(context, modelCallFindQuerySchema);
    const found = await service.findModelCalls(context.get("caller"), query);
    return jsonWithSchema(context, modelCallFindResponseSchema, found);
  });

  apiRoute(router, "downloadModelCalls", async (context) => {
    const { language, ...query } = requireQuery(
      context,
      modelCallFileQuerySchema,
      MODEL_CALL_REPEATED_FILTERS,
    );
    const chunks = service.exportModelCalls(context.get("caller"), query);
    const reauthenticate = context.get("reauthenticate");
    // Read before the answer begins, so what refuses it is told as ever.
    let next = await chunks.next();
    let heading = modelCallsHeading(language);
    const utf8 = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (next.done) return controller.close();
        controller.enqueue(
          utf8.encode(heading + modelCallsLines(language, next.value)),
        );
        heading = "";
        // Whoever signed out meanwhile is told no more: the file breaks off.
        if (!(await reauthenticate())) throw new Error("signed out");
        next = await chunks.next();
      },
      async cancel() {
        await chunks.return(undefined);
      },
    });
    const day = new Date().toISOString().slice(0, 10);
    return context.body(body, 200, {
      "Cache-Control": "private, no-store",
      "Content-Disposition": attachmentDisposition(`model-calls-${day}.csv`),
      "Content-Type": "text/csv; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
    });
  });

  apiRoute(router, "listModelCalls", async (context) => {
    const query = requireQuery(
      context,
      modelCallListQuerySchema,
      MODEL_CALL_REPEATED_FILTERS,
    );
    const calls = await service.listModelCalls(context.get("caller"), query);
    return jsonWithSchema(context, modelCallListResponseSchema, calls);
  });

  // After those above: each of their paths would be a call's number here.
  apiRoute(router, "getModelCall", async (context) => {
    const { id } = requireParams(context, modelCallIdParamsSchema);
    const call = await service.getModelCall(context.get("caller"), id);
    return jsonWithSchema(context, modelCallDetailResponseSchema, call);
  });
}
