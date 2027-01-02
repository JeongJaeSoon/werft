import {
  outputRetentionRequestSchema,
  outputRetentionResponseSchema,
  workspaceParamsSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import { EXAMPLE_RECEIPT_ID } from "../shared.ts";

export const outputRetentionApi = defineApi({
  setOutputRetention: {
    method: "post",
    path: "/v1/workspaces/{id}/output-retention",
    params: workspaceParamsSchema,
    tag: "Workspace settings",
    summary: "Set how long session outputs are kept (primary owner only)",
    description:
      "`null`, the default, keeps every output. With 7, 30 or 90, each output file collected from then on gets an end that many days later. An earlier version of a file is kept at least as long as the last one, and is deleted with it. What is deleted cannot be brought back. Files collected before the change are not counted again: one that had no end keeps none. Going back to `null` takes off every end set before, and a period chosen later does not bring it back for those files. Only the copy kept for download is deleted: the session's working files and the files already posted to Slack stay. A change writes a `set_output_retention` receipt in the same transaction, with `output_retention_days_before` and `output_retention_days_after` in its result, and `ends_taken_off` where going back to `null` took the end off that many files. The current value is `workspace.settings.output_retention_days` in GET /v1/auth/me. The caller is refused before the body is read.",
    auth: "session",
    body: outputRetentionRequestSchema,
    bodyAfterAccess: true,
    requestExample: { output_retention_days: 30 },
    success: {
      status: 200,
      schema: outputRetentionResponseSchema,
      description: "The setting as saved, with the receipt of the change.",
      example: { output_retention_days: 30, receipt_id: EXAMPLE_RECEIPT_ID },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
});
