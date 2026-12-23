import {
  slackOverduePurgesSchema,
  workspaceParamsSchema,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  consoleSessionRequired,
  consoleUserOf,
  requirePermitted,
  SessionServiceError,
} from "@werft-ai/platform";
import { type ApiRouter, apiRoute, jsonWithSchema } from "../../app.ts";
import { requireParams } from "../errors.ts";

export type OverdueSlackUninstalls = (workspaceId: string) => Promise<
  {
    installationId: string;
    teamId: string;
    agentName: string | null;
    dueAt: Date;
  }[]
>;

export function registerSlackOverduePurgeRoutes(
  router: ApiRouter,
  authorization: AuthorizationPolicy,
  overdueOf: OverdueSlackUninstalls,
) {
  apiRoute(router, "getSlackOverduePurges", async (context) => {
    const caller = context.get("caller");
    const id = requireParams(context, workspaceParamsSchema).id.toLowerCase();
    if (id !== caller.ownerId) {
      throw new SessionServiceError("NOT_FOUND", "Resource not found");
    }
    await requirePermitted(authorization, caller, "workspace.manage", {
      kind: "workspace",
      id,
    });
    if (consoleUserOf(caller) === null) {
      throw consoleSessionRequired(
        "Overdue Slack deletions are read from a signed-in console session, not with an API key",
      );
    }
    const overdue = await overdueOf(id);
    return jsonWithSchema(context, slackOverduePurgesSchema, {
      items: overdue.map((row) => ({
        installation_id: row.installationId,
        team_id: row.teamId,
        agent_name: row.agentName,
        due_at: row.dueAt.toISOString(),
      })),
    });
  });
}
