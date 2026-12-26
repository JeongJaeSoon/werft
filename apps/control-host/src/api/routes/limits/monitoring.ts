import {
  connectMonitoringRequestSchema,
  connectMonitoringResponseSchema,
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
      await monitoring.connect(context.get("caller"), body),
    );
  });

  apiRoute(router, "testMonitoring", async (context) =>
    jsonWithSchema(
      context,
      testMonitoringResponseSchema,
      await monitoring.test(context.get("caller")),
    ),
  );

  apiRoute(router, "disconnectMonitoring", async (context) =>
    jsonWithSchema(
      context,
      monitoringResponseSchema,
      await monitoring.disconnect(context.get("caller")),
    ),
  );
}
