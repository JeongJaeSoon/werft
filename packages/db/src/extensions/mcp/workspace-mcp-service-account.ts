import type { SecretPurpose } from "@werft-ai/contracts";
import {
  type ServiceAccountKey,
  WORKSPACE_MCP_WORKSPACE,
  type WorkspaceMcpAccount,
  type WorkspaceMcpOAuthPin,
  type WorkspaceMcpRevocation,
  type WorkspaceMcpServiceAccountStore,
  workspaceMcpSubjectRef,
} from "@werft-ai/platform";
import { DB_NOW } from "../../db-clock.ts";
import type { Database } from "../../queries.ts";
import { workspaceMcpConnections } from "../../schema.ts";
import { folderKept } from "./mcp-default-folder.ts";
import {
  acceptedOf,
  connectionOf,
  layersOf,
  readRecord,
  slotOf,
} from "./workspace-mcp-records.ts";
import {
  connectionFor,
  heldServer,
  RECONNECTED,
  signsInWith,
  subjectOfReceipt,
  writeReceipt,
} from "./workspace-mcp-rows.ts";
import { stillWriter } from "./workspace-mcp-writer.ts";

/** The connected account's secrets: they go on disconnect and on a new client. */
export const PERSON_PURPOSES = [
  "mcp_access_token",
  "mcp_refresh_token",
  "mcp_pkce_verifier",
  "mcp_service_account_key",
] as const satisfies readonly SecretPurpose[];
export const ALL_PURPOSES = [
  ...PERSON_PURPOSES,
  "mcp_client_secret",
  "mcp_bearer_token",
] as const satisfies readonly SecretPurpose[];

/** The key as `setServiceAccount` stored it, for the account it is of. */
export function storedServiceAccountKey(
  account: WorkspaceMcpAccount | null,
  stored: string | null,
): ServiceAccountKey | null {
  if (account?.service !== true || stored === null) return null;
  return {
    email: account.email,
    ...(JSON.parse(stored) as Omit<ServiceAccountKey, "email">),
  };
}

/** How the servers' store opens and seals a connection's secrets. */
type Sealed<Keys> = {
  transaction<T>(work: (tx: Database, keys: Keys) => Promise<T>): Promise<T>;
  writeSecretInTx(
    tx: Database,
    keys: Keys,
    slot: ReturnType<typeof slotOf>,
    value: string,
    updatedBy: string,
  ): Promise<unknown>;
  revocationOf(
    tx: Database,
    keys: Keys,
    workspaceId: string,
    serverId: string,
    oauth: WorkspaceMcpOAuthPin,
    subject: string,
  ): Promise<WorkspaceMcpRevocation | null>;
  deleteSecrets(
    tx: Database,
    workspaceId: string,
    serverId: string,
    purposes: readonly SecretPurpose[],
    subject: string,
  ): Promise<void>;
};

export const serviceAccountWrites = <Keys>({
  transaction,
  writeSecretInTx,
  revocationOf,
  deleteSecrets,
}: Sealed<Keys>): WorkspaceMcpServiceAccountStore => ({
  setServiceAccount(input) {
    const ws = input.workspaceId.toLowerCase();
    const subject = input.subject ?? WORKSPACE_MCP_WORKSPACE;
    const ref = workspaceMcpSubjectRef(subject);
    const { key, tokens } = input;
    return transaction(async (tx, keys) => {
      if (!(await stillWriter(tx, ws, input, subject))) {
        return { outcome: "actor_inactive" as const };
      }
      const server = await heldServer(tx, ws, input.serverId);
      if (server === null) return { outcome: "not_found" as const };
      if (server.oauth === null || !acceptedOf(server).includes("oauth")) {
        return { outcome: "not_oauth" as const };
      }
      if (
        subject.kind === "user" ||
        !layersOf(server).includes(subject.kind) ||
        server.network === "unchecked"
      ) {
        return { outcome: "layer_off" as const };
      }
      const connection = await connectionFor(tx, server.id, ref, "oauth");
      const revocation = await revocationOf(
        tx,
        keys,
        ws,
        server.id,
        server.oauth,
        ref,
      );
      await deleteSecrets(
        tx,
        ws,
        server.id,
        [...PERSON_PURPOSES, "mcp_bearer_token"],
        ref,
      );
      if ((connection.authKind ?? server.authKind) !== "oauth") {
        await signsInWith(tx, server.id, ref, "oauth");
      }
      for (const [purpose, value] of [
        ["mcp_access_token", tokens.accessToken],
        [
          "mcp_service_account_key",
          JSON.stringify({ keyId: key.keyId, privateKey: key.privateKey }),
        ],
      ] as const) {
        await writeSecretInTx(
          tx,
          keys,
          slotOf(ws, server.id, purpose, ref),
          value,
          input.actorUserId,
        );
      }
      const generation = connection.generation + 1;
      await tx
        .update(workspaceMcpConnections)
        .set({
          ...RECONNECTED,
          generation,
          connectedByUserId: input.actorUserId,
          connectedAt: DB_NOW,
          accessExpiresAt: tokens.expiresAt,
          grantedScope: tokens.scope,
          account: { email: key.email, service: true, generation },
          defaultFolder: folderKept(connection, key.email),
        })
        .where(connectionOf(server.id, ref));
      await writeReceipt(
        tx,
        input.principal,
        ws,
        "connect_workspace_mcp_server",
        {
          server_id: server.id,
          ...subjectOfReceipt(ref),
          name: server.name,
          generation,
          granted_scope: tokens.scope,
          service_account: key.email,
        },
        subject,
      );
      const record = await readRecord(tx, ws, server.id, ref);
      if (record === null) throw new Error("the server is not readable");
      return { outcome: "saved" as const, record, revocation };
    });
  },
});
