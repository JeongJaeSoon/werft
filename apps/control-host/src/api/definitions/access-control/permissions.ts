import {
  effectivePermissionsSchema,
  memberUserParamsSchema,
  permissionExportQuerySchema,
  permissionExportSchema,
  permissionPolicySnapshotSchema,
  permissionPreviewRequestSchema,
  permissionPreviewSchema,
  replaceWorkspacePermissionsRequestSchema,
  workspacePermissionsSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import { EXAMPLE_TEAM, EXAMPLE_USER_ID, EXAMPLE_WORKSPACE } from "../shared.ts";

const EXAMPLE_POLICY = {
  version: 1,
  workspace_id: EXAMPLE_WORKSPACE.id,
  roles: [],
  assignments: [
    {
      target: { kind: "user", id: EXAMPLE_USER_ID },
      roles: [],
      permissions: [{ action: "agent.create", effect: "deny" }],
    },
  ],
};

export const permissionsApi = defineApi({
  getWorkspacePermissions: {
    method: "get",
    path: "/v1/workspace/permissions",
    tag: "Members",
    summary: "Read custom roles, assignments and the permission matrix",
    description:
      "Signed-in workspace owners (`member.manage`). Returns the current revision, base role rules, active members and teams, each team with the ids of the active people in it (`member_ids`). `inactive_targets` names the deactivated members and archived teams that still have an assignment. Only actions marked `assignable` accept overrides. On a matrix row, `primary_owner` requires the workspace's primary owner. On a member, it identifies that person. Private resources also require a visibility check.",
    auth: "session",
    success: {
      status: 200,
      schema: workspacePermissionsSchema,
      description:
        "The current policy, active directory and action matrix. This example shows one row.",
      example: {
        revision: 1,
        policy: EXAMPLE_POLICY,
        teams: [
          {
            id: EXAMPLE_TEAM.id,
            name: EXAMPLE_TEAM.name,
            member_ids: [EXAMPLE_USER_ID],
          },
        ],
        users: [
          {
            id: EXAMPLE_USER_ID,
            name: "Ada",
            email: "ada@example.com",
            role: "member",
          },
        ],
        inactive_targets: [],
        matrix: [
          {
            action: "agent.create",
            roles: ["owner", "member"],
            agent_manager: false,
            team_manager: false,
            team_member: false,
            scope: null,
            primary_owner: false,
            outside_share: false,
            assignable: true,
            check: "role",
          },
        ],
      },
    },
    errors: [401, 403, 503],
  },
  previewWorkspacePermissions: {
    method: "post",
    path: "/v1/workspace/permissions/preview",
    tag: "Members",
    summary: "Review a proposed policy",
    description:
      "Signed-in workspace owners (`member.manage`). Send a policy object or the original JSON or YAML text in document. A document exported from v0.7.0 or earlier is read as roles, and the normalized data shows them. The server checks the revision, workspace, targets, references and permitted actions before returning normalized data and a diff. Nothing is saved.",
    auth: "session",
    body: permissionPreviewRequestSchema,
    requestExample: { revision: 0, document: EXAMPLE_POLICY },
    success: {
      status: 200,
      schema: permissionPreviewSchema,
      description:
        "The full proposed replacement and each added, modified or removed entry.",
      example: {
        revision: 0,
        policy: EXAMPLE_POLICY,
        changes: [
          {
            section: "assignments",
            id: `user:${EXAMPLE_USER_ID}`,
            change: "add",
          },
        ],
      },
    },
    errors: [400, 401, 403, 409, 413, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  replaceWorkspacePermissions: {
    method: "put",
    path: "/v1/workspace/permissions",
    tag: "Members",
    summary: "Apply a reviewed permission policy",
    description:
      "Signed-in workspace owners (`member.manage`). Send the revision and policy from preview. Omitted entries are removed. The save rechecks the editor and live targets, and the people of each team in `shown_teams`. On REVISION_CONFLICT, read and review the current policy again. A change records a set_workspace_permissions receipt.",
    auth: "session",
    body: replaceWorkspacePermissionsRequestSchema,
    requestExample: { revision: 0, policy: EXAMPLE_POLICY },
    success: {
      status: 200,
      schema: permissionPolicySnapshotSchema,
      description:
        "The saved document and revision. Saving identical content preserves the revision.",
      example: { revision: 1, policy: EXAMPLE_POLICY },
    },
    errors: [400, 401, 403, 409, 413, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  exportWorkspacePermissions: {
    method: "get",
    path: "/v1/workspace/permissions/export",
    tag: "Members",
    summary: "Export the saved policy",
    description:
      "Signed-in workspace owners (`member.manage`). Choose json or yaml. The document contains workspace-local identifiers. It omits memberships, resource relationships, credentials and the revision.",
    auth: "session",
    query: permissionExportQuerySchema,
    success: {
      status: 200,
      schema: permissionExportSchema,
      description: "The current policy encoded as requested.",
      example: { document: JSON.stringify(EXAMPLE_POLICY, null, 2) },
    },
    errors: [400, 401, 403, 503],
  },
  getEffectivePermissions: {
    method: "get",
    path: "/v1/members/{user_id}/permissions",
    params: memberUserParamsSchema,
    tag: "Members",
    summary: "Explain a member’s saved permissions",
    description:
      "Signed-in workspace owners (`member.manage`). Returns effects and their direct, team and custom role sources. Denials take priority, except for the primary owner: their denials are listed in `not_applied` and change nothing. A conditional result still needs the actual resource or scope check. An inactive or unknown member returns 404.",
    auth: "session",
    success: {
      status: 200,
      schema: effectivePermissionsSchema,
      description:
        "The base role and effective actions. This example shows one direct denial.",
      example: {
        revision: 1,
        user_id: EXAMPLE_USER_ID,
        role: "member",
        permissions: [
          {
            action: "agent.create",
            result: "deny",
            sources: [
              {
                target: { kind: "user", id: EXAMPLE_USER_ID },
                action: "agent.create",
                effect: "deny",
                role_id: null,
              },
            ],
          },
        ],
      },
    },
    errors: [401, 403, 404, 503],
  },
});
