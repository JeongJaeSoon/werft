import { randomUUID } from "node:crypto";
import type { SlackEventAgent, SlackEventKey } from "@werft-ai/contracts";
import type {
  AgentIdentityRecord,
  AgentIdentityStore,
  LinkAgentIdentityResult,
  Principal,
  RevokeAgentIdentityResult,
  RoleAction,
} from "@werft-ai/platform";
import { receiptActorOf } from "@werft-ai/platform";
import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { UUID } from "../control-shared.ts";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  agentIdentities,
  agents,
  slackInstallations,
  surfaceBindings,
} from "../schema.ts";
import { insertPrincipalReceipt } from "../sessions/index.ts";
import { holdsRight } from "./api-keys.ts";
import {
  bindCredentialRef,
  releaseCredentialRefs,
} from "./credential-bindings.ts";
import { lockedRole } from "./people-locks.ts";

// Lock order: the actor's membership, the agent, the install, the identity
// rows, the agent's surface bindings, then the credential name, as the api
// key, surface binding and credential binding stores take theirs.

const columns = {
  id: agentIdentities.id,
  workspaceId: agentIdentities.workspaceId,
  agentId: agentIdentities.agentId,
  provider: agentIdentities.provider,
  installationId: agentIdentities.installationId,
  appId: slackInstallations.appId,
  teamId: slackInstallations.teamId,
  externalPrincipalId: agentIdentities.externalPrincipalId,
  credentialRef: agentIdentities.credentialRef,
  status: agentIdentities.status,
  revision: agentIdentities.revision,
  createdBy: agentIdentities.createdBy,
  createdAt: agentIdentities.createdAt,
  revokedAt: agentIdentities.revokedAt,
};

async function findIdentity(
  tx: Database,
  where: ReturnType<typeof and>,
  lock: boolean,
): Promise<AgentIdentityRecord | null> {
  const query = tx
    .select(columns)
    .from(agentIdentities)
    .innerJoin(
      slackInstallations,
      eq(slackInstallations.id, agentIdentities.installationId),
    )
    .where(where)
    .limit(1);
  const [row] = await (lock
    ? query.for("update", { of: agentIdentities })
    : query);
  return row ?? null;
}

async function writeReceipt(
  tx: Database,
  principal: Principal,
  operation: "link_agent_identity" | "revoke_agent_identity",
  identity: AgentIdentityRecord,
  changed: { agent_account_public_channels?: false } = {},
): Promise<string> {
  const id = randomUUID();
  await insertPrincipalReceipt(tx, principal, {
    id,
    ownerId: identity.workspaceId,
    actor: receiptActorOf(principal),
    operation,
    targetRef: {
      resource: { kind: "agent", id: identity.agentId },
      workspace_id: identity.workspaceId,
    },
    status: "succeeded",
    // The token's name, never a value: the row holds none.
    result: {
      agent_identity_id: identity.id,
      provider: identity.provider,
      app_id: identity.appId,
      team_id: identity.teamId,
      bot_user_id: identity.externalPrincipalId,
      credential_ref: identity.credentialRef,
      revision: identity.revision,
      ...changed,
    },
  });
  return id;
}

// The caller's role and right as they stand under the share locks, so a
// demotion committed after the policy's decision is seen here.
export async function callerHoldsRight(
  tx: Database,
  principal: Principal,
  workspaceId: string,
  agentId: string,
  action: RoleAction,
): Promise<{ userId: string } | { outcome: "actor_inactive" | "outranked" }> {
  const userId = principal.actor?.userId;
  if (!userId) return { outcome: "actor_inactive" };
  const role = await lockedRole(tx, workspaceId, userId);
  if (role === null) return { outcome: "actor_inactive" };
  return (await holdsRight(tx, workspaceId, userId, {
    role,
    action,
    agentId,
  }))
    ? { userId }
    : { outcome: "outranked" };
}

async function link(
  db: Database,
  input: Parameters<AgentIdentityStore["link"]>[0],
): Promise<LinkAgentIdentityResult> {
  const { workspaceId } = input;
  if (!UUID.test(input.agentId)) return { outcome: "agent_not_found" };
  const agentId = input.agentId.toLowerCase();
  return db.transaction(async (tx) => {
    const right = await callerHoldsRight(
      tx,
      input.principal,
      workspaceId,
      agentId,
      "binding.manage",
    );
    if ("outcome" in right) return right;
    const { userId } = right;
    const [agent] = await tx
      .select({ status: agents.status })
      .from(agents)
      .where(and(eq(agents.id, agentId), eq(agents.workspaceId, workspaceId)))
      .limit(1)
      .for("no key update");
    if (!agent || agent.status === "archived") {
      return { outcome: "agent_not_found" };
    }
    // Every link to one install queues here, and a revoke or re-verify of
    // the install waits for this one to commit.
    const [installation] = await tx
      .select({
        id: slackInstallations.id,
        status: slackInstallations.status,
        botUserId: slackInstallations.botUserId,
      })
      .from(slackInstallations)
      .where(
        and(
          eq(slackInstallations.appId, input.key.appId),
          eq(slackInstallations.teamId, input.key.teamId),
          eq(slackInstallations.workspaceId, workspaceId),
        ),
      )
      .for("update");
    if (
      !installation ||
      installation.status !== "verified" ||
      installation.botUserId === null
    ) {
      return { outcome: "not_installed" };
    }
    const holder = await findIdentity(
      tx,
      and(
        eq(agentIdentities.installationId, installation.id),
        eq(agentIdentities.status, "active"),
      ),
      true,
    );
    if (holder) {
      return holder.agentId === agentId
        ? { outcome: "exists", identity: holder }
        : { outcome: "taken" };
    }
    const id = randomUUID();
    // The bot token's name is this identity's alone.
    const bound = await bindCredentialRef(tx, {
      principal: input.principal,
      workspaceId,
      credentialRef: input.credentialRef,
      identityId: id,
      boundBy: userId,
    });
    if (bound === "ref_in_use") {
      return { outcome: "credential_ref_in_use" };
    }
    // An agent back in Slack starts with its own account off everywhere: its
    // channels' switches went with the bindings, and this is what new ones
    // follow.
    const turnedOff = await tx
      .update(agents)
      .set({ agentAccountPublicChannels: false, updatedAt: DB_NOW })
      .where(
        and(
          eq(agents.id, agentId),
          eq(agents.agentAccountPublicChannels, true),
          sql`EXISTS (SELECT 1 FROM ${agentIdentities}
            WHERE ${agentIdentities.agentId} = ${agentId}::uuid
              AND ${agentIdentities.status} = 'revoked')`,
        ),
      )
      .returning({ id: agents.id });
    await tx.insert(agentIdentities).values({
      id,
      workspaceId,
      agentId,
      provider: "slack_bot",
      installationId: installation.id,
      externalPrincipalId: installation.botUserId,
      credentialRef: input.credentialRef,
      createdBy: userId,
      createdAt: DB_NOW,
    });
    const identity = await findIdentity(tx, eq(agentIdentities.id, id), false);
    if (!identity) throw new Error(`agent identity ${id} vanished in its tx`);
    const receiptId = await writeReceipt(
      tx,
      input.principal,
      "link_agent_identity",
      identity,
      turnedOff.length > 0 ? { agent_account_public_channels: false } : {},
    );
    return { outcome: "linked", identity, receiptId };
  });
}

async function revokeIdentityRow(
  tx: Database,
  identity: Pick<
    AgentIdentityRecord,
    "id" | "workspaceId" | "agentId" | "installationId"
  >,
  revokedBy: string | null,
): Promise<number> {
  await tx
    .update(agentIdentities)
    .set({
      status: "revoked",
      revokedAt: DB_NOW,
      revokedBy,
      revision: sql`${agentIdentities.revision} + 1`,
    })
    .where(eq(agentIdentities.id, identity.id));
  // The agent's channels in that install go with it: the next agent the
  // install is linked to starts from none, and cannot write these.
  const bindings = await tx
    .update(surfaceBindings)
    .set({
      status: "revoked",
      home: false,
      revokedAt: DB_NOW,
      updatedAt: DB_NOW,
      revision: sql`${surfaceBindings.revision} + 1`,
    })
    .where(
      and(
        eq(surfaceBindings.agentId, identity.agentId),
        eq(surfaceBindings.installationId, identity.installationId),
        isNull(surfaceBindings.revokedAt),
      ),
    )
    .returning({ id: surfaceBindings.id });
  await releaseCredentialRefs(tx, {
    workspaceId: identity.workspaceId,
    identityId: identity.id,
  });
  return bindings.length;
}

/**
 * Revokes the install's active identity, with its bindings, when Slack took
 * the install away (no person acting) or its app was deleted (`revokedBy`).
 * The caller holds the install row's lock. Nothing is active on a repeat,
 * so a repeat changes nothing. Returns how many of each it closed.
 */
export async function revokeInstallationIdentities(
  tx: Database,
  installationId: string,
  revokedBy: string | null = null,
): Promise<{ identities: number; bindings: number }> {
  const active = await tx
    .select({
      id: agentIdentities.id,
      workspaceId: agentIdentities.workspaceId,
      agentId: agentIdentities.agentId,
      installationId: agentIdentities.installationId,
    })
    .from(agentIdentities)
    .where(
      and(
        eq(agentIdentities.installationId, installationId),
        eq(agentIdentities.status, "active"),
      ),
    )
    .orderBy(asc(agentIdentities.id))
    .for("update");
  let bindings = 0;
  for (const identity of active) {
    bindings += await revokeIdentityRow(tx, identity, revokedBy);
  }
  return { identities: active.length, bindings };
}

/**
 * Revokes the agent's active identities, with their bindings and bot token
 * names, for the agent's delete. The caller holds the agent row's lock.
 */
export async function revokeAgentIdentities(
  tx: Database,
  agentId: string,
  revokedBy: string,
): Promise<string[]> {
  const active = await tx
    .select({
      id: agentIdentities.id,
      workspaceId: agentIdentities.workspaceId,
      agentId: agentIdentities.agentId,
      installationId: agentIdentities.installationId,
    })
    .from(agentIdentities)
    .where(
      and(
        eq(agentIdentities.agentId, agentId),
        eq(agentIdentities.status, "active"),
      ),
    )
    .orderBy(asc(agentIdentities.id))
    .for("update");
  for (const identity of active) {
    await revokeIdentityRow(tx, identity, revokedBy);
  }
  return active.map((identity) => identity.id);
}

async function revoke(
  db: Database,
  input: Parameters<AgentIdentityStore["revoke"]>[0],
): Promise<RevokeAgentIdentityResult> {
  const { workspaceId } = input;
  if (!UUID.test(input.agentId) || !UUID.test(input.identityId)) {
    return { outcome: "not_found" };
  }
  const agentId = input.agentId.toLowerCase();
  return db.transaction(async (tx) => {
    const right = await callerHoldsRight(
      tx,
      input.principal,
      workspaceId,
      agentId,
      "binding.manage",
    );
    if ("outcome" in right) return right;
    const current = await findIdentity(
      tx,
      and(
        eq(agentIdentities.id, input.identityId.toLowerCase()),
        eq(agentIdentities.agentId, agentId),
        eq(agentIdentities.workspaceId, workspaceId),
      ),
      true,
    );
    if (!current) return { outcome: "not_found" };
    if (current.status === "revoked") {
      return { outcome: "already_revoked", identity: current };
    }
    await revokeIdentityRow(tx, current, right.userId);
    const identity = await findIdentity(
      tx,
      eq(agentIdentities.id, current.id),
      false,
    );
    if (!identity) throw new Error(`agent identity ${current.id} vanished`);
    const receiptId = await writeReceipt(
      tx,
      input.principal,
      "revoke_agent_identity",
      identity,
    );
    return { outcome: "revoked", identity, receiptId };
  });
}

/**
 * The bot users of every Slack app of this install in one Slack team,
 * whichever workspace or state; a revoked app's bot may still post.
 */
export async function werftBotUserIds(
  db: Database,
  teamId: string,
): Promise<string[]> {
  const rows = await db
    .selectDistinct({ botUserId: slackInstallations.botUserId })
    .from(slackInstallations)
    .where(eq(slackInstallations.teamId, teamId));
  return rows.flatMap((row) => (row.botUserId === null ? [] : [row.botUserId]));
}

const teamBots = alias(slackInstallations, "team_bots");

/**
 * The agent a Slack event's app and team name now: the install, its active
 * identity and the agent, read in one statement so a revoke committing between
 * reads cannot pair a revoked install with a live identity. An event that
 * waited in the inbox while its identity or install was revoked resolves to a
 * drop.
 */
export async function resolveSlackEventAgent(
  db: Database,
  key: SlackEventKey,
): Promise<SlackEventAgent> {
  // (app_id, team_id) is unique, so every joined row is that install's.
  const [row] = await db
    .select({
      installationId: slackInstallations.id,
      workspaceId: slackInstallations.workspaceId,
      installationStatus: slackInstallations.status,
      botUserId: slackInstallations.botUserId,
      identityId: agentIdentities.id,
      identityStatus: agentIdentities.status,
      agentId: agentIdentities.agentId,
      revision: agentIdentities.revision,
      externalPrincipalId: agentIdentities.externalPrincipalId,
      credentialRef: agentIdentities.credentialRef,
      agentStatus: agents.status,
      allowedBotUserIds: agents.slackAllowedBotUserIds,
      // In the same statement, so the event's snapshot holds these too.
      werftBotUserIds: sql<
        string[]
      >`coalesce((select array_agg(distinct ${teamBots.botUserId}) from ${slackInstallations} ${teamBots} where ${teamBots.teamId} = ${slackInstallations.teamId} and ${teamBots.botUserId} is not null), '{}')`,
    })
    .from(slackInstallations)
    .leftJoin(
      agentIdentities,
      eq(agentIdentities.installationId, slackInstallations.id),
    )
    .leftJoin(agents, eq(agents.id, agentIdentities.agentId))
    .where(
      and(
        eq(slackInstallations.appId, key.appId),
        eq(slackInstallations.teamId, key.teamId),
      ),
    )
    // The active row if there is one, else the latest revoked.
    .orderBy(
      sql`${agentIdentities.status} = 'active' DESC NULLS LAST`,
      desc(agentIdentities.createdAt),
    )
    .limit(1);
  if (!row) return { status: "dropped", reason: "not_installed" };
  if (row.installationStatus === "revoked") {
    return { status: "dropped", reason: "installation_revoked" };
  }
  if (row.installationStatus !== "verified") {
    return { status: "dropped", reason: "installation_unverified" };
  }
  if (
    row.identityId === null ||
    row.agentId === null ||
    row.revision === null ||
    row.externalPrincipalId === null ||
    row.credentialRef === null
  ) {
    return { status: "dropped", reason: "unidentified" };
  }
  if (row.identityStatus !== "active") {
    return { status: "dropped", reason: "identity_revoked" };
  }
  if (row.externalPrincipalId !== row.botUserId) {
    return { status: "dropped", reason: "bot_mismatch" };
  }
  if (row.agentStatus === "archived") {
    return { status: "dropped", reason: "agent_archived" };
  }
  return {
    status: "resolved",
    workspaceId: row.workspaceId,
    agentId: row.agentId,
    identity: { id: row.identityId, revision: row.revision },
    installationId: row.installationId,
    botUserId: row.externalPrincipalId,
    credentialRef: row.credentialRef,
    allowedBotUserIds: row.allowedBotUserIds ?? [],
    werftBotUserIds: row.werftBotUserIds,
  };
}

export function createPostgresAgentIdentityStore(
  db: Database,
): AgentIdentityStore {
  return {
    link: (input) => link(db, input),
    revoke: (input) => revoke(db, input),
    async list(workspaceId, agentId, limit) {
      if (!UUID.test(agentId)) return [];
      return db
        .select(columns)
        .from(agentIdentities)
        .innerJoin(
          slackInstallations,
          eq(slackInstallations.id, agentIdentities.installationId),
        )
        .where(
          and(
            eq(agentIdentities.workspaceId, workspaceId),
            eq(agentIdentities.agentId, agentId.toLowerCase()),
          ),
        )
        .orderBy(
          asc(agentIdentities.status),
          desc(agentIdentities.createdAt),
          desc(agentIdentities.id),
        )
        .limit(limit);
    },
    resolveSlackEvent: (key) => resolveSlackEventAgent(db, key),
  };
}

/**
 * That the agent has an identity, revoked or not, in the outer statement's
 * install named `install`.
 */
export const agentIdentityOfInstall = (install: "i", agentId: string) =>
  sql`EXISTS (
          SELECT 1 FROM agent_identities a
          WHERE a.installation_id = ${sql.raw(install)}.id
            AND a.agent_id = ${agentId}::uuid)`;

/** The install's live agent identity, if it has one. */
export async function liveIdentityOfInstall(
  db: Database,
  installationId: string,
): Promise<{ workspaceId: string; agentId: string } | null> {
  const [row] = await db
    .select({
      workspaceId: agentIdentities.workspaceId,
      agentId: agentIdentities.agentId,
    })
    .from(agentIdentities)
    .where(liveIdentityIn(installationId))
    .limit(1);
  return row ?? null;
}

/** That the install's agent identity is still live, for a write's WHERE. */
export const installStillLive = (installationId: string) =>
  sql`EXISTS (SELECT 1 FROM agent_identities
    WHERE installation_id = ${installationId} AND status = 'active')`;

const liveIdentityIn = (installationId: string) =>
  and(
    eq(agentIdentities.installationId, installationId),
    eq(agentIdentities.status, "active"),
  );
