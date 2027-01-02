import type { SessionId } from "@werft-ai/contracts";
import type { SessionOwnAccountWorkService } from "@werft-ai/platform";
import type { ApiRouter } from "../../app.ts";
import { ownAccountWorkApi } from "../../definitions/surface/own-account-work.ts";
import { serve } from "../../serve.ts";

export function registerOwnAccountWorkRoutes(
  router: ApiRouter,
  service: SessionOwnAccountWorkService,
) {
  serve(router, ownAccountWorkApi, {
    listSessionOwnAccountWork: ({ caller, params }) =>
      service.list(caller, params.id as SessionId),
  });
}
