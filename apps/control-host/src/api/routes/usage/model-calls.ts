import {
  MODEL_CALL_REPEATED_FILTERS,
  modelCallBusyQuerySchema,
  modelCallBusyResponseSchema,
  modelCallConnectionsQuerySchema,
  modelCallConnectionsResponseSchema,
  modelCallDetailQuerySchema,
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
import { csvDownload } from "../csv-file.ts";
import { requireParams, requireQuery } from "../errors.ts";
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
    return csvDownload(context, {
      name: "model-calls",
      heading: modelCallsHeading(language),
      chunks,
      linesOf: (calls) => modelCallsLines(language, calls),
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
    const query = requireQuery(context, modelCallDetailQuerySchema);
    const call = await service.getModelCall(context.get("caller"), id, query);
    return jsonWithSchema(context, modelCallDetailResponseSchema, call);
  });
}
