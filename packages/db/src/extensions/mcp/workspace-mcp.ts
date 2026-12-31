import type { SecretPurpose, UserId } from "@werft-ai/contracts";
import {
  type KeysAtHand,
  type SecretBox,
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
import { and, asc, eq, inArray, isNull, or, type SQL, sql } from "drizzle-orm";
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
  needSecretsInTx,
  readSecretInTx,
  secretTransaction,
  setTokenAside,
  writeSecretInTx,
} from "../../secrets/index.ts";
import { writeSystemReceipt } from "../../sessions/index.ts";
import { deletedBy, notDeleted } from "../../soft-delete.ts";
import { writeSucceededReceipt } from "../../succeeded-receipt.ts";
import { defaultFolderWrites, folderKept } from "./mcp-default-folder.ts";
import { serversOnForPerson } from "./person-mcp-servers.ts";
import { mcpAddressInReceipt } from "./receipt-addresses.ts";
import { importedToolWords, toolRulesSave } from "./tool-rules.ts";
import { agentsUsingWorkspaceMcp } from "./workspace-mcp-agents.ts";
import { dropIcon, iconStore } from "./workspace-mcp-icons.ts";
import {
  acceptedOf,
  accountOf,
  connectionOf,
  inLayerOrder,
  layersOf,
  ownerOf,
  readRecord,
  readRecords,
  slotOf,
} from "./workspace-mcp-records.ts";
import {
  checkOfReceipt,
  connectionFor,
  heldConnection,
  heldServer,
  listedColumns,
  lockedConnection,
  RECONNECTED,
  signsInWith,
  subjectOfReceipt,
  takenOut,
  writeReceipt,
} from "./workspace-mcp-rows.ts";
import {
  ALL_PURPOSES,
  PERSON_PURPOSES,
  serviceAccountWrites,
  storedServiceAccountKey,
} from "./workspace-mcp-service-account.ts";
import { toolListWrites } from "./workspace-mcp-tool-lists.ts";
import { stillWriter } from "./workspace-mcp-writer.ts";

// Workspace MCP servers and their connections: the workspace's, an agent's
// or a person's. Every write by a person re-reads their right to it under
// lock and writes a receipt in the same transaction; no receipt or error
// carries a credential.

/**
 * What to revoke once the person's tokens are gone: the refresh token, or
 * the access token without one. Read before they are deleted.
 */
async function revocationOf(
  tx: Database,
  keys: KeysAtHand,
  workspaceId: string,
  serverId: string,
  oauth: WorkspaceMcpOAuthPin | null,
  subject: string = SUBJECT,
): Promise<WorkspaceMcpRevocation | null> {
  if (oauth === null || oauth.revocationEndpoint === null) return null;
  const read = (purpose: SecretPurpose, owner = subject) =>
    readSecretInTx(tx, keys, slotOf(workspaceId, serverId, purpose, owner));
  const refresh = await read("mcp_refresh_token");
  const token = refresh ?? (await read("mcp_access_token"));
  if (token === null) return null;
  return {
    oauth,
    token,
    hint: refresh === null ? "access_token" : "refresh_token",
    clientSecret: await read("mcp_client_secret", SUBJECT),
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
 * Holds the servers of the connections `which` names, in id order, before any
 * connection of them: as `heldServer` comes before `lockedConnection`.
 */
async function holdServersOf(
  tx: Database,
  workspaceId: string | null,
  which: SQL | undefined,
): Promise<void> {
  await tx
    .select({ id: workspaceMcpServers.id })
    .from(workspaceMcpServers)
    .where(
      and(
        inArray(
          workspaceMcpServers.id,
          tx
            .select({ id: workspaceMcpConnections.serverId })
            .from(workspaceMcpConnections)
            .where(which),
        ),
        workspaceId === null
          ? undefined
          : eq(workspaceMcpServers.workspaceId, workspaceId.toLowerCase()),
      ),
    )
    .orderBy(asc(workspaceMcpServers.id))
    .for("update");
}

/**
 * Drops `subject`'s connections, row and secrets, in one workspace or (null)
 * all of them: the agent is deleted or (`agentStays`, which leaves the rows
 * disconnected with their lists) changes its managing team, or the person's
 * access ends. Those to the servers in `except` stay. Their tokens are set
 * aside to be revoked after the commit.
 */
export async function dropWorkspaceMcpConnectionsOf(
  tx: Database,
  workspaceId: string | null,
  subject: Exclude<WorkspaceMcpSubject, { kind: "workspace" }>,
  {
    except,
    agentStays,
  }: { except?: ReadonlySet<string>; agentStays?: true } = {},
): Promise<number> {
  const ref = workspaceMcpSubjectRef(subject);
  await holdServersOf(
    tx,
    workspaceId,
    eq(workspaceMcpConnections.subject, ref),
  );
  const connected = await tx
    .select({
      connection: workspaceMcpConnections,
      server: workspaceMcpServers,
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
  const held = connected.filter(({ server }) => !except?.has(server.id));
  // All of them first: none is a use of its account that goes on.
  for (const { server, connection } of held) {
    const row = connectionOf(server.id, ref);
    await (agentStays
      ? tx
          .update(workspaceMcpConnections)
          .set(takenOut(connection, false))
          .where(row)
      : tx.delete(workspaceMcpConnections).where(row));
  }
  for (const { server, connection } of held) {
    await setTokenAside(tx, {
      server,
      connection,
      owner: ownerOf(server.id, ref),
      account: accountOf(connection),
      memberUserId: subject.kind === "user" ? subject.userId : null,
    });
    await deleteSecrets(tx, server.workspaceId, server.id, ALL_PURPOSES, ref);
  }
  return held.length;
}

/**
 * Drops `userId`'s own connections in one workspace or (null) all of them,
 * when their membership or account is disabled, and the sign-ins they started
 * and did not finish. The workspace's and agents' connections stay whoever
 * made them, and however.
 */
export async function disconnectWorkspaceMcpOf(
  tx: Database,
  userId: string,
  workspaceId: string | null,
): Promise<void> {
  const own = { kind: "user", userId: userId as UserId } as const;
  await holdServersOf(
    tx,
    workspaceId,
    or(
      eq(workspaceMcpConnections.pendingStartedByUserId, userId),
      eq(workspaceMcpConnections.subject, workspaceMcpSubjectRef(own)),
    ),
  );
  const started = await tx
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
        eq(workspaceMcpConnections.pendingStartedByUserId, userId),
        workspaceId === null
          ? undefined
          : eq(workspaceMcpServers.workspaceId, workspaceId.toLowerCase()),
      ),
    )
    .orderBy(
      asc(workspaceMcpConnections.serverId),
      asc(workspaceMcpConnections.subject),
    )
    .for("update", { of: workspaceMcpConnections });
  for (const row of started) {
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
  await dropWorkspaceMcpConnectionsOf(tx, workspaceId, own);
}

export function createPostgresWorkspaceMcpStore(
  db: Database,
  /** Null when the secret store is off: only reads work. */
  secrets: SecretBox | null,
): WorkspaceMcpStore {
  const sealed = (): SecretBox => {
    if (secrets === null) throw new Error("the secret store is off");
    return secrets;
  };

  return {
    list: (workspaceId, subject = WORKSPACE_MCP_WORKSPACE) =>
      readRecords(db, workspaceId, null, workspaceMcpSubjectRef(subject)),

    agentsUsing: (workspaceId, userId) =>
      agentsUsingWorkspaceMcp(db, workspaceId, userId),

    get: (workspaceId, serverId, subject = WORKSPACE_MCP_WORKSPACE) =>
      readRecord(db, workspaceId, serverId, workspaceMcpSubjectRef(subject)),

    create(input) {
      const box = sealed();
      const workspaceId = input.workspaceId.toLowerCase();
      const id = input.id.toLowerCase();
      const accepted = input.acceptedAuthKinds
        ? [...input.acceptedAuthKinds].sort()
        : null;
      const layers = input.connectionLayers
        ? inLayerOrder(input.connectionLayers)
        : null;
      return secretTransaction(db, box, async (tx, keys) => {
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
            keys,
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
            ...mcpAddressInReceipt(input.url),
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
      const box = sealed();
      const workspaceId = input.workspaceId.toLowerCase();
      return secretTransaction(db, box, async (tx, keys) => {
        if (!(await lockManager(tx, workspaceId, input.actorUserId))) {
          return { outcome: "actor_inactive" as const };
        }
        const server = await heldServer(tx, workspaceId, input.serverId);
        if (server === null) return { outcome: "not_found" as const };
        await heldConnection(tx, server.id);
        const revocation = await revocationOf(
          tx,
          keys,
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
        await dropIcon(tx, server.id);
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
            ...mcpAddressInReceipt(server.url),
          },
        );
        return { outcome: "deleted" as const, revocation };
      });
    },

    setBearerToken(input) {
      const box = sealed();
      const workspaceId = input.workspaceId.toLowerCase();
      const subject = input.subject ?? WORKSPACE_MCP_WORKSPACE;
      const ref = workspaceMcpSubjectRef(subject);
      const own = (ws: string, id: string, purpose: SecretPurpose) =>
        slotOf(ws, id, purpose, ref);
      return secretTransaction(db, box, async (tx, keys) => {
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
            keys,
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
          keys,
          own(workspaceId, server.id, "mcp_bearer_token"),
          input.token,
          input.actorUserId,
        );
        await tx
          .update(workspaceMcpConnections)
          .set({
            ...RECONNECTED,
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
      const box = sealed();
      const workspaceId = input.workspaceId.toLowerCase();
      return secretTransaction(db, box, async (tx, keys) => {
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
            keys,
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
          // Nor were a service account's tokens issued to the client.
          const own = accountOf(row)?.service === true;
          await deleteSecrets(
            tx,
            workspaceId,
            server.id,
            own ? ["mcp_pkce_verifier"] : PERSON_PURPOSES,
            row.subject,
          );
          if (own || (row.authKind ?? server.authKind) !== "oauth") continue;
          await tx
            .update(workspaceMcpConnections)
            .set(takenOut(row, true))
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
      const box = sealed();
      const workspaceId = input.workspaceId.toLowerCase();
      const subject = input.subject ?? WORKSPACE_MCP_WORKSPACE;
      const ref = workspaceMcpSubjectRef(subject);
      return secretTransaction(db, box, async (tx, keys) => {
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
              keys,
              secretSlot,
              registered.clientSecret,
              null,
            );
          }
        }
        await writeSecretInTx(
          tx,
          keys,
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
      const box = sealed();
      const ws = workspaceId.toLowerCase();
      const ref = workspaceMcpSubjectRef(subject);
      return secretTransaction(db, box, async (tx, keys) => {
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
          keys,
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
            keys,
            slotOf(ws, server.id, "mcp_client_secret", SUBJECT),
          ),
        };
      });
    },

    completeFlow(input) {
      const box = sealed();
      const workspaceId = input.workspaceId.toLowerCase();
      const subject = input.subject ?? WORKSPACE_MCP_WORKSPACE;
      const ref = workspaceMcpSubjectRef(subject);
      return secretTransaction(db, box, async (tx, keys) => {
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
        // Only the workspace's sign-in that read the tools ends the check.
        const checked =
          server.network !== "unchecked"
            ? null
            : subject.kind === "workspace"
              ? input.checked
              : undefined;
        if (checked === undefined || (checked && server.oauth === null)) {
          return { outcome: "flow_gone" as const };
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
          keys,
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
            keys,
            refreshSlot,
            tokens.refreshToken,
            input.actorUserId,
          );
        }
        await deleteSecrets(
          tx,
          workspaceId,
          server.id,
          // The sign-in takes a service account's place.
          ["mcp_pkce_verifier", "mcp_service_account_key"],
          ref,
        );
        const generation = connection.generation + 1;
        const email = input.email ?? null;
        // Before the connection's row: the database takes none while the
        // server is unchecked.
        const kept = checked
          ? importedToolWords(server.toolChoices, checked.listed)
          : null;
        if (checked && server.oauth !== null) {
          const { checked: _pending, ...oauth } = server.oauth;
          await tx
            .update(workspaceMcpServers)
            .set({
              network: checked.network,
              oauth,
              ...listedColumns(checked.listed),
              toolChoices: kept?.toolChoices,
            })
            .where(eq(workspaceMcpServers.id, server.id));
        }
        await tx
          .update(workspaceMcpConnections)
          .set({
            ...RECONNECTED,
            generation,
            connectedByUserId: input.actorUserId,
            connectedAt: DB_NOW,
            accessExpiresAt: tokens.expiresAt,
            grantedScope: tokens.scope,
            account:
              email === null ? null : { email, service: false, generation },
            defaultFolder: folderKept(connection, email),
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
            ...(checked ? checkOfReceipt(checked.network) : {}),
            ...kept?.receipt,
          },
          subject,
        );
        const record = await readRecord(tx, workspaceId, server.id, ref);
        if (record === null) throw new Error("the server is not readable");
        return { outcome: "connected" as const, record };
      });
    },

    disconnect(input) {
      const box = sealed();
      const workspaceId = input.workspaceId.toLowerCase();
      const subject = input.subject ?? WORKSPACE_MCP_WORKSPACE;
      const ref = workspaceMcpSubjectRef(subject);
      return secretTransaction(db, box, async (tx) => {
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
          return {
            outcome: "disconnected" as const,
            record,
            revocationId: null,
          };
        }
        const out = takenOut(connection, true);
        const { generation } = out;
        await tx
          .update(workspaceMcpConnections)
          .set(out)
          .where(connectionOf(server.id, ref));
        const revocationId = await setTokenAside(tx, {
          server,
          connection,
          owner: ownerOf(server.id, ref),
          account: accountOf(connection),
          memberUserId: null,
        });
        // A static token is the person's who put it in, as an OAuth
        // sign-in is: it goes with them.
        await deleteSecrets(
          tx,
          workspaceId,
          server.id,
          [...PERSON_PURPOSES, "mcp_bearer_token"],
          ref,
        );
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
        return { outcome: "disconnected" as const, record, revocationId };
      });
    },

    async credentialOf(
      workspaceId,
      serverId,
      subject,
    ): Promise<WorkspaceMcpCredential | null> {
      const box = sealed();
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
      return secretTransaction(db, box, async (tx, keys) => {
        if (kind === "bearer") {
          const token = await readSecretInTx(
            tx,
            keys,
            slotOf(ws, record.id, "mcp_bearer_token", ref),
          );
          return token === null ? null : { kind: "bearer" as const, token };
        }
        const accessToken = await readSecretInTx(
          tx,
          keys,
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
      const box = sealed();
      const ws = workspaceId.toLowerCase();
      const ref = workspaceMcpSubjectRef(subject);
      return secretTransaction(db, box, async (tx, keys) => {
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
        const tokens = [
          slotOf(ws, server.id, "mcp_refresh_token", ref),
          slotOf(ws, server.id, "mcp_access_token", ref),
        ];
        // Before `decide`, which may use up the refresh token: the new tokens
        // can be kept by then.
        await needSecretsInTx(tx, keys, {
          open: [
            ...tokens,
            slotOf(ws, server.id, "mcp_client_secret", SUBJECT),
            slotOf(ws, server.id, "mcp_service_account_key", ref),
          ],
          seal: tokens,
        });
        // The client is the server's: its secret is under the workspace.
        const read = (purpose: SecretPurpose, owner = ref) =>
          readSecretInTx(tx, keys, slotOf(ws, server.id, purpose, owner));
        const decision = await decide({
          server: record,
          oauth: server.oauth,
          refreshToken: await read("mcp_refresh_token"),
          accessToken: await read("mcp_access_token"),
          clientSecret: await read("mcp_client_secret", SUBJECT),
          serviceAccountKey: storedServiceAccountKey(
            accountOf(connection),
            await read("mcp_service_account_key"),
          ),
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
              keys,
              slotOf(ws, server.id, "mcp_access_token", ref),
              tokens.accessToken,
            );
            if (tokens.refreshToken !== null) {
              await writeSecretInTx(
                tx,
                keys,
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
              PERSON_PURPOSES.filter(
                (purpose) => purpose !== "mcp_pkce_verifier",
              ),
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

    pinCheck(input) {
      const ws = input.workspaceId.toLowerCase();
      return db.transaction(async (tx) => {
        if (!(await lockManager(tx, ws, input.actorUserId))) {
          return { outcome: "actor_inactive" as const };
        }
        const server = await heldServer(tx, ws, input.serverId);
        if (server === null) return { outcome: "not_found" as const };
        if (server.network !== "unchecked") {
          return { outcome: "already_checked" as const };
        }
        await tx
          .update(workspaceMcpServers)
          .set({ url: input.url, oauth: input.oauth })
          .where(eq(workspaceMcpServers.id, server.id));
        const record = await readRecord(tx, ws, server.id, SUBJECT);
        if (record === null) throw new Error("the server is not readable");
        return { outcome: "pinned" as const, record };
      });
    },

    finishCheck(input) {
      const box = sealed();
      const ws = input.workspaceId.toLowerCase();
      return secretTransaction(db, box, async (tx, keys) => {
        if (!(await lockManager(tx, ws, input.actorUserId))) {
          return { outcome: "actor_inactive" as const };
        }
        const server = await heldServer(tx, ws, input.serverId);
        if (server === null) return { outcome: "not_found" as const };
        if (server.network !== "unchecked") {
          return { outcome: "already_checked" as const };
        }
        const connection = await heldConnection(tx, server.id);
        const { bearerToken, listed } = input;
        const kept =
          listed === null
            ? null
            : importedToolWords(server.toolChoices, listed);
        await tx
          .update(workspaceMcpServers)
          .set({
            url: input.url,
            network: input.network,
            oauth: input.oauth,
            ...(bearerToken === null ? {} : { authKind: "bearer" }),
            ...(listed === null ? {} : listedColumns(listed)),
            toolChoices: kept?.toolChoices,
          })
          .where(eq(workspaceMcpServers.id, server.id));
        if (listed !== null) {
          await tx
            .update(workspaceMcpConnections)
            .set({
              ...RECONNECTED,
              connectedByUserId:
                bearerToken === null ? null : input.actorUserId,
              connectedAt: DB_NOW,
              generation: connection.generation + 1,
            })
            .where(connectionOf(server.id, SUBJECT));
        }
        if (bearerToken !== null) {
          await writeSecretInTx(
            tx,
            keys,
            slotOf(ws, server.id, "mcp_bearer_token", SUBJECT),
            bearerToken,
            input.actorUserId,
          );
        }
        await writeReceipt(
          tx,
          input.principal,
          ws,
          "connect_workspace_mcp_server",
          {
            server_id: server.id,
            name: server.name,
            ...checkOfReceipt(input.network),
            ...kept?.receipt,
          },
        );
        const record = await readRecord(tx, ws, server.id, SUBJECT);
        if (record === null) throw new Error("the server is not readable");
        return { outcome: "checked" as const, record };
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
            ...mcpAddressInReceipt(row.url),
            auth_kind: row.authKind,
            network: "private",
            by: "env_import",
          },
        });
        return { outcome: "carried" as const };
      });
    },

    ...toolListWrites(db, writeSystemReceipt),
    ...serviceAccountWrites({
      transaction: (work) => secretTransaction(db, sealed(), work),
      writeSecretInTx,
      revocationOf,
      deleteSecrets,
    }),
    ...defaultFolderWrites(db),
    ...iconStore(db),

    serversOnForPerson: (workspaceId, userId) =>
      serversOnForPerson(db, workspaceId.toLowerCase(), userId),

    setToolRules(input) {
      const ws = input.workspaceId.toLowerCase();
      return db.transaction(async (tx) => {
        if (!(await lockManager(tx, ws, input.actorUserId))) {
          return { outcome: "actor_inactive" as const };
        }
        const server = await heldServer(tx, ws, input.serverId);
        if (server === null) return { outcome: "not_found" as const };
        const connection = await heldConnection(tx, server.id);
        const save = await toolRulesSave(tx, server, connection, input);
        if (save.outcome !== "saved") return save;
        let receiptId: string | null = null;
        if (save.result !== null) {
          await tx
            .update(workspaceMcpServers)
            .set({
              toolDefault: input.toolDefault,
              toolChoices: save.words,
              toolsOff: save.off,
            })
            .where(eq(workspaceMcpServers.id, server.id));
          receiptId = await writeSucceededReceipt(tx, input.principal, {
            operation: "set_workspace_mcp_tools",
            resource: { kind: "workspace", id: ws },
            workspaceId: ws,
            result: save.result,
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
      const box = sealed();
      const ws = input.workspaceId.toLowerCase();
      return secretTransaction(db, box, async (tx, keys) => {
        if (!(await lockManager(tx, ws, input.actorUserId))) {
          return { outcome: "actor_inactive" as const };
        }
        const server = await heldServer(tx, ws, input.serverId);
        if (server === null) return { outcome: "not_found" as const };
        const before = acceptedOf(server).sort();
        const after = [...new Set(input.accepted ?? before)].sort();
        const layersBefore = layersOf(server);
        const { expectedAccepted = before, expectedLayers = layersBefore } =
          input;
        if (
          [...expectedAccepted].sort().join() !== before.join() ||
          inLayerOrder(expectedLayers).join() !==
            inLayerOrder(layersBefore).join()
        ) {
          return { outcome: "stale" as const };
        }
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
          readSecretInTx(tx, keys, slotOf(ws, server.id, purpose, subject));
        const revocations: WorkspaceMcpRevocation[] = [];
        // All at once: the loop then runs through whatever it holds.
        await needSecretsInTx(tx, keys, {
          open: cut.flatMap((row) => [
            slotOf(ws, server.id, "mcp_refresh_token", row.subject),
            slotOf(ws, server.id, "mcp_access_token", row.subject),
          ]),
          seal: [],
        });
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
          // A person's row goes; the others stay, disconnected.
          const where = connectionOf(server.id, row.subject);
          await (row.subject.startsWith("user:")
            ? tx.delete(workspaceMcpConnections).where(where)
            : tx
                .update(workspaceMcpConnections)
                .set(takenOut(row, true))
                .where(where));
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
