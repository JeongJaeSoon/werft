import {
  connectEngineMonitoringRequestSchema,
  connectMonitoringRequestSchema,
  connectMonitoringResponseSchema,
  monitoringEngineParamsSchema,
  monitoringResponseSchema,
  testMonitoringResponseSchema,
} from "@werft-ai/contracts";
import type { MonitoringService } from "../../../monitoring/service.ts";
import {
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import { requireParams } from "../errors.ts";

export function registerMonitoringRoutes(
  router: ApiRouter,
  monitoring: MonitoringService,
) {
  apiRoute(router, "getMonitoring", async (context) =>
    jsonWithSchema(
      context,
      monitoringResponseSchema,
      await monitoring.get(context.get("caller")),
    ),
  );

  apiRoute(router, "connectMonitoring", async (context) => {
    const body = await parseJsonBody(context, connectMonitoringRequestSchema);
    return jsonWithSchema(
      context,
      connectMonitoringResponseSchema,
      await monitoring.connect(context.get("caller"), "werft", body),
    );
  });

  apiRoute(router, "testMonitoring", async (context) =>
    jsonWithSchema(
      context,
      testMonitoringResponseSchema,
      await monitoring.test(context.get("caller"), "werft"),
    ),
  );

  apiRoute(router, "disconnectMonitoring", async (context) =>
    jsonWithSchema(
      context,
      monitoringResponseSchema,
      await monitoring.disconnect(context.get("caller"), "werft"),
    ),
  );

  apiRoute(router, "connectEngineMonitoring", async (context) => {
    const { engine } = requireParams(context, monitoringEngineParamsSchema);
    const body = await parseJsonBody(
      context,
      connectEngineMonitoringRequestSchema,
    );
    return jsonWithSchema(
      context,
      connectMonitoringResponseSchema,
      await monitoring.connect(context.get("caller"), engine, body),
    );
  });

  apiRoute(router, "testEngineMonitoring", async (context) => {
    const { engine } = requireParams(context, monitoringEngineParamsSchema);
    return jsonWithSchema(
      context,
      testMonitoringResponseSchema,
      await monitoring.test(context.get("caller"), engine),
    );
  });

  apiRoute(router, "disconnectEngineMonitoring", async (context) => {
    const { engine } = requireParams(context, monitoringEngineParamsSchema);
    return jsonWithSchema(
      context,
      monitoringResponseSchema,
      await monitoring.disconnect(context.get("caller"), engine),
    );
  });
}
