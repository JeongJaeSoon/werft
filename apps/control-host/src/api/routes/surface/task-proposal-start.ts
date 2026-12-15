import {
  startTaskProposalResponseSchema,
  type TaskProposalId,
  taskProposalParamsSchema,
} from "@werft-ai/contracts";
import type { ConsoleTaskProposalStart } from "@werft-ai/platform";
import { type ApiRouter, apiRoute, jsonWithSchema } from "../../app.ts";
import { requireParams } from "../errors.ts";

export function registerTaskProposalStartRoutes(
  router: ApiRouter,
  service: Pick<ConsoleTaskProposalStart, "startTaskProposal">,
) {
  apiRoute(router, "startTaskProposal", async (context) => {
    const params = requireParams(context, taskProposalParamsSchema);
    const started = await service.startTaskProposal(
      context.get("caller"),
      params.id,
      params.proposal_id as TaskProposalId,
    );
    return jsonWithSchema(context, startTaskProposalResponseSchema, started);
  });
}
