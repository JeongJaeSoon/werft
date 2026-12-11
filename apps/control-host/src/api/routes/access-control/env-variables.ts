import { SessionServiceError } from "@werft-ai/platform";
import { type ApiRouter, apiRoute } from "../../app.ts";
import { mapped } from "../errors.ts";

const retired = () =>
  mapped(async () => {
    throw new SessionServiceError(
      "ENDPOINT_RETIRED",
      "User variables are retired: sessions run without them, and a card's capabilities.env is no longer used",
      undefined,
      { reason_code: "user_variables_retired" },
    );
  });

/**
 * User variables are retired. Every route answers 410 whatever it is sent,
 * and reads or writes nothing, until the routes are removed.
 */
export function registerEnvVariableRoutes(router: ApiRouter) {
  apiRoute(router, "listWorkspaceVariables", retired);
  apiRoute(router, "putWorkspaceVariable", retired);
  apiRoute(router, "deleteWorkspaceVariable", retired);
  apiRoute(router, "putWorkspaceVariableGrants", retired);
  apiRoute(router, "listAgentVariables", retired);
  apiRoute(router, "putAgentVariable", retired);
  apiRoute(router, "deleteAgentVariable", retired);
}
