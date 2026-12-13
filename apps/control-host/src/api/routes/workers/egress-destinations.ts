import {
  agentIdParamsSchema,
  createEgressDestinationRequestSchema,
  deleteEgressDestinationResponseSchema,
  egressDestinationListSchema,
  egressDestinationParamsSchema,
  egressDestinationSchema,
} from "@werft-ai/contracts";
import type { EgressDestinationService } from "@werft-ai/platform";
import {
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import { mapped, requireParams } from "../errors.ts";

export function registerEgressDestinationRoutes(
  router: ApiRouter,
  service: EgressDestinationService,
) {
  apiRoute(router, "listEgressDestinations", async (context) => {
    const listed = await mapped(() => service.list(context.get("caller")));
    return jsonWithSchema(context, egressDestinationListSchema, listed);
  });

  apiRoute(router, "listAgentEgressDestinations", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const listed = await mapped(() =>
      service.listOfAgent(context.get("caller"), params.id),
    );
    return jsonWithSchema(context, egressDestinationListSchema, listed);
  });

  apiRoute(router, "createEgressDestination", async (context) => {
    const body = await parseJsonBody(
      context,
      createEgressDestinationRequestSchema,
    );
    const { destination, created } = await mapped(() =>
      service.add(context.get("caller"), body),
    );
    return jsonWithSchema(
      context,
      egressDestinationSchema,
      destination,
      created ? 201 : 200,
    );
  });

  apiRoute(router, "deleteEgressDestination", async (context) => {
    const params = requireParams(context, egressDestinationParamsSchema);
    const deleted = await mapped(() =>
      service.remove(context.get("caller"), params.id),
    );
    return jsonWithSchema(
      context,
      deleteEgressDestinationResponseSchema,
      deleted,
    );
  });
}
