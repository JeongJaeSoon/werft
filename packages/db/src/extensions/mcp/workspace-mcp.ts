import type { SecretPurpose, UserId, WorkspaceRole } from "@werft-ai/contracts";
import {
  MANAGEMENT_ROLES,
  type Principal,
  type SecretKey,
  type SecretOwnerRef,
  type SecretSlot,
  WORKSPACE_MCP_WORKSPACE_REF as SUBJECT,
  secretOwnerRef,
  type WorkspaceMcpCredential,
  type WorkspaceMcpOAuthPin,
  type WorkspaceMcpRevocation,
  type WorkspaceMcpServerRecord,
  type WorkspaceMcpStore,
  type WorkspaceMcpSubject,
  workspaceMcpAcceptedAuthKinds,
  workspaceMcpSubjectRef,
} from "@werft-ai/platform";
import { and, asc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { lockedRole } from "../../access-control/index.ts";
import { DB_NOW } from "../../db-clock.ts";
import type { Database } from "../../queries.ts";
import {
  agentWorkspaceMcpServers,
  agentWorkspaceMcpServersOff,
  agentWorkspaceMcpServerTools,
  secretValues,
  users,
  workspaceMcpConnections,
  workspaceMcpServers,
} from "../../schema.ts";
import {
  deleteSecretInTx,
  readSecretInTx,
  writeSecretInTx,
} from "../../secrets/index.ts";
import { writeSystemReceipt } from "../../sessions/index.ts";
import { deletedBy, notDeleted } from "../../soft-delete.ts";
import { writeSucceededReceipt } from "../../succeeded-receipt.ts";
import { toolsReadOnlyOf } from "./tool-rules.ts";

// Workspace MCP servers and their one connection. Every write by a person re-reads their role under
// lock and writes a receipt in the same transaction; no receipt or error
// carries a credential.

const MANAGERS: readonly WorkspaceRole[] =
  MANAGEMENT_ROLES["workspace.manage"] ?? [];
/** The person's: they go on disconnect and on a new client. */
const PERSON_PURPOSES = [
  "mcp_access_token",
  "mcp_refresh_token",
  "mcp_pkce_verifier",
] as const satisfies readonly SecretPurpose[];
const ALL_PURPOSES = [
  ...PERSON_PURPOSES,
  "mcp_client_secret",
  "mcp_bearer_token",
] as const satisfies readonly SecretPurpose[];

// Every subject below is named by the caller. None defaults to the
// workspace's: a subject left out must not read the workspace's credential.
const ownerOf = (serverId: string, subject: string) => ({
  kind: "workspace_mcp" as const,
  id: `${serverId.toLowerCase()}:${subject}`,
});
const slotOf = (
  workspaceId: string,
  serverId: string,
  purpose: SecretPurpose,
  subject: string,
): SecretSlot => ({ workspaceId, owner: ownerOf(serverId, subject), purpose });
/** The kinds a server row takes connections with. */
const acceptedOf = (server: typeof workspaceMcpServers.$inferSelect) =>
  workspaceMcpAcceptedAuthKinds(server.authKind, server.acceptedAuthKinds);
/** The one connection row a write to `subject`'s connection may touch. */
const connectionOf = (
  serverId: string | typeof workspaceMcpServers.id,
  subject: string,
) =>
  and(
    eq(workspaceMcpConnections.serverId, serverId),
    eq(workspaceMcpConnections.subject, subject),
  );

async function stillManager(
  tx: Database,
  workspaceId: string,
  userId: string,
): Promise<boolean> {
  const role = await lockedRole(tx, workspaceId, userId);
  return role !== null && MANAGERS.includes(role);
}

async function writeReceipt(
  tx: Database,
  principal: Principal,
  workspaceId: string,
  operation:
    | "create_workspace_mcp_server"
    | "delete_workspace_mcp_server"
    | "set_workspace_mcp_credential"
    | "connect_workspace_mcp_server"
    | "disconnect_workspace_mcp_server"
    | "set_workspace_mcp_tools",
  result: Record<string, unknown>,
): Promise<void> {
  await writeSucceededReceipt(tx, principal, {
    operation,
    resource: { kind: "workspace", id: workspaceId },
    workspaceId,
    result,
  });
}

const creator = alias(users, "workspace_mcp_creator");
const connector = alias(users, "workspace_mcp_connector");

async function readRecords(
  db: Database,
  workspaceId: string,
  serverId: string | null,
  subject: string,
): Promise<WorkspaceMcpServerRecord[]> {
  const ws = workspaceId.toLowerCase();
  const rows = await db
    .select({
      server: workspaceMcpServers,
      connection: workspaceMcpConnections,
      creatorName: creator.displayName,
      connectorName: connector.displayName,
    })
    .from(workspaceMcpServers)
    .leftJoin(
      workspaceMcpConnections,
      connectionOf(workspaceMcpServers.id, subject),
    )
    .leftJoin(creator, eq(creator.id, workspaceMcpServers.createdByUserId))
    .leftJoin(
      connector,
      eq(connector.id, workspaceMcpConnections.connectedByUserId),
    )
    .where(
      and(
        eq(workspaceMcpServers.workspaceId, ws),
        serverId === null
          ? undefined
          : eq(workspaceMcpServers.id, serverId.toLowerCase()),
        notDeleted(workspaceMcpServers),
      ),
    )
    .orderBy(asc(workspaceMcpServers.name));
  if (rows.length === 0) return [];
  // The OAuth client is the server's, so its secret is under the workspace.
  const refs = rows.flatMap((row) =>
    [subject, SUBJECT].map(
      (owner) =>
        secretOwnerRef(ownerOf(row.server.id, owner)) as SecretOwnerRef,
    ),
  );
  const secrets = await db
    .select({
      ownerRef: secretValues.ownerRef,
      purpose: secretValues.purpose,
      last4: secretValues.last4,
    })
    .from(secretValues)
    .where(
      and(
        eq(secretValues.workspaceId, ws),
        inArray(secretValues.ownerRef, refs),
        inArray(secretValues.purpose, [
          "mcp_bearer_token",
          "mcp_client_secret",
        ]),
      ),
    );
  const secretOf = (serverId: string, purpose: SecretPurpose) =>
    secrets.find(
      (secret) =>
        secret.ownerRef ===
          secretOwnerRef(
            ownerOf(
              serverId,
              purpose === "mcp_client_secret" ? SUBJECT : subject,
            ),
          ) && secret.purpose === purpose,
    );
  return rows.map(({ server, connection, creatorName, connectorName }) => ({
    id: server.id,
    workspaceId: server.workspaceId,
    name: server.name,
    url: server.url,
    authKind: server.authKind,
    acceptedAuthKinds: acceptedOf(server),
    oauth: server.oauth,
    network: server.network ?? null,
    tools: server.tools.map(({ name, description }) => ({ name, description })),
    toolsUnlistable: server.toolsUnlistable,
    toolsSkipped: server.toolsSkipped,
    toolsIncomplete: server.toolsIncomplete,
    toolsReadAt: server.toolsReadAt,
    toolDefault: server.toolDefault,
    toolsReadOnly: toolsReadOnlyOf(server),
    toolChoices: server.toolChoices,
    defaultInstall: server.defaultInstall,
    createdBy:
      server.createdByUserId === null || creatorName === null
        ? null
        : { userId: server.createdByUserId, displayName: creatorName },
    createdAt: server.createdAt,
    connection: {
      state: connection?.state ?? "none",
      authKind: connection?.authKind ?? null,
      reauthReason: connection?.reauthReason ?? null,
      generation: connection?.generation ?? 0,
      connectedBy:
        connection?.connectedByUserId == null || connectorName === null
          ? null
          : {
              userId: connection.connectedByUserId,
              displayName: connectorName,
            },
      connectedAt: connection?.connectedAt ?? null,
      accessExpiresAt: connection?.accessExpiresAt ?? null,
      grantedScope: connection?.grantedScope ?? null,
      refreshFailedAt: connection?.refreshFailedAt ?? null,
    },
    bearerLast4: secretOf(server.id, "mcp_bearer_token")?.last4 ?? null,
    hasClientSecret: secretOf(server.id, "mcp_client_secret") !== undefined,
  }));
}

async function readRecord(
  db: Database,
  workspaceId: string,
  serverId: string,
  subject: string,
): Promise<WorkspaceMcpServerRecord | null> {
  return (await readRecords(db, workspaceId, serverId, subject))[0] ?? null;
}

/** The server row of the workspace, locked, or null. */
async function heldServer(tx: Database, workspaceId: string, serverId: string) {
  const [row] = await tx
    .select()
    .from(workspaceMcpServers)
    .where(
      and(
        eq(workspaceMcpServers.workspaceId, workspaceId.toLowerCase()),
        eq(workspaceMcpServers.id, serverId.toLowerCase()),
        notDeleted(workspaceMcpServers),
      ),
    )
    .for("update");
  return row ?? null;
}

/** `subject`'s connection row, locked, or null. */
async function lockedConnection(
  tx: Database,
  serverId: string,
  subject: string,
) {
  const [row] = await tx
    .select()
    .from(workspaceMcpConnections)
    .where(connectionOf(serverId, subject))
    .for("update");
  return row ?? null;
}

async function heldConnection(tx: Database, serverId: string) {
  const row = await lockedConnection(tx, serverId, SUBJECT);
  if (!row) throw new Error("a workspace MCP server has no connection row");
  return row;
}

const DISCONNECTED = {
  state: "none" as const,
  reauthReason: null,
  pendingFlowId: null,
  pendingStateSha256: null,
  pendingStartedByUserId: null,
  pendingExpiresAt: null,
  connectedByUserId: null,
  connectedAt: null,
  accessExpiresAt: null,
  grantedScope: null,
  refreshFailedAt: null,
};

/**
 * What to revoke once the person's tokens are gone: the refresh token, or
 * the access token without one. Read before they are deleted.
 */
async function revocationOf(
  tx: Database,
  key: SecretKey,
  workspaceId: string,
  serverId: string,
  oauth: WorkspaceMcpOAuthPin | null,
): Promise<WorkspaceMcpRevocation | null> {
  if (oauth === null || oauth.revocationEndpoint === null) return null;
  const refresh = await readSecretInTx(
    tx,
    key,
    slotOf(workspaceId, serverId, "mcp_refresh_token", SUBJECT),
  );
  const token =
    refresh ??
    (await readSecretInTx(
      tx,
      key,
      slotOf(workspaceId, serverId, "mcp_access_token", SUBJECT),
    ));
  if (token === null) return null;
  return {
    oauth,
    token,
    hint: refresh === null ? "access_token" : "refresh_token",
    clientSecret: await readSecretInTx(
      tx,
      key,
      slotOf(workspaceId, serverId, "mcp_client_secret", SUBJECT),
    ),
  };
}

async function deleteSecrets(
  tx: Database,
  workspaceId: string,
  serverId: string,
  purposes: readonly SecretPurpose[],
  subject: string,
): Promise<void> {
  for (const purpose of purposes) {
    await deleteSecretInTx(tx, slotOf(workspaceId, serverId, purpose, subject));
  }
}

/**
 * Drops `subject`'s connections, row and secrets, in one workspace or (null)
 * all of them: the agent is deleted, or the person's access ends. Nothing is
 * revoked, as on offboarding: there is no outbound call in the transaction.
 */
export async function dropWorkspaceMcpConnectionsOf(
  tx: Database,
  workspaceId: string | null,
  subject: Exclude<WorkspaceMcpSubject, { kind: "workspace" }>,
): Promise<number> {
  const ref = workspaceMcpSubjectRef(subject);
  const held = await tx
    .select({
      serverId: workspaceMcpConnections.serverId,
      workspaceId: workspaceMcpServers.workspaceId,
    })
    .from(workspaceMcpConnections)
    .innerJoin(
      workspaceMcpServers,
      eq(workspaceMcpServers.id, workspaceMcpConnections.serverId),
    )
    .where(
      and(
        eq(workspaceMcpConnections.subject, ref),
        workspaceId === null
          ? undefined
          : eq(workspaceMcpServers.workspaceId, workspaceId.toLowerCase()),
      ),
    )
    .orderBy(asc(workspaceMcpConnections.serverId))
    .for("update", { of: workspaceMcpConnections });
  for (const row of held) {
    await deleteSecrets(tx, row.workspaceId, row.serverId, ALL_PURPOSES, ref);
    await tx
      .delete(workspaceMcpConnections)
      .where(connectionOf(row.serverId, ref));
  }
  return held.length;
}

/**
 * Disconnects every connection `userId` made, in one workspace or (null) all of
 * them, when their membership or account is disabled. The tokens are
 * dropped without revocation: there is no outbound call inside the
 * offboarding transaction.
 */
export async function disconnectWorkspaceMcpOf(
  tx: Database,
  userId: string,
  workspaceId: string | null,
): Promise<number> {
  const held = await tx
    .select({
      serverId: workspaceMcpConnections.serverId,
      workspaceId: workspaceMcpServers.workspaceId,
    })
    .from(workspaceMcpConnections)
    .innerJoin(
      workspaceMcpServers,
      eq(workspaceMcpServers.id, workspaceMcpConnections.serverId),
    )
    .where(
      and(
        eq(workspaceMcpConnections.subject, SUBJECT),
        or(
          and(
            eq(workspaceMcpConnections.connectedByUserId, userId),
            ne(workspaceMcpConnections.state, "none"),
          ),
          eq(workspaceMcpConnections.pendingStartedByUserId, userId),
        ),
        workspaceId === null
          ? undefined
          : eq(workspaceMcpServers.workspaceId, workspaceId),
        notDeleted(workspaceMcpServers),
      ),
    )
    .orderBy(asc(workspaceMcpConnections.serverId))
    .for("update", { of: workspaceMcpConnections });
  let disconnected = 0;
  for (const row of held) {
    const [connection] = await tx
      .select()
      .from(workspaceMcpConnections)
      .where(connectionOf(row.serverId, SUBJECT));
    if (!connection) continue;
    if (
      connection.connectedByUserId === userId &&
      connection.state !== "none"
    ) {
      await deleteSecrets(
        tx,
        row.workspaceId,
        row.serverId,
        [...PERSON_PURPOSES, "mcp_bearer_token"],
        SUBJECT,
      );
      await tx
        .update(workspaceMcpConnections)
        .set({
          ...DISCONNECTED,
          generation: sql`${workspaceMcpConnections.generation} + 1`,
        })
        .where(connectionOf(row.serverId, SUBJECT));
      disconnected += 1;
    } else {
      // Only a sign-in they started: it can no longer finish anyway.
      await deleteSecretInTx(
        tx,
        slotOf(row.workspaceId, row.serverId, "mcp_pkce_verifier", SUBJECT),
      );
      await tx
        .update(workspaceMcpConnections)
        .set({
          pendingFlowId: null,
          pendingStateSha256: null,
          pendingStartedByUserId: null,
          pendingExpiresAt: null,
        })
        .where(connectionOf(row.serverId, SUBJECT));
    }
  }
  // Their own connections go with them, not only the ones they made.
  await dropWorkspaceMcpConnectionsOf(tx, workspaceId, {
    kind: "user",
    userId: userId as UserId,
  });
  return disconnected;
}

export function createPostgresWorkspaceMcpStore(
  db: Database,
  /** Null when the secret store is off: only reads work. */
  key: SecretKey | null,
): WorkspaceMcpStore {
  const sealed = (): SecretKey => {
    if (key === null) throw new Error("the secret store is off");
    return key;
  };

  return {
    list: (workspaceId) => readRecords(db, workspaceId, null, SUBJECT),
    get: (workspaceId, serverId) =>
      readRecord(db, workspaceId, serverId, SUBJECT),

    create(input) {
      const secretKey = sealed();
      const workspaceId = input.workspaceId.toLowerCase();
      const id = input.id.toLowerCase();
      const accepted = input.acceptedAuthKinds
        ? [...input.acceptedAuthKinds].sort()
        : null;
      return db.transaction(async (tx) => {
        if (!(await stillManager(tx, workspaceId, input.actorUserId))) {
          return { outcome: "actor_inactive" as const };
        }
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtextextended(${`workspace_mcp_servers:${workspaceId}`}, 0))`,
        );
        const [same] = await tx
          .select({ id: workspaceMcpServers.id })
          .from(workspaceMcpServers)
          .where(
            and(
              eq(workspaceMcpServers.workspaceId, workspaceId),
              eq(workspaceMcpServers.name, input.name),
              notDeleted(workspaceMcpServers),
            ),
          )
          .limit(1);
        if (same) return { outcome: "name_taken" as const };
        await tx.insert(workspaceMcpServers).values({
          id,
          workspaceId,
          name: input.name,
          url: input.url,
          authKind: input.authKind,
          acceptedAuthKinds: accepted,
          network: input.network,
          oauth: input.oauth,
          createdByUserId: input.actorUserId,
        });
        const bearer = input.authKind === "bearer" ? input.bearerToken : null;
        // A server that takes no credential is connected from the start, by
        // no one: nothing of a person goes with its calls.
        const connected = bearer !== null || input.authKind === "none";
        await tx.insert(workspaceMcpConnections).values({
          serverId: id,
          subject: SUBJECT,
          ...(connected
            ? {
                state: "active" as const,
                generation: 1,
                connectedByUserId: bearer === null ? null : input.actorUserId,
                connectedAt: DB_NOW,
              }
            : {}),
        });
        if (bearer !== null) {
          await writeSecretInTx(
            tx,
            secretKey,
            slotOf(workspaceId, id, "mcp_bearer_token", SUBJECT),
            bearer,
            input.actorUserId,
          );
        }
        await writeReceipt(
          tx,
          input.principal,
          workspaceId,
          "create_workspace_mcp_server",
          {
            server_id: id,
            name: input.name,
            url: input.url,
            auth_kind: input.authKind,
            ...(accepted === null ? {} : { accepted_auth_kinds: accepted }),
            network: input.network,
            // The actor is the person who acknowledged it.
            ...(input.network === "private"
              ? { acknowledged_private: true }
              : {}),
          },
        );
        const record = await readRecord(tx, workspaceId, id, SUBJECT);
        if (record === null) throw new Error("the new server is not readable");
        return { outcome: "created" as const, record };
      });
    },

    delete(input) {
      const secretKey = sealed();
      const workspaceId = input.workspaceId.toLowerCase();
      return db.transaction(async (tx) => {
        if (!(await stillManager(tx, workspaceId, input.actorUserId))) {
          return { outcome: "actor_inactive" as const };
        }
        const server = await heldServer(tx, workspaceId, input.serverId);
        if (server === null) return { outcome: "not_found" as const };
        await heldConnection(tx, server.id);
        const revocation = await revocationOf(
          tx,
          secretKey,
          workspaceId,
          server.id,
          server.oauth,
        );
        // Every subject's connection goes with the server, secrets too.
        const subjects = await tx
          .delete(workspaceMcpConnections)
          .where(eq(workspaceMcpConnections.serverId, server.id))
          .returning({ subject: workspaceMcpConnections.subject });
        for (const { subject } of subjects) {
          await deleteSecrets(
            tx,
            workspaceId,
            server.id,
            ALL_PURPOSES,
            subject,
          );
        }
        // What the row's foreign keys used to cascade to; the row itself
        // stays without its OAuth settings.
        await tx
          .delete(agentWorkspaceMcpServers)
          .where(eq(agentWorkspaceMcpServers.serverId, server.id));
        await tx
          .delete(agentWorkspaceMcpServersOff)
          .where(eq(agentWorkspaceMcpServersOff.serverId, server.id));
        await tx
          .delete(agentWorkspaceMcpServerTools)
          .where(eq(agentWorkspaceMcpServerTools.serverId, server.id));
        await tx
          .update(workspaceMcpServers)
          .set({ oauth: null, ...deletedBy(input.actorUserId) })
          .where(eq(workspaceMcpServers.id, server.id));
        await writeReceipt(
          tx,
          input.principal,
          workspaceId,
          "delete_workspace_mcp_server",
          {
            server_id: server.id,
            name: server.name,
          },
        );
        return { outcome: "deleted" as const, revocation };
      });
    },

    setBearerToken(input) {
      const secretKey = sealed();
      const workspaceId = input.workspaceId.toLowerCase();
      return db.transaction(async (tx) => {
        if (!(await stillManager(tx, workspaceId, input.actorUserId))) {
          return { outcome: "actor_inactive" as const };
        }
        const server = await heldServer(tx, workspaceId, input.serverId);
        if (server === null) return { outcome: "not_found" as const };
        if (server.authKind === "none") {
          return { outcome: "no_credential" as const };
        }
        if (!acceptedOf(server).includes("bearer")) {
          return { outcome: "not_bearer" as const };
        }
        await heldConnection(tx, server.id);
        // The workspace signed in with OAuth until now: that sign-in goes,
        // and the server's kind follows its connection.
        let revocation: WorkspaceMcpRevocation | null = null;
        if (server.authKind !== "bearer") {
          revocation = await revocationOf(
            tx,
            secretKey,
            workspaceId,
            server.id,
            server.oauth,
          );
          await deleteSecrets(
            tx,
            workspaceId,
            server.id,
            PERSON_PURPOSES,
            SUBJECT,
          );
          await tx
            .update(workspaceMcpServers)
            .set({ authKind: "bearer" })
            .where(eq(workspaceMcpServers.id, server.id));
        }
        await writeSecretInTx(
          tx,
          secretKey,
          slotOf(workspaceId, server.id, "mcp_bearer_token", SUBJECT),
          input.token,
          input.actorUserId,
        );
        await tx
          .update(workspaceMcpConnections)
          .set({
            ...DISCONNECTED,
            state: "active",
            connectedByUserId: input.actorUserId,
            connectedAt: DB_NOW,
            generation: sql`${workspaceMcpConnections.generation} + 1`,
          })
          .where(connectionOf(server.id, SUBJECT));
        await writeReceipt(
          tx,
          input.principal,
          workspaceId,
          "set_workspace_mcp_credential",
          {
            server_id: server.id,
            credential: "bearer_token",
          },
        );
        const record = await readRecord(tx, workspaceId, server.id, SUBJECT);
        if (record === null) throw new Error("the server is not readable");
        return { outcome: "saved" as const, record, revocation };
      });
    },

    setOAuthClient(input) {
      const secretKey = sealed();
      const workspaceId = input.workspaceId.toLowerCase();
      return db.transaction(async (tx) => {
        if (!(await stillManager(tx, workspaceId, input.actorUserId))) {
          return { outcome: "actor_inactive" as const };
        }
        const server = await heldServer(tx, workspaceId, input.serverId);
        if (server === null) return { outcome: "not_found" as const };
        if (server.oauth === null) return { outcome: "not_oauth" as const };
        await heldConnection(tx, server.id);
        await tx
          .update(workspaceMcpServers)
          .set({ oauth: { ...server.oauth, client: input.client } })
          .where(eq(workspaceMcpServers.id, server.id));
        const secretSlot = slotOf(
          workspaceId,
          server.id,
          "mcp_client_secret",
          SUBJECT,
        );
        if (input.clientSecret === null) {
          await deleteSecretInTx(tx, secretSlot);
        } else {
          await writeSecretInTx(
            tx,
            secretKey,
            secretSlot,
            input.clientSecret,
            input.actorUserId,
          );
        }
        await deleteSecrets(
          tx,
          workspaceId,
          server.id,
          PERSON_PURPOSES,
          SUBJECT,
        );
        // A workspace that signs in with a token keeps its connection: only
        // a sign-in under way goes with the old client, its verifier above.
        if (server.authKind === "oauth") {
          await tx
            .update(workspaceMcpConnections)
            .set({
              ...DISCONNECTED,
              generation: sql`${workspaceMcpConnections.generation} + 1`,
            })
            .where(connectionOf(server.id, SUBJECT));
        }
        await writeReceipt(
          tx,
          input.principal,
          workspaceId,
          "set_workspace_mcp_credential",
          {
            server_id: server.id,
            credential: "oauth_client",
            client_id: input.client.clientId,
            has_client_secret: input.clientSecret !== null,
          },
        );
        const record = await readRecord(tx, workspaceId, server.id, SUBJECT);
        if (record === null) throw new Error("the server is not readable");
        return { outcome: "saved" as const, record };
      });
    },

    beginFlow(input) {
      const secretKey = sealed();
      const workspaceId = input.workspaceId.toLowerCase();
      return db.transaction(async (tx) => {
        if (!(await stillManager(tx, workspaceId, input.actorUserId))) {
          return { outcome: "actor_inactive" as const };
        }
        const server = await heldServer(tx, workspaceId, input.serverId);
        if (server === null || server.oauth === null) {
          return { outcome: "not_found" as const };
        }
        if (!acceptedOf(server).includes("oauth")) {
          return { outcome: "not_oauth" as const };
        }
        await heldConnection(tx, server.id);
        // The authorization URL names the client the service saw; a late
        // registration must not replace one that landed since, whose tokens
        // may already be in use.
        if (
          (server.oauth.client?.clientId ?? null) !== input.expectedClientId
        ) {
          return { outcome: "client_changed" as const };
        }
        const { registered } = input;
        if (registered !== null) {
          await tx
            .update(workspaceMcpServers)
            .set({ oauth: { ...server.oauth, client: registered.client } })
            .where(eq(workspaceMcpServers.id, server.id));
          const secretSlot = slotOf(
            workspaceId,
            server.id,
            "mcp_client_secret",
            SUBJECT,
          );
          if (registered.clientSecret === null) {
            await deleteSecretInTx(tx, secretSlot);
          } else {
            await writeSecretInTx(
              tx,
              secretKey,
              secretSlot,
              registered.clientSecret,
              null,
            );
          }
        }
        await writeSecretInTx(
          tx,
          secretKey,
          slotOf(workspaceId, server.id, "mcp_pkce_verifier", SUBJECT),
          input.verifier,
          input.actorUserId,
        );
        await tx
          .update(workspaceMcpConnections)
          .set({
            pendingFlowId: input.flowId,
            pendingStateSha256: input.stateSha256,
            pendingStartedByUserId: input.actorUserId,
            pendingExpiresAt: input.expiresAt,
          })
          .where(connectionOf(server.id, SUBJECT));
        return { outcome: "started" as const };
      });
    },

    readFlow(workspaceId, serverId) {
      const secretKey = sealed();
      const ws = workspaceId.toLowerCase();
      return db.transaction(async (tx) => {
        const [row] = await tx
          .select({
            server: workspaceMcpServers,
            connection: workspaceMcpConnections,
          })
          .from(workspaceMcpServers)
          .innerJoin(
            workspaceMcpConnections,
            and(
              eq(workspaceMcpConnections.serverId, workspaceMcpServers.id),
              eq(workspaceMcpConnections.subject, SUBJECT),
            ),
          )
          .where(
            and(
              eq(workspaceMcpServers.workspaceId, ws),
              eq(workspaceMcpServers.id, serverId.toLowerCase()),
              notDeleted(workspaceMcpServers),
            ),
          );
        const { server, connection } = row ?? {};
        if (
          !server ||
          !connection ||
          server.oauth === null ||
          connection.pendingFlowId === null ||
          connection.pendingStateSha256 === null ||
          connection.pendingStartedByUserId === null ||
          connection.pendingExpiresAt === null
        ) {
          return null;
        }
        const verifier = await readSecretInTx(
          tx,
          secretKey,
          slotOf(ws, server.id, "mcp_pkce_verifier", SUBJECT),
        );
        if (verifier === null) return null;
        return {
          flowId: connection.pendingFlowId,
          stateSha256: Buffer.from(connection.pendingStateSha256),
          startedByUserId: connection.pendingStartedByUserId,
          expiresAt: connection.pendingExpiresAt,
          verifier,
          oauth: server.oauth,
          clientSecret: await readSecretInTx(
            tx,
            secretKey,
            slotOf(ws, server.id, "mcp_client_secret", SUBJECT),
          ),
        };
      });
    },

    completeFlow(input) {
      const secretKey = sealed();
      const workspaceId = input.workspaceId.toLowerCase();
      return db.transaction(async (tx) => {
        // The person before the server and connection, the order every
        // writer here and the offboarding in members.ts take.
        if (!(await stillManager(tx, workspaceId, input.actorUserId))) {
          return { outcome: "actor_inactive" as const };
        }
        const server = await heldServer(tx, workspaceId, input.serverId);
        if (server === null) return { outcome: "flow_gone" as const };
        const connection = await heldConnection(tx, server.id);
        // The clock once the locks are held, so waiting for them counts.
        const at = Math.max(input.now.getTime(), Date.now());
        if (
          // The server stopped taking OAuth while the sign-in was under way.
          !acceptedOf(server).includes("oauth") ||
          connection.pendingFlowId !== input.flowId ||
          connection.pendingExpiresAt === null ||
          connection.pendingExpiresAt.getTime() <= at
        ) {
          return { outcome: "flow_gone" as const };
        }
        if (connection.pendingStartedByUserId !== input.actorUserId) {
          return { outcome: "actor_inactive" as const };
        }
        // The workspace signed in with a token until now: it goes, and the
        // server's kind follows its connection.
        if (server.authKind !== "oauth") {
          await deleteSecretInTx(
            tx,
            slotOf(workspaceId, server.id, "mcp_bearer_token", SUBJECT),
          );
          await tx
            .update(workspaceMcpServers)
            .set({ authKind: "oauth" })
            .where(eq(workspaceMcpServers.id, server.id));
        }
        const { tokens } = input;
        await writeSecretInTx(
          tx,
          secretKey,
          slotOf(workspaceId, server.id, "mcp_access_token", SUBJECT),
          tokens.accessToken,
          input.actorUserId,
        );
        const refreshSlot = slotOf(
          workspaceId,
          server.id,
          "mcp_refresh_token",
          SUBJECT,
        );
        if (tokens.refreshToken === null) {
          await deleteSecretInTx(tx, refreshSlot);
        } else {
          await writeSecretInTx(
            tx,
            secretKey,
            refreshSlot,
            tokens.refreshToken,
            input.actorUserId,
          );
        }
        await deleteSecretInTx(
          tx,
          slotOf(workspaceId, server.id, "mcp_pkce_verifier", SUBJECT),
        );
        const generation = connection.generation + 1;
        await tx
          .update(workspaceMcpConnections)
          .set({
            ...DISCONNECTED,
            state: "active",
            generation,
            connectedByUserId: input.actorUserId,
            connectedAt: DB_NOW,
            accessExpiresAt: tokens.expiresAt,
            grantedScope: tokens.scope,
          })
          .where(connectionOf(server.id, SUBJECT));
        await writeReceipt(
          tx,
          input.principal,
          workspaceId,
          "connect_workspace_mcp_server",
          {
            server_id: server.id,
            name: server.name,
            generation,
            granted_scope: tokens.scope,
          },
        );
        const record = await readRecord(tx, workspaceId, server.id, SUBJECT);
        if (record === null) throw new Error("the server is not readable");
        return { outcome: "connected" as const, record };
      });
    },

    disconnect(input) {
      const secretKey = sealed();
      const workspaceId = input.workspaceId.toLowerCase();
      return db.transaction(async (tx) => {
        if (!(await stillManager(tx, workspaceId, input.actorUserId))) {
          return { outcome: "actor_inactive" as const };
        }
        const server = await heldServer(tx, workspaceId, input.serverId);
        if (server === null) return { outcome: "not_found" as const };
        // Nothing to take out, and nothing would connect it again.
        if (server.authKind === "none") {
          return { outcome: "no_credential" as const };
        }
        // A kind this release does not know is a later release's to change:
        // disconnected here, it could be left in a state that release cannot
        // connect again.
        if (server.authKind !== "bearer" && server.authKind !== "oauth") {
          return { outcome: "unsupported_kind" as const };
        }
        const connection = await heldConnection(tx, server.id);
        const revocation = await revocationOf(
          tx,
          secretKey,
          workspaceId,
          server.id,
          server.oauth,
        );
        // A static token is the person's who put it in, as an OAuth
        // sign-in is: it goes with them.
        await deleteSecrets(
          tx,
          workspaceId,
          server.id,
          [...PERSON_PURPOSES, "mcp_bearer_token"],
          SUBJECT,
        );
        const generation = connection.generation + 1;
        await tx
          .update(workspaceMcpConnections)
          .set({ ...DISCONNECTED, generation })
          .where(connectionOf(server.id, SUBJECT));
        await writeReceipt(
          tx,
          input.principal,
          workspaceId,
          "disconnect_workspace_mcp_server",
          {
            server_id: server.id,
            name: server.name,
            generation,
          },
        );
        const record = await readRecord(tx, workspaceId, server.id, SUBJECT);
        if (record === null) throw new Error("the server is not readable");
        return { outcome: "disconnected" as const, record, revocation };
      });
    },

    async credentialOf(
      workspaceId,
      serverId,
      subject,
    ): Promise<WorkspaceMcpCredential | null> {
      const secretKey = sealed();
      const ref = workspaceMcpSubjectRef(subject);
      const record = await readRecord(db, workspaceId, serverId, ref);
      if (record === null || record.connection.state !== "active") return null;
      // The connection's own kind. The workspace's row names none, nor does a
      // row from before the column: those sign in with the server's.
      const kind = record.connection.authKind ?? record.authKind;
      if (kind === "none") return { kind: "none" };
      // A kind this release does not know, or one the server no longer
      // takes, sends nothing.
      if (
        (kind !== "bearer" && kind !== "oauth") ||
        !record.acceptedAuthKinds.some((accepted) => accepted === kind)
      ) {
        return null;
      }
      const ws = record.workspaceId;
      return db.transaction(async (tx) => {
        if (kind === "bearer") {
          const token = await readSecretInTx(
            tx,
            secretKey,
            slotOf(ws, record.id, "mcp_bearer_token", ref),
          );
          return token === null ? null : { kind: "bearer" as const, token };
        }
        const accessToken = await readSecretInTx(
          tx,
          secretKey,
          slotOf(ws, record.id, "mcp_access_token", ref),
        );
        if (accessToken === null) return null;
        const [refresh] = await tx
          .select({ id: secretValues.id })
          .from(secretValues)
          .where(
            and(
              eq(secretValues.workspaceId, ws),
              eq(
                secretValues.ownerRef,
                secretOwnerRef(ownerOf(record.id, ref)),
              ),
              eq(secretValues.purpose, "mcp_refresh_token"),
            ),
          );
        return {
          kind: "oauth" as const,
          accessToken,
          expiresAt: record.connection.accessExpiresAt,
          hasRefreshToken: refresh !== undefined,
        };
      });
    },

    refresh(workspaceId, serverId, subject, decide) {
      const secretKey = sealed();
      const ws = workspaceId.toLowerCase();
      const ref = workspaceMcpSubjectRef(subject);
      return db.transaction(async (tx) => {
        const server = await heldServer(tx, ws, serverId);
        if (server === null || server.oauth === null) return null;
        const connection = await lockedConnection(tx, server.id, ref);
        if (
          connection?.state !== "active" ||
          (connection.authKind ?? server.authKind) !== "oauth"
        ) {
          return null;
        }
        const record = await readRecord(tx, ws, server.id, ref);
        if (record === null) return null;
        // The client is the server's: its secret is under the workspace.
        const read = (purpose: SecretPurpose, owner = ref) =>
          readSecretInTx(tx, secretKey, slotOf(ws, server.id, purpose, owner));
        const decision = await decide({
          server: record,
          oauth: server.oauth,
          refreshToken: await read("mcp_refresh_token"),
          accessToken: await read("mcp_access_token"),
          clientSecret: await read("mcp_client_secret", SUBJECT),
        });
        const where = connectionOf(server.id, ref);
        switch (decision.kind) {
          case "keep":
            return record;
          case "backoff":
            await tx
              .update(workspaceMcpConnections)
              .set({ refreshFailedAt: DB_NOW })
              .where(where);
            break;
          case "store": {
            const { tokens } = decision;
            await writeSecretInTx(
              tx,
              secretKey,
              slotOf(ws, server.id, "mcp_access_token", ref),
              tokens.accessToken,
            );
            if (tokens.refreshToken !== null) {
              await writeSecretInTx(
                tx,
                secretKey,
                slotOf(ws, server.id, "mcp_refresh_token", ref),
                tokens.refreshToken,
              );
            }
            await tx
              .update(workspaceMcpConnections)
              .set({
                accessExpiresAt: tokens.expiresAt,
                grantedScope: decision.grantedScope,
                refreshFailedAt: null,
              })
              .where(where);
            break;
          }
          case "reauth": {
            await deleteSecrets(
              tx,
              ws,
              server.id,
              ["mcp_access_token", "mcp_refresh_token"],
              ref,
            );
            if (decision.dropClient) {
              await deleteSecretInTx(
                tx,
                slotOf(ws, server.id, "mcp_client_secret", SUBJECT),
              );
              await tx
                .update(workspaceMcpServers)
                .set({ oauth: { ...server.oauth, client: null } })
                .where(eq(workspaceMcpServers.id, server.id));
            }
            await tx
              .update(workspaceMcpConnections)
              .set({
                state: "needs_reauth",
                reauthReason: decision.reason,
                accessExpiresAt: null,
                refreshFailedAt: null,
              })
              .where(where);
            break;
          }
        }
        return readRecord(tx, ws, server.id, ref);
      });
    },

    async unjudged() {
      return (
        await db
          .select({
            workspaceId: workspaceMcpServers.workspaceId,
            serverId: workspaceMcpServers.id,
            url: workspaceMcpServers.url,
          })
          .from(workspaceMcpServers)
          .where(
            and(
              isNull(workspaceMcpServers.network),
              notDeleted(workspaceMcpServers),
            ),
          )
          .orderBy(asc(workspaceMcpServers.id))
      ).map((row) => ({ ...row }));
    },

    carryOperatorPrivate(workspaceId, serverId) {
      const ws = workspaceId.toLowerCase();
      return db.transaction(async (tx) => {
        // Only a row with no network yet: one a person registered, or one
        // another replica carried a moment ago, stays as it is and gets no
        // second receipt.
        const [row] = await tx
          .update(workspaceMcpServers)
          .set({ network: "private" })
          .where(
            and(
              eq(workspaceMcpServers.workspaceId, ws),
              eq(workspaceMcpServers.id, serverId.toLowerCase()),
              isNull(workspaceMcpServers.network),
              notDeleted(workspaceMcpServers),
            ),
          )
          .returning({
            id: workspaceMcpServers.id,
            name: workspaceMcpServers.name,
            url: workspaceMcpServers.url,
            authKind: workspaceMcpServers.authKind,
          });
        if (row === undefined) return { outcome: "unchanged" as const };
        await writeSystemReceipt(tx, {
          ownerId: ws,
          operation: "create_workspace_mcp_server",
          targetRef: {
            resource: { kind: "workspace", id: ws },
            workspace_id: ws,
          },
          result: {
            server_id: row.id,
            name: row.name,
            url: row.url,
            auth_kind: row.authKind,
            network: "private",
            by: "env_import",
          },
        });
        return { outcome: "carried" as const };
      });
    },

    saveTools(input) {
      const ws = input.workspaceId.toLowerCase();
      return db.transaction(async (tx) => {
        if (!(await stillManager(tx, ws, input.actorUserId))) {
          return { outcome: "actor_inactive" as const };
        }
        const server = await heldServer(tx, ws, input.serverId);
        if (server === null) return { outcome: "not_found" as const };
        const connection = await heldConnection(tx, server.id);
        // Read with a credential since disconnected or replaced: the list
        // is not that connection's to set.
        if (
          connection.generation !== input.generation ||
          connection.state !== "active"
        ) {
          return { outcome: "stale" as const };
        }
        await tx
          .update(workspaceMcpServers)
          .set({
            tools: input.tools.map(({ name, description }) => ({
              name,
              description,
            })),
            toolsUnlistable: input.unlistable,
            toolsSkipped: input.skipped,
            toolsIncomplete: input.incomplete,
            toolsReadAt: input.readAt,
            toolsReadOnly: input.tools
              .filter((tool) => tool.readOnly)
              .map((tool) => tool.name),
            toolsHintsReadAt: input.readAt,
          })
          .where(eq(workspaceMcpServers.id, server.id));
        const record = await readRecord(tx, ws, server.id, SUBJECT);
        if (record === null) throw new Error("the server is not readable");
        return { outcome: "saved" as const, record };
      });
    },

    setToolRules(input) {
      const ws = input.workspaceId.toLowerCase();
      return db.transaction(async (tx) => {
        if (!(await stillManager(tx, ws, input.actorUserId))) {
          return { outcome: "actor_inactive" as const };
        }
        const server = await heldServer(tx, ws, input.serverId);
        if (server === null) return { outcome: "not_found" as const };
        const listed = new Set(server.tools.map((tool) => tool.name));
        const names = Object.keys(input.choices).sort();
        const unknown = names.find((name) => !listed.has(name));
        if (unknown !== undefined) {
          return { outcome: "tool_unknown" as const, tool: unknown };
        }
        const after = {
          tool_default: input.toolDefault,
          tool_choices: Object.fromEntries(
            names.map((name) => [name, input.choices[name] ?? "block"]),
          ),
        };
        const before = {
          tool_default: server.toolDefault,
          tool_choices: Object.fromEntries(
            Object.keys(server.toolChoices)
              .sort()
              .map((name) => [name, server.toolChoices[name]]),
          ),
        };
        let receiptId: string | null = null;
        if (JSON.stringify(before) !== JSON.stringify(after)) {
          await tx
            .update(workspaceMcpServers)
            .set({
              toolDefault: after.tool_default,
              toolChoices: after.tool_choices,
            })
            .where(eq(workspaceMcpServers.id, server.id));
          receiptId = await writeSucceededReceipt(tx, input.principal, {
            operation: "set_workspace_mcp_tools",
            resource: { kind: "workspace", id: ws },
            workspaceId: ws,
            result: { server_id: server.id, name: server.name, before, after },
          });
        }
        const record = await readRecord(tx, ws, server.id, SUBJECT);
        if (record === null) throw new Error("the server is not readable");
        return { outcome: "saved" as const, record, receiptId };
      });
    },

    setDefaultInstall(input) {
      const ws = input.workspaceId.toLowerCase();
      return db.transaction(async (tx) => {
        if (!(await stillManager(tx, ws, input.actorUserId))) {
          return { outcome: "actor_inactive" as const };
        }
        const server = await heldServer(tx, ws, input.serverId);
        if (server === null) return { outcome: "not_found" as const };
        let receiptId: string | null = null;
        if (server.defaultInstall !== input.defaultInstall) {
          await tx
            .update(workspaceMcpServers)
            .set({ defaultInstall: input.defaultInstall })
            .where(eq(workspaceMcpServers.id, server.id));
          receiptId = await writeSucceededReceipt(tx, input.principal, {
            operation: "set_workspace_mcp_default_install",
            resource: { kind: "workspace", id: ws },
            workspaceId: ws,
            result: {
              server_id: server.id,
              name: server.name,
              before: server.defaultInstall,
              after: input.defaultInstall,
            },
          });
        }
        const record = await readRecord(tx, ws, server.id, SUBJECT);
        if (record === null) throw new Error("the server is not readable");
        return { outcome: "saved" as const, record, receiptId };
      });
    },

    setAcceptedAuthKinds(input) {
      const secretKey = sealed();
      const ws = input.workspaceId.toLowerCase();
      return db.transaction(async (tx) => {
        if (!(await stillManager(tx, ws, input.actorUserId))) {
          return { outcome: "actor_inactive" as const };
        }
        const server = await heldServer(tx, ws, input.serverId);
        if (server === null) return { outcome: "not_found" as const };
        const before = acceptedOf(server).sort();
        const after = [...new Set(input.accepted)].sort();
        const [stays] = after;
        if (before.length === 0 || stays === undefined) {
          return { outcome: "unsupported_kind" as const };
        }
        if (after.includes("oauth") && (server.oauth ?? input.oauth) === null) {
          return { outcome: "oauth_unknown" as const };
        }
        // The workspace's row first, as every writer and the offboarding
        // take them; then every other subject's.
        await heldConnection(tx, server.id);
        const rows = await tx
          .select()
          .from(workspaceMcpConnections)
          .where(eq(workspaceMcpConnections.serverId, server.id))
          .orderBy(asc(workspaceMcpConnections.subject))
          .for("update");
        // A connection made with a kind taken out goes, whoever's it is.
        const cut = rows.filter(
          (row) =>
            !after.some((kind) => kind === (row.authKind ?? server.authKind)),
        );
        const disconnected = cut.filter((row) => row.state !== "none").length;
        if (disconnected > 0 && !input.acknowledgeDisconnects) {
          return {
            outcome: "would_disconnect" as const,
            connections: disconnected,
          };
        }
        const secret = (purpose: SecretPurpose, subject: string) =>
          readSecretInTx(
            tx,
            secretKey,
            slotOf(ws, server.id, purpose, subject),
          );
        const revocations: WorkspaceMcpRevocation[] = [];
        for (const row of cut) {
          const refresh = await secret("mcp_refresh_token", row.subject);
          const token =
            refresh ?? (await secret("mcp_access_token", row.subject));
          if (token !== null && server.oauth?.revocationEndpoint) {
            revocations.push({
              oauth: server.oauth,
              token,
              hint: refresh === null ? "access_token" : "refresh_token",
              clientSecret: await secret("mcp_client_secret", SUBJECT),
            });
          }
          await deleteSecrets(
            tx,
            ws,
            server.id,
            [...PERSON_PURPOSES, "mcp_bearer_token"],
            row.subject,
          );
          // The workspace's row stays, disconnected; another subject's goes.
          const where = connectionOf(server.id, row.subject);
          if (row.subject === SUBJECT) {
            await tx
              .update(workspaceMcpConnections)
              .set({ ...DISCONNECTED, generation: row.generation + 1 })
              .where(where);
          } else {
            await tx.delete(workspaceMcpConnections).where(where);
          }
        }
        let receiptId: string | null = null;
        if (before.join() !== after.join()) {
          // The server's own kind is the workspace's: where that was taken
          // out it moves to the kind that stays, with no connection.
          const authKind = after.some((kind) => kind === server.authKind)
            ? server.authKind
            : stays;
          await tx
            .update(workspaceMcpServers)
            .set({
              acceptedAuthKinds: after,
              authKind,
              oauth: server.oauth ?? input.oauth,
            })
            .where(eq(workspaceMcpServers.id, server.id));
          receiptId = await writeSucceededReceipt(tx, input.principal, {
            operation: "set_workspace_mcp_accepted_auth_kinds",
            resource: { kind: "workspace", id: ws },
            workspaceId: ws,
            result: {
              server_id: server.id,
              name: server.name,
              before,
              after,
              auth_kind: authKind,
              disconnected,
            },
          });
        }
        const record = await readRecord(tx, ws, server.id, SUBJECT);
        if (record === null) throw new Error("the server is not readable");
        return {
          outcome: "saved" as const,
          record,
          receiptId,
          disconnected,
          revocations,
        };
      });
    },
  };
}
