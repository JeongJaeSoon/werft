import {
  startTaskProposalResponseSchema,
  type TaskProposalId,
  taskProposalParamsSchema,
} from "@werft-ai/contracts";
import {
  listTaskProposalsQuerySchema,
  listTaskProposalsResponseSchema,
} from "@werft-ai/contracts/task-proposals-api";
import type {
  ConsoleTaskProposalStart,
  TaskProposalListService,
} from "@werft-ai/platform";
import { type ApiRouter, apiRoute, jsonWithSchema } from "../../app.ts";
import { requireParams, requireQuery } from "../errors.ts";

export function registerTaskProposalStartRoutes(
  router: ApiRouter,
  service: Pick<ConsoleTaskProposalStart, "startTaskProposal">,
  list: Pick<TaskProposalListService, "list">,
) {
  apiRoute(router, "listTaskProposals", async (context) => {
    const query = requireQuery(context, listTaskProposalsQuerySchema);
    const page = await list.list(context.get("caller"), query);
    return jsonWithSchema(context, listTaskProposalsResponseSchema, page);
  });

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
