import {
  egressCaStatusSchema,
  rotateEgressCaRequestSchema,
  rotateEgressCaResponseSchema,
} from "@werft-ai/contracts";
import type { EgressCaService } from "@werft-ai/platform";
import {
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import { mapped } from "../errors.ts";

export function registerEgressCaRoutes(
  router: ApiRouter,
  service: EgressCaService,
) {
  apiRoute(router, "getEgressCa", async (context) => {
    const status = await mapped(() => service.status(context.get("caller")));
    return jsonWithSchema(context, egressCaStatusSchema, status);
  });

  apiRoute(router, "rotateEgressCa", async (context) => {
    const body = await parseJsonBody(context, rotateEgressCaRequestSchema);
    const rotated = await mapped(() =>
      service.rotate(context.get("caller"), body),
    );
    return jsonWithSchema(context, rotateEgressCaResponseSchema, rotated);
  });
}
