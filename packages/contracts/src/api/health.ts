import { z } from "zod";

export const healthResponseSchema = z.object({ status: z.literal("ok") });
// Each readiness check the API performs; a 503 names the failing one in
// error.details.check.
export const READINESS_CHECK_VALUES = ["database", "schema", "config"] as const;
export const readinessCheckSchema = z.enum(READINESS_CHECK_VALUES);
// What a ready instance still wants an operator to know; a key is left out
// when it has nothing to say, and `detail` with it when no key is left.
export const readyDetailSchema = z.object({
  // Sessions whose checkpoints a start gave up on an emptied object store
  // (CHECKPOINT_OBJECTS_LOST=forget), until an administrator closes the notice.
  checkpoints_forgotten_on_boot: z.number().int().positive().optional(),
  // Worker workspaces have no kernel quota (EXECUTION_WORKSPACE_QUOTA=off):
  // only the workers' measurement holds them, and it can lag.
  no_disk_quota: z.literal(true).optional(),
  // Outbound requests that wait on this are answered 503 until it is known:
  // the installation's own addresses, or where the object store is.
  authorization_pending: z
    .enum(["installation_hosts", "object_store"])
    .optional(),
});
export const readyResponseSchema = z.object({
  status: z.literal("ready"),
  checks: z.record(readinessCheckSchema, z.literal("ok")),
  detail: readyDetailSchema.optional(),
});
export const apiRootResponseSchema = z
  .object({
    status: z.literal("ok"),
    owner_id: z.string().min(1),
  })
  .strict();

export type ReadinessCheck = z.infer<typeof readinessCheckSchema>;
export type ReadyDetail = z.infer<typeof readyDetailSchema>;
