import { z } from "zod";

/**
 * What `runtime_config` says of approvals, each to a worker that announced it
 * and in no fingerprint: a person is asked about a call auto mode refuses,
 * `classifier_park` parks that wait, and with `session_allow_rules` the
 * server takes `approval_rules` on a tool report.
 */
export const approvalConfigFields = {
  classifier_approval: z.literal(true).optional(),
  classifier_park: z.literal(true).optional(),
  session_allow_rules: z.literal(true).optional(),
};
