import {
  agentIdParamsSchema,
  listSlackAppApprovalsQuerySchema,
  listSlackAppApprovalsResponseSchema,
  startSlackAppApprovalRequestSchema,
  startSlackInstallResponseSchema,
  workspaceParamsSchema,
} from "@werft-ai/contracts";
import type {
  SlackAppApprovalService,
  SlackInstallService,
} from "../../../wiring/chat-slack.ts";
import {
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import { requireParams, requireQuery } from "../errors.ts";

export function registerSlackAppApprovalRoutes(
  router: ApiRouter,
  deps: {
    approvals: SlackAppApprovalService;
    install: Pick<SlackInstallService, "startApproval">;
  },
) {
  apiRoute(router, "listSlackAppApprovals", async (context) => {
    const params = requireParams(context, workspaceParamsSchema);
    const query = requireQuery(context, listSlackAppApprovalsQuerySchema);
    return jsonWithSchema(
      context,
      listSlackAppApprovalsResponseSchema,
      await deps.approvals.list(
        context.get("caller"),
        params.id.toLowerCase(),
        query,
      ),
    );
  });

  apiRoute(router, "startSlackAppApproval", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const body = await parseJsonBody(
      context,
      startSlackAppApprovalRequestSchema,
    );
    return jsonWithSchema(
      context,
      startSlackInstallResponseSchema,
      await deps.install.startApproval(context.get("caller"), params.id, body),
    );
  });
}
