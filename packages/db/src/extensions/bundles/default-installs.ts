import { randomUUID } from "node:crypto";
import {
  roleHolds,
  type SkillDefaultInstallStore,
  WORKSPACE_MCP_WORKSPACE_REF,
} from "@werft-ai/platform";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { lockedRole } from "../../access-control/index.ts";
import { UUID } from "../../control-shared.ts";
import type { Database } from "../../queries.ts";
import {
  agentMcpServerSettings,
  extensionAttachments,
  extensionBundles,
  skillDefaultInstalls,
  workspaceMcpConnections,
  workspaceMcpServers,
} from "../../schema.ts";
import { notDeleted } from "../../soft-delete.ts";
import { writeSucceededReceipt } from "../../succeeded-receipt.ts";
import { lockSkillName } from "../skills/skill-git-sources.ts";
import { repositorySkills } from "./extension-bundles.ts";

/**
 * What a new agent starts with, written in the transaction that creates it:
 * every workspace MCP server is on for an agent unless turned off, so a
 * server left out of default installs, one not yet checked, or one whose
 * connection is not active, is turned off for it; a skill of the default installs is attached
 * to it, following its current version, when that version is in use: one
 * with no current version (only pending or archived versions), a repository
 * skill switched off or removed, and one the workspace already attaches or
 * forbids are left out. Agents that exist are never read here.
 */
export async function installDefaultsForNewAgent(
  tx: Database,
  input: { workspaceId: string; agentId: string; createdBy: string },
): Promise<{ skills: string[]; mcpServersOff: string[] }> {
  const workspaceId = input.workspaceId.toLowerCase();
  const servers = await tx
    .select({
      id: workspaceMcpServers.id,
      defaultInstall: workspaceMcpServers.defaultInstall,
      authKind: workspaceMcpServers.authKind,
      network: workspaceMcpServers.network,
      state: workspaceMcpConnections.state,
    })
    .from(workspaceMcpServers)
    .leftJoin(
      workspaceMcpConnections,
      and(
        eq(workspaceMcpConnections.serverId, workspaceMcpServers.id),
        eq(workspaceMcpConnections.subject, WORKSPACE_MCP_WORKSPACE_REF),
      ),
    )
    .where(
      and(
        eq(workspaceMcpServers.workspaceId, workspaceId),
        notDeleted(workspaceMcpServers),
      ),
    )
    .orderBy(asc(workspaceMcpServers.id));
  const mcpServersOff = servers
    .filter(
      (server) =>
        !server.defaultInstall ||
        server.network === "unchecked" ||
        (server.authKind !== "none" && server.state !== "active"),
    )
    .map((server) => server.id);
  if (mcpServersOff.length > 0) {
    await tx
      .insert(agentMcpServerSettings)
      .values(
        mcpServersOff.map((serverId) => ({
          agentId: input.agentId,
          workspaceId,
          serverId,
          state: "off" as const,
          stateAt: sql`now()`,
        })),
      )
      .onConflictDoNothing();
  }

  const names = (
    await tx
      .select({ name: skillDefaultInstalls.name })
      .from(skillDefaultInstalls)
      .where(eq(skillDefaultInstalls.workspaceId, workspaceId))
      .orderBy(asc(skillDefaultInstalls.name))
  ).map((row) => row.name);
  if (names.length === 0) return { skills: [], mcpServersOff };
  // In name order, as an attach takes one name's lock: an archive or a move
  // of the skill waits for the agent.
  for (const name of names) await lockSkillName(tx, workspaceId, name);
  const ofRepositories = await repositorySkills(tx, workspaceId);
  const currents = await tx
    .select({ name: extensionBundles.name, git: extensionBundles.git })
    .from(extensionBundles)
    .where(
      and(
        eq(extensionBundles.workspaceId, workspaceId),
        eq(extensionBundles.current, true),
        inArray(extensionBundles.name, names),
      ),
    )
    .for("share");
  const workspaceAttached = new Set(
    (
      await tx
        .select({ name: extensionAttachments.name })
        .from(extensionAttachments)
        .where(
          and(
            eq(extensionAttachments.workspaceId, workspaceId),
            eq(extensionAttachments.scope, "workspace"),
            inArray(extensionAttachments.name, names),
          ),
        )
    ).map((row) => row.name),
  );
  const skills = currents
    .filter((row) => {
      const availability = ofRepositories.get(row.name);
      if (availability !== undefined) return availability === "ok";
      // A GitHub version with no repository behind it is of a skill
      // registered by path and removed with its source.
      return row.git === null;
    })
    .map((row) => row.name)
    .filter((name) => !workspaceAttached.has(name))
    .sort();
  if (skills.length > 0) {
    await tx.insert(extensionAttachments).values(
      skills.map((name) => ({
        id: randomUUID(),
        workspaceId,
        scope: "agent",
        agentId: input.agentId,
        bundleId: null,
        follows: true,
        name,
        mode: "required",
        createdBy: input.createdBy,
      })),
    );
  }
  return { skills, mcpServersOff };
}

export function createPostgresSkillDefaultInstallStore(
  db: Database,
): SkillDefaultInstallStore {
  return {
    async names(workspaceId) {
      if (!UUID.test(workspaceId)) return new Set();
      const rows = await db
        .select({ name: skillDefaultInstalls.name })
        .from(skillDefaultInstalls)
        .where(eq(skillDefaultInstalls.workspaceId, workspaceId.toLowerCase()));
      return new Set(rows.map((row) => row.name));
    },

    set(input) {
      const workspaceId = input.workspaceId.toLowerCase();
      return db.transaction(async (tx) => {
        const userId = input.principal.actor?.userId;
        if (!userId) return { outcome: "actor_inactive" as const };
        const role = await lockedRole(tx, workspaceId, userId);
        if (role === null) return { outcome: "actor_inactive" as const };
        if (!roleHolds(role, "workspace.manage")) {
          return { outcome: "outranked" as const };
        }
        await lockSkillName(tx, workspaceId, input.name);
        const [version] = await tx
          .select({ id: extensionBundles.id })
          .from(extensionBundles)
          .where(
            and(
              eq(extensionBundles.workspaceId, workspaceId),
              eq(extensionBundles.name, input.name),
            ),
          )
          .limit(1);
        if (version === undefined) return { outcome: "not_found" as const };
        const changed = input.defaultInstall
          ? await tx
              .insert(skillDefaultInstalls)
              .values({ workspaceId, name: input.name, setBy: userId })
              .onConflictDoNothing()
              .returning({ name: skillDefaultInstalls.name })
          : await tx
              .delete(skillDefaultInstalls)
              .where(
                and(
                  eq(skillDefaultInstalls.workspaceId, workspaceId),
                  eq(skillDefaultInstalls.name, input.name),
                ),
              )
              .returning({ name: skillDefaultInstalls.name });
        if (changed.length === 0) {
          return { outcome: "saved" as const, receiptId: null };
        }
        const receiptId = await writeSucceededReceipt(tx, input.principal, {
          operation: "set_skill_default_install",
          resource: { kind: "skill", id: input.name },
          workspaceId,
          result: {
            name: input.name,
            before: !input.defaultInstall,
            after: input.defaultInstall,
          },
        });
        return { outcome: "saved" as const, receiptId };
      });
    },
  };
}
