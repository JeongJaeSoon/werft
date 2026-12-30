// The lines of an export, apart from the JSON answers a client loads to check.
import { z } from "zod";
import { opaqueCursorSchema } from "../shared/index.ts";
import { auditEventSchema } from "./audit-log.ts";

// The export's last line; a stream that ends without it was cut short.
export const auditExportEndSchema = z
  .object({
    kind: z.literal("end"),
    rows: z.number().int().nonnegative(),
  })
  .strict();

// Only before the first row: the workspace's earlier exports still running.
export const auditExportWaitingSchema = z
  .object({
    kind: z.literal("waiting"),
    ahead: z.number().int().positive().meta({
      description: "How many exports of this workspace go before this one.",
    }),
  })
  .strict();

// An exported row carries its own position, so a cut export resumes exactly
// after the last row it delivered.
export const auditExportRowSchema = auditEventSchema
  .extend({
    cursor: opaqueCursorSchema.meta({
      description: "Send as `cursor` to continue after this row.",
    }),
  })
  .strict();

export const auditExportLineSchema = z.union([
  auditExportWaitingSchema,
  auditExportRowSchema,
  auditExportEndSchema,
]);

export type AuditExportRow = z.infer<typeof auditExportRowSchema>;
export type AuditExportEnd = z.infer<typeof auditExportEndSchema>;
export type AuditExportWaiting = z.infer<typeof auditExportWaitingSchema>;
