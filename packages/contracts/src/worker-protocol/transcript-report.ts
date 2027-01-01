import { z } from "zod";
import { timestampSchema } from "../shared/index.ts";

// The worker's view of its transcript mirror, reported with each heartbeat.
// `persisted_at` is the last mirror write that succeeded; `mirror_error` is
// set while a batch has been dropped and the mirror no longer describes the
// engine session. The server records the error as the session's pending
// reason, which holds new turns and completed terminals back until a
// checkpoint that reads the whole transcript commits.
export const transcriptReportSchema = z
  .object({
    persisted_at: timestampSchema.nullable(),
    mirror_error: z.string().min(1).nullable(),
  })
  .strict();
export type TranscriptReport = z.infer<typeof transcriptReportSchema>;
