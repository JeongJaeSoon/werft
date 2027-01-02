import type { MonitoringService } from "../../../monitoring/service.ts";
import type { ApiRouter } from "../../app.ts";
import { monitoringApi } from "../../definitions/limits/monitoring.ts";
import { serve } from "../../serve.ts";

export function registerMonitoringRoutes(
  router: ApiRouter,
  monitoring: MonitoringService,
) {
  serve(router, monitoringApi, {
    getMonitoring: ({ caller }) => monitoring.get(caller),
    connectMonitoring: ({ caller, body }) =>
      monitoring.connect(caller, "werft", body),
    testMonitoring: ({ caller }) => monitoring.test(caller, "werft"),
    disconnectMonitoring: ({ caller }) =>
      monitoring.disconnect(caller, "werft"),
    connectEngineMonitoring: ({ caller, params, body }) =>
      monitoring.connect(caller, params.engine, body),
    testEngineMonitoring: ({ caller, params }) =>
      monitoring.test(caller, params.engine),
    disconnectEngineMonitoring: ({ caller, params }) =>
      monitoring.disconnect(caller, params.engine),
  });
}
