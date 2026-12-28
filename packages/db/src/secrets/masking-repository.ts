import { randomUUID } from "node:crypto";
import {
  changedRules,
  MASKING_RETRY_MS,
  type MaskingRepositoryStore,
} from "@werft-ai/platform";
import { and, eq, gt, sql } from "drizzle-orm";
import type { PgUpdateSetSource } from "drizzle-orm/pg-core";
import { DB_NOW, fromDbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { maskingRuleSets } from "../schema.ts";
import { insertSystemReceipt } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { lockedSet, moveSet, repositoryOf } from "./masking-rules.ts";

/** Tells the workspace's admins about its rule file, in the caller's transaction. */
export type TellMaskingFile = (
  tx: Database,
  told: {
    workspaceId: string;
    kind: "masking_file_refused" | "masking_file_deleted";
    /** `owner/werft`. */
    repository: string;
    /** The commit it was found so at: the same one is told once. */
    commit: string;
  },
) => Promise<void>;

export function createPostgresMaskingRepositoryStore(
  db: Database,
  tell: TellMaskingFile,
): MaskingRepositoryStore {
  return {
    async due(intervalMs, limit, claimMs) {
      const s = maskingRuleSets;
      // Asked again as the row is taken: another replica may have claimed or
      // read it since.
      const due = sql`(${s.claimedUntil} IS NULL OR ${s.claimedUntil} <= ${DB_NOW})
        AND (${s.checkedAt} IS NULL OR ${s.checkedAt} < ${fromDbNow(-intervalMs)}
          OR ${s.claimedUntil} IS NOT NULL)`;
      const rows = rowsOf<{ id: string }>(
        await db.execute(sql`
          INSERT INTO ${s} (workspace_id, claimed_until)
          SELECT w.id, ${fromDbNow(claimMs)}
          FROM workspaces w LEFT JOIN ${s} ON ${s.workspaceId} = w.id
          WHERE (${s.repositoryId} IS NOT NULL OR EXISTS (
              SELECT 1 FROM github_apps a
              WHERE a.workspace_id = w.id AND a.role = 'author'
                AND a.deleted_at IS NULL))
            AND ${due}
          ORDER BY ${s.claimedUntil} NULLS FIRST, w.id
          LIMIT ${limit}
          ON CONFLICT (workspace_id) DO UPDATE
            SET claimed_until = excluded.claimed_until
            WHERE ${due}
          RETURNING workspace_id::text AS id`),
      );
      return rows.map(({ id }) => id);
    },

    async begin(workspaceId) {
      // Not as a Date, which would drop the microseconds two reads differ by.
      const [now] = rowsOf<{ at: string }>(
        await db.execute(sql`SELECT ${DB_NOW}::text AS at`),
      );
      if (now === undefined) throw new Error("clock_timestamp() unreadable");
      const [row] = await db
        .select()
        .from(maskingRuleSets)
        .where(eq(maskingRuleSets.workspaceId, workspaceId));
      return { startedAt: now.at, followed: repositoryOf(row) };
    },

    record: (workspaceId, startedAt, read) =>
      db.transaction(async (tx) => {
        const set = await lockedSet(tx, workspaceId);
        const checkedAt = sql`${startedAt}::timestamptz`;
        const [later] = await tx
          .select({ workspaceId: maskingRuleSets.workspaceId })
          .from(maskingRuleSets)
          .where(
            and(
              eq(maskingRuleSets.workspaceId, workspaceId),
              gt(maskingRuleSets.checkedAt, checkedAt),
            ),
          );
        if (later !== undefined) return;
        const write = (values: PgUpdateSetSource<typeof maskingRuleSets>) =>
          tx
            .update(maskingRuleSets)
            .set(values)
            .where(eq(maskingRuleSets.workspaceId, workspaceId));
        if (read.kind === "unseen" && set.repositoryId === null) {
          await write({ checkedAt, claimedUntil: null });
          return;
        }
        if (read.kind !== "found") {
          // `checked_at` stays: this read said nothing of the file.
          await write({
            claimedUntil: fromDbNow(MASKING_RETRY_MS),
            ...(read.kind === "unseen" ? { state: "unreachable" } : {}),
          });
          return;
        }
        const { repository, file } = read;
        await write({
          repositoryId: repository.id,
          repositoryOwnerId: repository.ownerId,
          repositoryName: repository.fullName,
          branch: repository.branch,
          state: file.state,
          issues: file.state === "invalid" ? file.issues : [],
          checkedAt,
          claimedUntil: null,
        });
        const told = {
          workspaceId,
          repository: repository.fullName,
          commit: file.commit,
        };
        if (file.state === "invalid") {
          if (set.state !== "invalid") {
            await tell(tx, { ...told, kind: "masking_file_refused" });
          }
          return;
        }
        const text = file.state === "ok" ? file.text : null;
        if (text === set.file) return;
        await write({
          file: text,
          fileCommit: text === null ? null : file.commit,
          fileAppliedAt: text === null ? null : DB_NOW,
        });
        await moveSet(tx, workspaceId);
        await insertSystemReceipt(tx, {
          id: randomUUID(),
          ownerId: workspaceId,
          requestId: null,
          operation: "apply_masking_rule_file",
          targetRef: {
            resource: { kind: "workspace", id: workspaceId },
            workspace_id: workspaceId,
          },
          status: "succeeded",
          result: {
            repository: repository.fullName,
            commit: file.commit,
            deleted: text === null,
            ...changedRules(set.file, text),
          },
        });
        if (text === null) {
          await tell(tx, { ...told, kind: "masking_file_deleted" });
        }
      }),
  };
}
