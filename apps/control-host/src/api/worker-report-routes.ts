import type { ApiRouter } from "./app.ts";
import { egressDenialRoutes } from "./egress/egress-denial-routes.ts";

/** The console's reads of what the egress proxy and workers reported. */
export function workerReportRoutes(
  deps: Parameters<typeof egressDenialRoutes>[0],
): (router: ApiRouter) => void {
  const denials = egressDenialRoutes(deps);
  return (router) => {
    denials(router);
  };
}
