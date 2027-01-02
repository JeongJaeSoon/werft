import { z } from "zod";

/**
 * What `runtime_config` says of approvals, each to a worker that announced it
 * and in no fingerprint: a person is asked about a call auto mode refuses,
 * `classifier_park` parks that wait, and with `session_allow_rules` and
 * `classifier_blocked` the server takes `approval_rules` and
 * `classifier_blocked` on a tool report.
 */
export const approvalConfigFields = {
  // The built-in tools the agent's settings ask a person about or block;
  // absent for neither. A worker that did not announce `builtin_tool_values`
  // has both in `disallowed_tools`.
  builtin_tools: z
    .object({
      ask: z.array(z.string().min(1)),
      block: z.array(z.string().min(1)),
    })
    .strict()
    .optional(),
  classifier_approval: z.literal(true).optional(),
  classifier_blocked: z.literal(true).optional(),
  classifier_park: z.literal(true).optional(),
  session_allow_rules: z.literal(true).optional(),
};
