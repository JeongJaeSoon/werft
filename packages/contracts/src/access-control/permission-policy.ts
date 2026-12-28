import { z } from "zod";
import {
  photoUrlSchema,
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
const customRole = z.strictObject({
  id: z.uuid().toLowerCase(),
  name,
  permissions: z.array(rule),
});
const assignment = z.strictObject({
  target: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("user"), id: userIdSchema.toLowerCase() }),
    z.strictObject({ kind: z.literal("team"), id: teamIdSchema.toLowerCase() }),
  ]),
  roles: z.array(customRole.shape.id),
  permissions: z.array(rule),
});

/**
 * A complete workspace policy: the roles its owners made, and who has each.
 * A role says only what it allows or denies; whom it is for is the
 * assignment's. The built-in roles are relations and stay outside this
 * document. IDs survive renames and are local to the workspace.
 */
export const permissionPolicySchema = z.strictObject({
  version: z.literal(1),
  workspace_id: workspaceIdSchema.toLowerCase(),
  roles: z.array(customRole),
  assignments: z.array(assignment),
});
export type PermissionPolicy = z.infer<typeof permissionPolicySchema>;
/** A role a workspace's owners made, beside the built-in ones. */
export type CustomRole = z.infer<typeof customRole>;
export type WorkspacePermissionRule = z.infer<typeof rule>;
export type PermissionAssignment = z.infer<typeof assignment>;

export const permissionPolicySnapshotSchema = z.strictObject({
  revision: revisionSchema,
  policy: permissionPolicySchema,
});
export type PermissionPolicySnapshot = z.infer<
  typeof permissionPolicySnapshotSchema
>;

/** The people an owner was shown for a team when they reviewed the change. */
const shownTeam = z.strictObject({
  team_id: teamIdSchema.toLowerCase(),
  member_ids: z.array(userIdSchema.toLowerCase()),
});
export const replaceWorkspacePermissionsRequestSchema =
  permissionPolicySnapshotSchema.extend({
    shown_teams: z.array(shownTeam).optional().meta({
      description:
        "The teams the reviewer was shown, each with the `member_ids` read with it. The save is refused with REVISION_CONFLICT when a team's active people are no longer those.",
    }),
  });
export type ReplaceWorkspacePermissionsRequest = z.infer<
  typeof replaceWorkspacePermissionsRequestSchema
>;

export const permissionMatrixRowSchema = z.strictObject({
  action: authorizationActionSchema,
  roles: z.array(workspaceRoleSchema),
  scope: sessionScopeSchema.nullable(),
  agent_manager: z.boolean().meta({
    description:
      "Whether an agent's managers may do it on that agent whatever their role.",
  }),
  team_manager: z.boolean().optional().meta({
    description:
      "Whether a team's managers may do it, on the team or on an agent the team has. Absent from a server older than the field.",
  }),
  team_member: z.boolean().meta({
    description:
      "Whether the members of the team may do it too. Never true where `team_manager` is false.",
  }),
  primary_owner: z.boolean(),
  outside_share: z.boolean(),
  assignable: z.boolean(),
  check: z.enum(["role", "scope", "resource"]),
});

export const workspacePermissionsSchema = permissionPolicySnapshotSchema.extend(
  {
    matrix: z.array(permissionMatrixRowSchema),
    users: z.array(
      z.strictObject({
        id: userIdSchema,
        name: z.string(),
        /** Absent from a server older than the field, as `inactive_targets`. */
        email: z.string().optional(),
        photo_url: photoUrlSchema,
        role: workspaceRoleSchema,
        primary_owner: z.literal(true).optional(),
      }),
    ),
    teams: z.array(
      z.strictObject({
        id: teamIdSchema,
        name: z.string(),
        member_ids: z.array(userIdSchema).optional().meta({
          description:
            "The active people in the team now: whom an assignment to it reaches. Absent from a server older than the field.",
        }),
      }),
    ),
    /**
     * Deactivated members and archived teams the saved policy still names.
     * Their assignments apply again once they are active.
     */
    inactive_targets: z
      .array(
        z.strictObject({
          target: assignment.shape.target,
          name: z.string(),
          email: z.string().optional(),
        }),
      )
      .optional(),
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
      section: z.enum(["roles", "assignments"]),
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
  /** The custom role it came through; null for a rule set on the target itself. */
  role_id: z.uuid().nullable(),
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
      result: z.enum(["allow", "deny", "unset", "conditional"]),
      sources: z.array(permissionSourceSchema),
      /** Saved denials that do not apply while they are the primary owner. */
      not_applied: z.array(permissionSourceSchema).optional(),
    }),
  ),
});
export type EffectivePermissions = z.infer<typeof effectivePermissionsSchema>;
