import { z } from "zod";
import {
  revisionSchema,
  userIdSchema,
  workspaceIdSchema,
} from "../shared/index.ts";
import {
  authorizationActionSchema,
  sessionScopeSchema,
  workspaceRoleSchema,
} from "./authorization.ts";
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

export const permissionMatrixRowSchema = z.strictObject({
  action: authorizationActionSchema,
  roles: z.array(workspaceRoleSchema),
  scope: sessionScopeSchema.nullable(),
  agent_admin: z.boolean(),
  agent_inside: z.boolean().optional().meta({
    description:
      "Whether everyone inside an agent, its admins and its managing team's members, may do it on that agent whatever their role. Absent from a server older than the field.",
  }),
  primary_owner: z.boolean(),
  outside_share: z.boolean(),
  assignable: z.boolean(),
  check: z.enum(["role", "scope", "resource", "unavailable"]),
});

export const workspacePermissionsSchema = permissionPolicySnapshotSchema.extend(
  {
    matrix: z.array(permissionMatrixRowSchema),
    users: z.array(
      z.strictObject({
        id: userIdSchema,
        name: z.string(),
        email: z.string().optional().meta({
          description: "Absent from a server older than the field.",
        }),
        role: workspaceRoleSchema,
        primary_owner: z.literal(true).optional(),
      }),
    ),
    teams: z.array(z.strictObject({ id: teamIdSchema, name: z.string() })),
    inactive_targets: z
      .array(
        z.strictObject({
          target: assignment.shape.target,
          name: z.string(),
          email: z.string().optional(),
        }),
      )
      .optional()
      .meta({
        description:
          "The deactivated members and archived teams of this workspace that the saved policy still assigns something to. Their assignments apply again once they are active. Absent from a server older than the field.",
      }),
  },
);
export type WorkspacePermissions = z.infer<typeof workspacePermissionsSchema>;

/** Preview a complete replacement. An import carries the original JSON or YAML text. */
export const permissionPreviewRequestSchema = z.strictObject({
  revision: revisionSchema,
  document: z.union([permissionPolicySchema, z.string().min(1)]),
});
export type PermissionPreviewRequest = z.infer<
  typeof permissionPreviewRequestSchema
>;
export const permissionPreviewSchema = permissionPolicySnapshotSchema.extend({
  changes: z.array(
    z.strictObject({
      section: z.enum(["groups", "roles", "assignments"]),
      id: z.string(),
      change: z.enum(["add", "edit", "remove"]),
    }),
  ),
});
export type PermissionPreview = z.infer<typeof permissionPreviewSchema>;

export const permissionExportQuerySchema = z.strictObject({
  format: z.enum(["json", "yaml"]),
});
export const permissionExportSchema = z.strictObject({ document: z.string() });

export const permissionSourceSchema = rule.extend({
  target: assignment.shape.target,
  role_id: z.uuid().nullable(),
  group_id: z.uuid().nullable(),
});
export type PermissionSource = z.infer<typeof permissionSourceSchema>;

/** The current member's workspace rights, before checking a particular target. */
export const effectivePermissionsSchema = z.strictObject({
  user_id: userIdSchema,
  role: workspaceRoleSchema,
  revision: revisionSchema,
  permissions: z.array(
    z.strictObject({
      action: authorizationActionSchema,
      result: z.enum(["allow", "deny", "unset", "conditional", "unavailable"]),
      sources: z.array(permissionSourceSchema),
      not_applied: z.array(permissionSourceSchema).optional().meta({
        description:
          "Only for the primary owner: the saved denials that do not apply to them. They apply again to this person once someone else is the primary owner. Absent when there are none.",
      }),
    }),
  ),
});
export type EffectivePermissions = z.infer<typeof effectivePermissionsSchema>;
