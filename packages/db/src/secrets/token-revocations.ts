import {
  type KeysAtHand,
  type McpTokenRevocationStore,
  type MemberStore,
  openSecret,
  type SecretBox,
  SecretDecryptError,
  secretBinding,
  WORKSPACE_MCP_WORKSPACE_REF as WORKSPACE,
} from "@werft-ai/platform";
import { and, asc, eq, isNotNull, isNull, lte, sql } from "drizzle-orm";
import { decidedTransaction, lockManager } from "../access-control/index.ts";
import { DB_NOW, fromDbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { mcpTokenRevocations, workspaceMcpServers } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";
import {
  type MasterKeyRewrapSource,
  sealedRewrapRow,
} from "./master-key-rewrap.ts";
import {
  noteTokenEnding,
  readSecretInTx,
  sealedOf,
  secretTransaction,
  wrappedColumns,
} from "./secret-values.ts";

/** Longer than one call to a service, which has its own timeout. */
const TRY_LEASE_MS = 5 * 60_000;
/** For how long a service that cannot be asked is asked again. */
const GIVE_UP_AFTER = sql`interval '1 day'`;

type Row = typeof mcpTokenRevocations.$inferSelect;

/**
 * Ends the row's work: the token is gone. A disabled member's that came to
 * nothing stays, for an owner to cut off by hand.
 */
async function end(
  tx: Database,
  row: Row,
  serverName: string,
  outcome: Exclude<Parameters<typeof noteTokenEnding>[3], "no_way">,
): Promise<void> {
  const mine = eq(mcpTokenRevocations.id, row.id);
  const done = outcome === "revoked" || outcome === "same_account";
  if (done || row.memberUserId === null) {
    await tx.delete(mcpTokenRevocations).where(mine);
  } else {
    await tx
      .update(mcpTokenRevocations)
      .set({
        oauth: null,
        token: null,
        nonce: null,
        ciphertext: null,
        wrappedKey: null,
        keyRef: null,
        nextAt: null,
      })
      .where(mine);
  }
  await noteTokenEnding(tx, row, serverName, outcome);
}

/**
 * Whether revoking could end another live connection of the workspace. By the
 * account where both name one. Else one to the same server is taken for the
 * same account when the same person connected it, or nobody knows who did.
 */
async function accountStillUsed(tx: Database, row: Row): Promise<boolean> {
  const email = sql`CASE WHEN (c.account ->> 'generation')::int = c.generation
    THEN lower(c.account ->> 'email') END`;
  const found = await tx.execute(sql`
    SELECT 1 FROM workspace_mcp_connections c
    JOIN workspace_mcp_servers s ON s.id = c.server_id
    WHERE s.workspace_id = ${row.workspaceId}::uuid AND s.deleted_at IS NULL
      AND c.state = 'active' AND coalesce(c.auth_kind, s.auth_kind) = 'oauth'
      AND CASE WHEN lower(${row.accountEmail}::text) IS NULL OR ${email} IS NULL
        THEN s.id = ${row.serverId}::uuid
          AND (c.connected_by_user_id = ${row.connectedByUserId}::uuid) IS NOT FALSE
        ELSE s.oauth ->> 'issuer' = ${row.oauth?.issuer ?? null}::text
          AND ${email} = lower(${row.accountEmail}::text) END
    LIMIT 1`);
  return rowsOf(found).length > 0;
}

const aadOf = (
  row: Pick<Row, "workspaceId">,
  token: NonNullable<Row["token"]>,
) => ({ ...token, workspaceId: row.workspaceId });

export function createPostgresMcpTokenRevocationStore(
  db: Database,
  box: SecretBox,
): McpTokenRevocationStore {
  // The row's try, or null when it was ended here instead.
  async function begin(
    tx: Database,
    keys: KeysAtHand,
    row: Row,
    late: boolean,
  ) {
    const [server] = await tx
      .select()
      .from(workspaceMcpServers)
      .where(eq(workspaceMcpServers.id, row.serverId));
    if (!server || !row.token || !row.oauth || !row.nonce || !row.ciphertext) {
      throw new Error(`MCP token revocation ${row.id} holds no token to try`);
    }
    if (await accountStillUsed(tx, row)) {
      await end(tx, row, server.name, "same_account");
      return null;
    }
    // One no server was up to try is still tried once.
    if (late && row.attempts > 0) {
      await end(tx, row, server.name, "gave_up");
      return null;
    }
    let token: string;
    let clientSecret: string | null;
    try {
      token = openSecret(
        keys,
        aadOf(row, row.token),
        sealedOf({ ...row, nonce: row.nonce, ciphertext: row.ciphertext }),
      );
      clientSecret = await readSecretInTx(tx, keys, {
        workspaceId: row.workspaceId,
        owner: { kind: "workspace_mcp", id: `${row.serverId}:${WORKSPACE}` },
        purpose: "mcp_client_secret",
      });
    } catch (error) {
      // Sealed under a key that is gone: it never opens again.
      if (!(error instanceof SecretDecryptError)) throw error;
      await end(tx, row, server.name, "refused");
      return null;
    }
    const attempt = row.attempts + 1;
    await tx
      .update(mcpTokenRevocations)
      .set({ attempts: attempt, nextAt: fromDbNow(TRY_LEASE_MS) })
      .where(eq(mcpTokenRevocations.id, row.id));
    return {
      id: row.id,
      attempt,
      server: { id: server.id, url: server.url, network: server.network },
      revocation: {
        oauth: row.oauth,
        token,
        hint:
          row.token.purpose === "mcp_refresh_token"
            ? ("refresh_token" as const)
            : ("access_token" as const),
        clientSecret,
      },
    };
  }

  return {
    async claim(id) {
      for (;;) {
        const taken = await secretTransaction(db, box, async (tx, keys) => {
          const [due] = await tx
            .select({
              row: mcpTokenRevocations,
              late: sql<boolean>`${mcpTokenRevocations.createdAt} + ${GIVE_UP_AFTER} <= clock_timestamp()`,
            })
            .from(mcpTokenRevocations)
            .where(
              and(
                lte(mcpTokenRevocations.nextAt, DB_NOW),
                id === undefined ? undefined : eq(mcpTokenRevocations.id, id),
              ),
            )
            .orderBy(asc(mcpTokenRevocations.nextAt))
            .limit(1)
            .for("update", { skipLocked: true });
          if (!due) return "none";
          return begin(tx, keys, due.row, due.late);
        });
        if (taken === "none") return null;
        if (taken !== null) return taken;
      }
    },

    settle(tried, outcome) {
      return db.transaction(async (tx) => {
        const [row] = await tx
          .select()
          .from(mcpTokenRevocations)
          .where(
            and(
              eq(mcpTokenRevocations.id, tried.id),
              eq(mcpTokenRevocations.attempts, tried.attempt),
              isNotNull(mcpTokenRevocations.nextAt),
            ),
          )
          .for("update");
        if (!row) return;
        if (outcome === "later") {
          // A minute, then twice as long each time, up to an hour.
          const wait = Math.min(2 ** (tried.attempt - 1), 60) * 60_000;
          await tx
            .update(mcpTokenRevocations)
            .set({ nextAt: fromDbNow(wait) })
            .where(eq(mcpTokenRevocations.id, row.id));
          return;
        }
        const [server] = await tx
          .select({ name: workspaceMcpServers.name })
          .from(workspaceMcpServers)
          .where(eq(workspaceMcpServers.id, row.serverId));
        await end(tx, row, server?.name ?? "", outcome);
      });
    },
  };
}

type Confirm = MemberStore["confirmTokenRevoked"];

export function confirmTokenRevoked(
  db: Database,
  { decision, actor, userId, revocationId, receiptId }: Parameters<Confirm>[0],
): ReturnType<Confirm> {
  const decided = decidedTransaction<Awaited<ReturnType<Confirm>>>(
    db,
    decision,
    (outcome) => (outcome === "actor_inactive" ? "role" : null),
  );
  return decided(async (tx) => {
    const { workspaceId } = actor;
    if (!(await lockManager(tx, workspaceId, actor.userId, "member.manage"))) {
      return { outcome: "actor_inactive" };
    }
    const [gone] = await tx
      .delete(mcpTokenRevocations)
      .where(
        and(
          eq(mcpTokenRevocations.id, revocationId.toLowerCase()),
          eq(mcpTokenRevocations.workspaceId, workspaceId),
          eq(mcpTokenRevocations.memberUserId, userId.toLowerCase()),
          isNull(mcpTokenRevocations.nextAt),
        ),
      )
      .returning({ serverId: mcpTokenRevocations.serverId });
    if (!gone) return { outcome: "not_found" };
    const [server] = await tx
      .select({ name: workspaceMcpServers.name })
      .from(workspaceMcpServers)
      .where(eq(workspaceMcpServers.id, gone.serverId));
    await writeSucceededReceipt(tx, actor.principal, {
      id: receiptId,
      operation: "confirm_mcp_token_revoked",
      resource: { kind: "workspace", id: workspaceId },
      workspaceId,
      result: {
        server_id: gone.serverId,
        name: server?.name,
        user_id: userId.toLowerCase(),
      },
    });
    return { outcome: "confirmed" };
  });
}

/** Tokens still to be revoked, for a move of the installation's key. */
export const tokenRevocationRewrapSource: MasterKeyRewrapSource = {
  table: "mcp_token_revocations",
  skipsUnopenable: false,
  ids: async (db) =>
    (
      await db
        .select({ id: mcpTokenRevocations.id })
        .from(mcpTokenRevocations)
        .where(isNotNull(mcpTokenRevocations.ciphertext))
        .orderBy(asc(mcpTokenRevocations.id))
    ).map((row) => row.id),
  async read(tx, id, lock) {
    const query = tx
      .select()
      .from(mcpTokenRevocations)
      .where(eq(mcpTokenRevocations.id, id));
    const [row] = lock ? await query.for("update") : await query;
    if (!row?.token || !row.nonce || !row.ciphertext) return null;
    return sealedRewrapRow(
      secretBinding(aadOf(row, row.token)),
      sealedOf({ ...row, nonce: row.nonce, ciphertext: row.ciphertext }),
    );
  },
  async write(tx, id, sealed) {
    await tx
      .update(mcpTokenRevocations)
      .set({
        nonce: sealed.nonce,
        ciphertext: sealed.ciphertext,
        ...wrappedColumns(sealed),
      })
      .where(eq(mcpTokenRevocations.id, id));
  },
};
