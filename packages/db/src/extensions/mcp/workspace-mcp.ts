import type { AgentId, SecretPurpose, UserId } from "@werft-ai/contracts";
import {
  type Principal,
  type SecretKey,
  WORKSPACE_MCP_WORKSPACE_REF as SUBJECT,
  secretOwnerRef,
  WORKSPACE_MCP_WORKSPACE,
  type WorkspaceMcpCredential,
  type WorkspaceMcpOAuthPin,
  type WorkspaceMcpRevocation,
  type WorkspaceMcpStore,
  type WorkspaceMcpSubject,
  workspaceMcpSubjectRef,
} from "@werft-ai/platform";
import { and, asc, eq, isNull, like, ne, or, sql } from "drizzle-orm";
import { lockManager } from "../../access-control/index.ts";
import { DB_NOW } from "../../db-clock.ts";
import type { Database } from "../../queries.ts";
import {
  agentWorkspaceMcpServers,
  agentWorkspaceMcpServersOff,
  agentWorkspaceMcpServerTools,
  secretValues,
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
import { agentOnlyToolsOf } from "./tool-rules.ts";
import {
  acceptedOf,
  connectionOf,
  inLayerOrder,
  layersOf,
  ownerOf,
  readRecord,
  readRecords,
  slotOf,
} from "./workspace-mcp-records.ts";
import { stillWriter } from "./workspace-mcp-writer.ts";

// Workspace MCP servers and their connections: the workspace's, an agent's
// or a person's. Every write by a person re-reads their right to it under
// lock and writes a receipt in the same transaction; no receipt or error
// carries a credential.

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

/** A receipt's word on whose connection it was, when not the workspace's. */
const subjectOfReceipt = (ref: string) =>
  ref === SUBJECT ? {} : { subject: ref };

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
  on: WorkspaceMcpSubject = WORKSPACE_MCP_WORKSPACE,
): Promise<void> {
  await writeSucceededReceipt(tx, principal, {
    operation,
    // An agent's connection is a change to that agent.
    resource:
      on.kind === "agent"
        ? { kind: "agent", id: on.agentId.toLowerCase() }
        : { kind: "workspace", id: workspaceId },
    workspaceId,
    result,
  });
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

/** The workspace's connection row, locked: made with the server. */
async function heldConnection(tx: Database, serverId: string) {
  const row = await lockedConnection(tx, serverId, SUBJECT);
  if (!row) throw new Error("a workspace MCP server has no connection row");
  return row;
}

/**
 * `subject`'s connection row, locked, for a write that connects with `kind`.
 * Another subject's row than the workspace's is made on its first write, and
 * names its kind; one that is there keeps the kind it has.
 */
async function connectionFor(
  tx: Database,
  serverId: string,
  subject: string,
  kind: "bearer" | "oauth",
) {
  if (subject === SUBJECT) return heldConnection(tx, serverId);
  await tx
    .insert(workspaceMcpConnections)
    .values({ serverId, subject, authKind: kind })
    .onConflictDoNothing();
  const row = await lockedConnection(tx, serverId, subject);
  if (!row) throw new Error("the connection row just made is gone");
  return row;
}

/**
 * Notes that `subject` now signs in with `kind`: on the server for the
 * workspace, whose row names none, and on the subject's own row otherwise.
 * No one else's sign-in moves the server's kind.
 */
async function signsInWith(
  tx: Database,
  serverId: string,
  subject: string,
  kind: "bearer" | "oauth",
): Promise<void> {
  if (subject === SUBJECT) {
    await tx
      .update(workspaceMcpServers)
      .set({ authKind: kind })
      .where(eq(workspaceMcpServers.id, serverId));
  } else {
    await tx
      .update(workspaceMcpConnections)
      .set({ authKind: kind })
      .where(connectionOf(serverId, subject));
  }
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
  // What the server listed to the credential that goes.
  toolList: null,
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
  subject: string = SUBJECT,
): Promise<WorkspaceMcpRevocation | null> {
  if (oauth === null || oauth.revocationEndpoint === null) return null;
  const own = (ws: string, id: string, purpose: SecretPurpose) =>
    slotOf(ws, id, purpose, subject);
  const refresh = await readSecretInTx(
    tx,
    key,
    own(workspaceId, serverId, "mcp_refresh_token"),
  );
  const token =
    refresh ??
    (await readSecretInTx(
      tx,
      key,
      own(workspaceId, serverId, "mcp_access_token"),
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
 * Disconnects every connection `userId` made, the workspace's and agents',
 * in one workspace or (null) all of them, when their membership or account
 * is disabled. The tokens are dropped without revocation: there is no
 * outbound call inside the offboarding transaction.
 */
export async function disconnectWorkspaceMcpOf(
  tx: Database,
  userId: string,
  workspaceId: string | null,
): Promise<number> {
  const held = await tx
    .select({
      serverId: workspaceMcpConnections.serverId,
      subject: workspaceMcpConnections.subject,
      workspaceId: workspaceMcpServers.workspaceId,
    })
    .from(workspaceMcpConnections)
    .innerJoin(
      workspaceMcpServers,
      eq(workspaceMcpServers.id, workspaceMcpConnections.serverId),
    )
    .where(
      and(
        or(
          eq(workspaceMcpConnections.subject, SUBJECT),
          like(workspaceMcpConnections.subject, "agent:%"),
        ),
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
    .orderBy(
      asc(workspaceMcpConnections.serverId),
      asc(workspaceMcpConnections.subject),
    )
    .for("update", { of: workspaceMcpConnections });
  let disconnected = 0;
  for (const row of held) {
    const [connection] = await tx
      .select()
      .from(workspaceMcpConnections)
      .where(connectionOf(row.serverId, row.subject));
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
        row.subject,
      );
      await tx
        .update(workspaceMcpConnections)
        .set({
          ...DISCONNECTED,
          generation: sql`${workspaceMcpConnections.generation} + 1`,
        })
        .where(connectionOf(row.serverId, row.subject));
      disconnected += 1;
    } else {
      // Only a sign-in they started: it can no longer finish anyway.
      await deleteSecretInTx(
        tx,
        slotOf(row.workspaceId, row.serverId, "mcp_pkce_verifier", row.subject),
      );
      await tx
        .update(workspaceMcpConnections)
        .set({
          pendingFlowId: null,
          pendingStateSha256: null,
          pendingStartedByUserId: null,
          pendingExpiresAt: null,
        })
        .where(connectionOf(row.serverId, row.subject));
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
    list: (workspaceId, subject = WORKSPACE_MCP_WORKSPACE) =>
      readRecords(db, workspaceId, null, workspaceMcpSubjectRef(subject)),
    get: (workspaceId, serverId, subject = WORKSPACE_MCP_WORKSPACE) =>
      readRecord(db, workspaceId, serverId, workspaceMcpSubjectRef(subject)),

    create(input) {
      const secretKey = sealed();
      const workspaceId = input.workspaceId.toLowerCase();
      const id = input.id.toLowerCase();
      const accepted = input.acceptedAuthKinds
        ? [...input.acceptedAuthKinds].sort()
        : null;
      const layers = input.connectionLayers
        ? inLayerOrder(input.connectionLayers)
        : null;
      return db.transaction(async (tx) => {
        if (!(await lockManager(tx, workspaceId, input.actorUserId))) {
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
          connectionLayers: layers,
          network: input.network,
          oauth: input.oauth,
          createdByUserId: input.actorUserId,
        });
        // A token is the workspace's own: not kept while its layer is off.
        const bearer =
          input.authKind === "bearer" &&
          (layers === null || layers.includes("workspace"))
            ? input.bearerToken
            : null;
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
            ...(layers === null ? {} : { connection_layers: layers }),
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
        if (!(await lockManager(tx, workspaceId, input.actorUserId))) {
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
      const subject = input.subject ?? WORKSPACE_MCP_WORKSPACE;
      const ref = workspaceMcpSubjectRef(subject);
      const own = (ws: string, id: string, purpose: SecretPurpose) =>
        slotOf(ws, id, purpose, ref);
      return db.transaction(async (tx) => {
        if (!(await stillWriter(tx, workspaceId, input, subject))) {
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
        if (!layersOf(server).includes(subject.kind)) {
          return { outcome: "layer_off" as const };
        }
        const connection = await connectionFor(tx, server.id, ref, "bearer");
        // The subject signed in with OAuth until now: that sign-in goes.
        let revocation: WorkspaceMcpRevocation | null = null;
        if ((connection.authKind ?? server.authKind) !== "bearer") {
          revocation = await revocationOf(
            tx,
            secretKey,
            workspaceId,
            server.id,
            server.oauth,
            ref,
          );
          await deleteSecrets(tx, workspaceId, server.id, PERSON_PURPOSES, ref);
          await signsInWith(tx, server.id, ref, "bearer");
        }
        await writeSecretInTx(
          tx,
          secretKey,
          own(workspaceId, server.id, "mcp_bearer_token"),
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
          .where(connectionOf(server.id, ref));
        await writeReceipt(
          tx,
          input.principal,
          workspaceId,
          "set_workspace_mcp_credential",
          {
            server_id: server.id,
            ...subjectOfReceipt(ref),
            credential: "bearer_token",
          },
          subject,
        );
        const record = await readRecord(tx, workspaceId, server.id, ref);
        if (record === null) throw new Error("the server is not readable");
        return { outcome: "saved" as const, record, revocation };
      });
    },

    setOAuthClient(input) {
      const secretKey = sealed();
      const workspaceId = input.workspaceId.toLowerCase();
      return db.transaction(async (tx) => {
        if (!(await lockManager(tx, workspaceId, input.actorUserId))) {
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
        // Every subject's OAuth tokens were issued to the old client. One that
        // signs in with a token keeps its connection: only a sign-in under
        // way goes with the old client, its verifier here.
        const rows = await tx
          .select()
          .from(workspaceMcpConnections)
          .where(eq(workspaceMcpConnections.serverId, server.id))
          .orderBy(asc(workspaceMcpConnections.subject))
          .for("update");
        for (const row of rows) {
          await deleteSecrets(
            tx,
            workspaceId,
            server.id,
            PERSON_PURPOSES,
            row.subject,
          );
          if ((row.authKind ?? server.authKind) !== "oauth") continue;
          await tx
            .update(workspaceMcpConnections)
            .set({ ...DISCONNECTED, generation: row.generation + 1 })
            .where(connectionOf(server.id, row.subject));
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
      const subject = input.subject ?? WORKSPACE_MCP_WORKSPACE;
      const ref = workspaceMcpSubjectRef(subject);
      return db.transaction(async (tx) => {
        if (!(await stillWriter(tx, workspaceId, input, subject))) {
          return { outcome: "actor_inactive" as const };
        }
        const server = await heldServer(tx, workspaceId, input.serverId);
        if (server === null || server.oauth === null) {
          return { outcome: "not_found" as const };
        }
        if (!acceptedOf(server).includes("oauth")) {
          return { outcome: "not_oauth" as const };
        }
        if (!layersOf(server).includes(subject.kind)) {
          return { outcome: "layer_off" as const };
        }
        await connectionFor(tx, server.id, ref, "oauth");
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
          slotOf(workspaceId, server.id, "mcp_pkce_verifier", ref),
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
          .where(connectionOf(server.id, ref));
        return { outcome: "started" as const };
      });
    },

    readFlow(workspaceId, serverId, subject = WORKSPACE_MCP_WORKSPACE) {
      const secretKey = sealed();
      const ws = workspaceId.toLowerCase();
      const ref = workspaceMcpSubjectRef(subject);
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
              eq(workspaceMcpConnections.subject, ref),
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
          slotOf(ws, server.id, "mcp_pkce_verifier", ref),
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
      const subject = input.subject ?? WORKSPACE_MCP_WORKSPACE;
      const ref = workspaceMcpSubjectRef(subject);
      return db.transaction(async (tx) => {
        // The person before the server and connection, the order every
        // writer here and the offboarding in members.ts take.
        if (!(await stillWriter(tx, workspaceId, input, subject))) {
          return { outcome: "actor_inactive" as const };
        }
        const server = await heldServer(tx, workspaceId, input.serverId);
        if (server === null) return { outcome: "flow_gone" as const };
        const connection = await lockedConnection(tx, server.id, ref);
        if (connection === null) return { outcome: "flow_gone" as const };
        // The clock once the locks are held, so waiting for them counts.
        const at = Math.max(input.now.getTime(), Date.now());
        if (
          // The server stopped taking OAuth, or this layer's connections,
          // while the sign-in was under way.
          !acceptedOf(server).includes("oauth") ||
          !layersOf(server).includes(subject.kind) ||
          connection.pendingFlowId !== input.flowId ||
          connection.pendingExpiresAt === null ||
          connection.pendingExpiresAt.getTime() <= at
        ) {
          return { outcome: "flow_gone" as const };
        }
        if (connection.pendingStartedByUserId !== input.actorUserId) {
          return { outcome: "actor_inactive" as const };
        }
        // The subject signed in with a token until now: it goes.
        if ((connection.authKind ?? server.authKind) !== "oauth") {
          await signsInWith(tx, server.id, ref, "oauth");
          await deleteSecretInTx(
            tx,
            slotOf(workspaceId, server.id, "mcp_bearer_token", ref),
          );
        }
        const { tokens } = input;
        await writeSecretInTx(
          tx,
          secretKey,
          slotOf(workspaceId, server.id, "mcp_access_token", ref),
          tokens.accessToken,
          input.actorUserId,
        );
        const refreshSlot = slotOf(
          workspaceId,
          server.id,
          "mcp_refresh_token",
          ref,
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
          slotOf(workspaceId, server.id, "mcp_pkce_verifier", ref),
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
          .where(connectionOf(server.id, ref));
        await writeReceipt(
          tx,
          input.principal,
          workspaceId,
          "connect_workspace_mcp_server",
          {
            server_id: server.id,
            ...subjectOfReceipt(ref),
            name: server.name,
            generation,
            granted_scope: tokens.scope,
          },
          subject,
        );
        const record = await readRecord(tx, workspaceId, server.id, ref);
        if (record === null) throw new Error("the server is not readable");
        return { outcome: "connected" as const, record };
      });
    },

    disconnect(input) {
      const secretKey = sealed();
      const workspaceId = input.workspaceId.toLowerCase();
      const subject = input.subject ?? WORKSPACE_MCP_WORKSPACE;
      const ref = workspaceMcpSubjectRef(subject);
      return db.transaction(async (tx) => {
        if (!(await stillWriter(tx, workspaceId, input, subject))) {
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
        const connection =
          ref === SUBJECT
            ? await heldConnection(tx, server.id)
            : await lockedConnection(tx, server.id, ref);
        if (connection === null) {
          const record = await readRecord(tx, workspaceId, server.id, ref);
          if (record === null) throw new Error("the server is not readable");
          return { outcome: "disconnected" as const, record, revocation: null };
        }
        const revocation = await revocationOf(
          tx,
          secretKey,
          workspaceId,
          server.id,
          server.oauth,
          ref,
        );
        // A static token is the person's who put it in, as an OAuth
        // sign-in is: it goes with them.
        await deleteSecrets(
          tx,
          workspaceId,
          server.id,
          [...PERSON_PURPOSES, "mcp_bearer_token"],
          ref,
        );
        const generation = connection.generation + 1;
        await tx
          .update(workspaceMcpConnections)
          .set({ ...DISCONNECTED, generation })
          .where(connectionOf(server.id, ref));
        await writeReceipt(
          tx,
          input.principal,
          workspaceId,
          "disconnect_workspace_mcp_server",
          {
            server_id: server.id,
            ...subjectOfReceipt(ref),
            name: server.name,
            generation,
          },
          subject,
        );
        const record = await readRecord(tx, workspaceId, server.id, ref);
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
      const { check, subject, generation } = input;
      const ref = workspaceMcpSubjectRef(subject);
      const { tools, skipped, unlistable, incomplete, readAt } = input;
      return db.transaction(async (tx) => {
        if (
          check === null
            ? subject.kind !== "agent"
            : !(await stillWriter(tx, ws, check, subject))
        ) {
          return { outcome: "actor_inactive" as const };
        }
        const server = await heldServer(tx, ws, input.serverId);
        if (server === null) return { outcome: "not_found" as const };
        const connection = await lockedConnection(tx, server.id, ref);
        // Read with a credential since disconnected or replaced: the list
        // is not that connection's to set.
        if (
          connection?.generation !== generation ||
          connection.state !== "active"
        ) {
          return { outcome: "stale" as const };
        }
        if (subject.kind === "workspace") {
          await tx
            .update(workspaceMcpServers)
            .set({
              tools: tools.map(({ name, description }) => ({
                name,
                description,
              })),
              toolsUnlistable: unlistable,
              toolsSkipped: skipped,
              toolsIncomplete: incomplete,
              toolsReadAt: readAt,
              toolsReadOnly: tools
                .filter((tool) => tool.readOnly)
                .map((tool) => tool.name),
              toolsHintsReadAt: readAt,
            })
            .where(eq(workspaceMcpServers.id, server.id));
        } else {
          await tx
            .update(workspaceMcpConnections)
            .set({
              toolList: {
                tools: tools.map(({ name, description, readOnly }) => ({
                  name,
                  description,
                  readOnly,
                })),
                skipped,
                unlistable,
                incomplete,
                generation,
                readAt: readAt.toISOString(),
              },
            })
            .where(connectionOf(server.id, ref));
        }
        const record = await readRecord(tx, ws, server.id, ref);
        if (record === null) throw new Error("the server is not readable");
        return { outcome: "saved" as const, record };
      });
    },

    async agentListsUnread() {
      const rows = await db
        .select({
          workspaceId: workspaceMcpServers.workspaceId,
          serverId: workspaceMcpServers.id,
          subject: workspaceMcpConnections.subject,
        })
        .from(workspaceMcpConnections)
        .innerJoin(
          workspaceMcpServers,
          eq(workspaceMcpServers.id, workspaceMcpConnections.serverId),
        )
        .where(
          and(
            like(workspaceMcpConnections.subject, "agent:%"),
            eq(workspaceMcpConnections.state, "active"),
            sql`(${workspaceMcpConnections.toolList}->>'generation')::int IS DISTINCT FROM ${workspaceMcpConnections.generation}`,
            notDeleted(workspaceMcpServers),
          ),
        )
        .orderBy(
          asc(workspaceMcpServers.id),
          asc(workspaceMcpConnections.subject),
        );
      return rows.map(({ subject, ...row }) => ({
        ...row,
        agentId: subject.slice("agent:".length) as AgentId,
      }));
    },

    setToolRules(input) {
      const ws = input.workspaceId.toLowerCase();
      return db.transaction(async (tx) => {
        if (!(await lockManager(tx, ws, input.actorUserId))) {
          return { outcome: "actor_inactive" as const };
        }
        const server = await heldServer(tx, ws, input.serverId);
        if (server === null) return { outcome: "not_found" as const };
        const agentTools = await agentOnlyToolsOf(tx, [server]);
        const listed = new Set(
          [...server.tools, ...(agentTools.get(server.id) ?? [])].map(
            (tool) => tool.name,
          ),
        );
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
        if (!(await lockManager(tx, ws, input.actorUserId))) {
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
        if (!(await lockManager(tx, ws, input.actorUserId))) {
          return { outcome: "actor_inactive" as const };
        }
        const server = await heldServer(tx, ws, input.serverId);
        if (server === null) return { outcome: "not_found" as const };
        const before = acceptedOf(server).sort();
        const after = [...new Set(input.accepted ?? before)].sort();
        const layersBefore = layersOf(server);
        const layers = inLayerOrder(input.layers ?? layersBefore);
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
        // A connection made with a kind taken out goes, whoever's it is, and
        // so does one of a layer turned off.
        const cut = rows.filter(
          (row) =>
            !after.some((kind) => kind === (row.authKind ?? server.authKind)) ||
            !layers.some((layer) => layer === row.subject.split(":")[0]),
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
        if (layersBefore.join() !== layers.join()) {
          await tx
            .update(workspaceMcpServers)
            .set({ connectionLayers: layers })
            .where(eq(workspaceMcpServers.id, server.id));
          receiptId = await writeSucceededReceipt(tx, input.principal, {
            operation: "set_workspace_mcp_connection_layers",
            resource: { kind: "workspace", id: ws },
            workspaceId: ws,
            result: {
              server_id: server.id,
              name: server.name,
              before: layersBefore,
              after: layers,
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
