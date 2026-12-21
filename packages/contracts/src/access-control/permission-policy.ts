import { z } from "zod";
import {
  revisionSchema,
  userIdSchema,
  workspaceIdSchema,
} from "../shared/index.ts";
import { authorizationActionSchema } from "./authorization.ts";
import { teamIdSchema } from "./teams.ts";

const name = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[^\p{Cc}\p{Cf}]+$/u);
const rule = z.strictObject({
  action: authorizationActionSchema,
  effect: z.enum(["allow", "deny"]),
});
const group = z.strictObject({
  id: z.uuid().toLowerCase(),
  name,
  permissions: z.array(rule),
});
const role = group.extend({
  groups: z.array(group.shape.id),
});
const assignment = z.strictObject({
  target: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("user"), id: userIdSchema.toLowerCase() }),
    z.strictObject({ kind: z.literal("team"), id: teamIdSchema.toLowerCase() }),
  ]),
  roles: z.array(role.shape.id),
  groups: z.array(group.shape.id),
  permissions: z.array(rule),
});

/**
 * A complete workspace policy. Membership roles and resource relationships
 * stay outside this document. IDs survive renames and are local to the workspace.
 */
export const permissionPolicySchema = z.strictObject({
  version: z.literal(1),
  workspace_id: workspaceIdSchema.toLowerCase(),
  groups: z.array(group),
  roles: z.array(role),
  assignments: z.array(assignment),
});
export type PermissionPolicy = z.infer<typeof permissionPolicySchema>;
export type WorkspacePermissionRule = z.infer<typeof rule>;
export type PermissionAssignment = z.infer<typeof assignment>;

export const permissionPolicySnapshotSchema = z.strictObject({
  revision: revisionSchema,
  policy: permissionPolicySchema,
});
export type PermissionPolicySnapshot = z.infer<
  typeof permissionPolicySnapshotSchema
>;
