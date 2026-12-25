import type {
  EffectivePermissions,
  PermissionPolicySnapshot,
  PermissionPreview,
  PermissionPreviewRequest,
  WorkspacePermissions,
} from "@werft-ai/contracts";
import { FROZEN_ONLY_ACTIONS } from "./action-rules.ts";
import { consoleSessionRequired, consoleUserOf } from "./console-session.ts";
import {
  exportPermissionPolicy,
  holdsWorkspacePermission,
  permissionEffect,
  permissionFor,
  permissionMatrix,
  permissionSources,
  previewPermissionPolicy,
  validatePermissionPolicy,
} from "./permission-policy.ts";
import type { AuthorizationPolicy, Caller } from "./policy.ts";
import type { PermissionStore } from "./ports/permission-store.ts";
import { requirePermitted } from "./require-permitted.ts";
import { NOT_FOUND, SessionServiceError } from "./service-errors.ts";

export function requirePermissionRevision(current: number, expected: number) {
  if (current !== expected)
    throw new SessionServiceError(
      "REVISION_CONFLICT",
      "Workspace permissions have changed. Review the latest revision before saving.",
    );
}

/** Only a workspace manager on the console can inspect or change assignments. */
export function createPermissionService({
  authorization,
  store,
}: {
  authorization: AuthorizationPolicy;
  store: PermissionStore;
}) {
  async function manager(caller: Caller) {
    const workspaceId = caller.ownerId;
    await requirePermitted(authorization, caller, "member.manage", {
      kind: "workspace",
      id: workspaceId,
    });
    const user = consoleUserOf(caller);
    if (
      !user ||
      user.id !== caller.actor?.userId ||
      user.workspace_id !== workspaceId ||
      caller.actor.workspaceId !== workspaceId
    )
      throw consoleSessionRequired(
        "Workspace permissions require a signed-in manager",
      );
    return { principal: caller, workspaceId, userId: user.id };
  }

  async function directory(caller: Caller) {
    const { workspaceId } = await manager(caller);
    return store.directory(workspaceId);
  }

  return {
    async get(caller: Caller): Promise<WorkspacePermissions> {
      const { previous: _undo, ...current } = await directory(caller);
      return { ...current, matrix: permissionMatrix };
    },

    async preview(
      caller: Caller,
      input: PermissionPreviewRequest,
    ): Promise<PermissionPreview> {
      const { revision, policy, users, teams, previous } =
        await directory(caller);
      requirePermissionRevision(revision, input.revision);
      return {
        revision,
        ...previewPermissionPolicy(policy, input.document, {
          user: new Set(users.map((u) => u.id)),
          team: new Set(teams.map((t) => t.id)),
          primaryOwner: users.find((u) => u.primary_owner)?.id ?? null,
          previous,
        }),
      };
    },

    async replace(caller: Caller, input: PermissionPolicySnapshot) {
      const actor = await manager(caller);
      return store.replace(actor, {
        revision: input.revision,
        policy: validatePermissionPolicy(input.policy, actor.workspaceId),
      });
    },

    async export(caller: Caller, format: "json" | "yaml") {
      const { policy } = await directory(caller);
      return { document: exportPermissionPolicy(policy, format) };
    },

    async effective(
      caller: Caller,
      userId: string,
    ): Promise<EffectivePermissions> {
      const { revision, policy, users } = await directory(caller);
      const user = users.find((u) => u.id === userId);
      if (!user) throw NOT_FOUND();
      const teams = await store.teamIds(caller.ownerId, userId);
      const primaryOwner = user.primary_owner === true;
      const sources = permissionSources(policy, userId, teams, primaryOwner);
      const denials = primaryOwner
        ? permissionSources(policy, userId, teams, false).filter(
            ({ effect }) => effect === "deny",
          )
        : [];
      return {
        user_id: userId,
        role: user.role,
        revision,
        permissions: permissionMatrix.map(
          ({
            action,
            check,
            agent_admin,
            agent_inside,
            roles,
            primary_owner,
          }) => {
            const permission = permissionFor(action);
            const paths = sources.filter((s) => s.action === permission);
            const kept = denials.filter((s) => s.action === permission);
            const row = {
              action,
              sources: paths,
              ...(kept.length ? { not_applied: kept } : {}),
            };
            if (check === "unavailable")
              return { ...row, result: "unavailable" };
            if (permissionEffect(action, paths) === "deny")
              return { ...row, result: "deny" };
            if (action === "workspace.read") return { ...row, result: "allow" };
            if (check === "scope" && !roles.includes(user.role))
              return { ...row, result: "unset" };
            if (check !== "role") return { ...row, result: "conditional" };
            const granted = holdsWorkspacePermission(
              user.role,
              action,
              paths,
              user.primary_owner,
            );
            if (!granted)
              return {
                ...row,
                result: agent_admin || agent_inside ? "conditional" : "unset",
              };
            return {
              ...row,
              result:
                primary_owner || FROZEN_ONLY_ACTIONS.has(action)
                  ? "conditional"
                  : "allow",
            };
          },
        ),
      };
    },
  };
}
