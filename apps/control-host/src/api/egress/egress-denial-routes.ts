import { createPostgresEgressDenialRead } from "@werft-ai/db";
import {
  type AuthorizationPolicy,
  createEgressDenialReadService,
} from "@werft-ai/platform";
import type { ApiRouter } from "../app.ts";
import { registerSessionEgressDenialRoutes } from "../routes/sessions/egress-denials.ts";

/** The route that reads the destinations the egress proxy refused a session. */
export function egressDenialRoutes(deps: {
  db: Parameters<typeof createPostgresEgressDenialRead>[0];
  authorization: AuthorizationPolicy;
}): (router: ApiRouter) => void {
  const service = createEgressDenialReadService({
    authorization: deps.authorization,
    store: createPostgresEgressDenialRead(deps.db),
  });
  return (router) => registerSessionEgressDenialRoutes(router, service);
}
