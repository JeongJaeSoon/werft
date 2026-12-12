import {
  agentVariableParamsSchema,
  deleteEnvVariableResponseSchema,
  workspaceVariableParamsSchema,
} from "@werft-ai/contracts";
import {
  type EnvVariableService,
  SessionServiceError,
} from "@werft-ai/platform";
import { type ApiRouter, apiRoute, jsonWithSchema } from "../../app.ts";
import { mapped, requireParams } from "../errors.ts";

const retired = () =>
  mapped(async () => {
    throw new SessionServiceError(
      "ENDPOINT_RETIRED",
      "User variables are retired: new sessions run without them, and a card's capabilities.env is no longer used",
      undefined,
      { reason_code: "user_variables_retired" },
    );
  });

/**
 * User variables are retired. Every route answers 410 whatever it is sent and
 * reads or writes nothing, until the routes are removed, except the two
 * deletes: they still clear a value, so one that leaked can be removed while
 * the table stays.
 */
export function registerEnvVariableRoutes(
  router: ApiRouter,
  service: EnvVariableService,
) {
  apiRoute(router, "listWorkspaceVariables", retired);
  apiRoute(router, "putWorkspaceVariable", retired);
  apiRoute(router, "putWorkspaceVariableGrants", retired);
  apiRoute(router, "listAgentVariables", retired);
  apiRoute(router, "putAgentVariable", retired);

  apiRoute(router, "deleteWorkspaceVariable", async (context) => {
    const params = requireParams(context, workspaceVariableParamsSchema);
    const deleted = await mapped(() =>
      service.deleteWorkspace(
        context.get("caller"),
        params.name,
        context.req.header("If-Match"),
      ),
    );
    return jsonWithSchema(context, deleteEnvVariableResponseSchema, deleted);
  });

  apiRoute(router, "deleteAgentVariable", async (context) => {
    const params = requireParams(context, agentVariableParamsSchema);
    const deleted = await mapped(() =>
      service.deleteAgent(
        context.get("caller"),
        params.id,
        params.name,
        context.req.header("If-Match"),
      ),
    );
    return jsonWithSchema(context, deleteEnvVariableResponseSchema, deleted);
  });
}
