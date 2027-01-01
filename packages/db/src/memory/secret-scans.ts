import type { MemoryFolderKind } from "@werft-ai/contracts";
import { memoryLinesIn } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import {
  folderOfFile,
  memoryHearersKnown,
  uuidIn,
} from "../access-control/index.ts";
import { fromDbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

/** The numbers of the lines found in the text of `file` at `revision`. */
export const secretLinesOf = (file: SQL, revision: SQL): SQL =>
  sql`coalesce((SELECT ms.found FROM memory_secret_scans ms
    WHERE ms.document_id = ${file}.id AND ms.revision = ${revision}), '{}')`;

/** The files that are still to be looked through by `rules`, as `d`, `v`, `s`. */
const toLookThrough = (rules: string): SQL => sql`memory_documents d
  JOIN memory_revisions v
    ON v.document_id = d.id AND v.revision = d.current_revision
  LEFT JOIN memory_secret_scans s ON s.document_id = d.id
  WHERE d.scope IN ('agent', 'folder') AND d.state = 'active'
    AND v.scan_status = 'clean'
    AND (s.document_id IS NULL OR s.revision <> v.revision OR s.rules <> ${rules})`;

/** Lines found in one revision of a file. */
export type FoundSecretLines = {
  document_id: string;
  revision: number;
  lines: number[];
};

/**
 * The files with lines nobody was told of that it is time to tell of, with
 * the folder each is in. None of a workspace (`workspaces` holds the ids of
 * those asked about) whose files are still being looked through: what is found
 * in them is told at once. `known` is false while who is in the channel of its
 * folder cannot be told.
 */
export const untoldSecretFiles = async (
  db: Database,
  rules: string,
  workspaces: SQL,
) =>
  rowsOf<
    FoundSecretLines & {
      workspace_id: string;
      agent_id: string;
      kind: MemoryFolderKind | null;
      user_id: string | null;
      known: boolean;
    }
  >(
    await db.execute(sql`
      SELECT s.document_id, s.revision, d.workspace_id, d.agent_id,
        ARRAY(SELECT unnest(s.found) EXCEPT SELECT unnest(s.told) ORDER BY 1) AS lines,
        f.kind, f.user_id, ${memoryHearersKnown(sql`f`)} IS NOT FALSE AS known
      FROM memory_secret_scans s
      JOIN memory_documents d ON d.id = s.document_id AND d.state = 'active'
        AND d.current_revision = s.revision
      JOIN agents a ON a.id = d.agent_id AND a.deleted_at IS NULL
      LEFT JOIN memory_folders f ON f.id = ${folderOfFile(sql`d`)}
      WHERE NOT (s.found <@ s.told) AND s.tell_after <= now()
        AND d.workspace_id IN (${workspaces})
        AND NOT EXISTS (SELECT 1 FROM (
          SELECT d.workspace_id FROM ${toLookThrough(rules)}) left_over
          WHERE left_over.workspace_id = d.workspace_id)
      ORDER BY d.workspace_id, d.agent_id, d.path`),
  );

/**
 * Puts off the next look at whom to tell of the files, and answers which: one
 * that another process put off meanwhile is told of by that one.
 */
export async function putOffSecretFiles(
  tx: Database,
  documentIds: readonly string[],
  byMs: number,
): Promise<Set<string>> {
  const put = rowsOf<{ document_id: string }>(
    await tx.execute(sql`
      UPDATE memory_secret_scans SET tell_after = ${fromDbNow(byMs)}
      WHERE ${uuidIn(sql`document_id`, documentIds)} AND tell_after <= now()
      RETURNING document_id`),
  );
  return new Set(put.map(({ document_id }) => document_id));
}

/** Lines somebody was sent a notice of; a file written since is as it was. */
export async function markSecretLinesTold(
  tx: Database,
  files: readonly FoundSecretLines[],
): Promise<void> {
  await tx.execute(sql`
    UPDATE memory_secret_scans s SET told = ARRAY(
      SELECT unnest(s.told) UNION SELECT unnest(x.lines) ORDER BY 1)
    FROM jsonb_to_recordset(${JSON.stringify(files)}::jsonb)
      AS x(document_id uuid, revision int, lines int[])
    WHERE s.document_id = x.document_id AND s.revision = x.revision`);
}

/**
 * Looks for secrets in every stored memory file that was not looked through
 * as it stands, or by other rules, for as long as `budgetMs` lasts: what is
 * left is taken up by the next call. Whose conversation a file is from, and
 * whether that one is hidden or deleted, is not asked. A line somebody was
 * told of stays told wherever it stands in the file now.
 */
export async function scanMemorySecrets(
  db: Database,
  options: {
    rules: string;
    budgetMs: number;
    pageSize: number;
    /** Throws for a text that could not be checked: it is not tried again. */
    linesOf(body: string): number[];
  },
): Promise<{ files: number; found: number; unchecked: number }> {
  const { rules, budgetMs, pageSize, linesOf } = options;
  const end = Date.now() + budgetMs;
  const scanned = { files: 0, found: 0, unchecked: 0 };
  for (;;) {
    const page = rowsOf<{
      document_id: string;
      revision: number;
      body: string;
      told: number[] | null;
      told_in: string | null;
    }>(
      await db.execute(sql`
        SELECT d.id AS document_id, v.revision, v.body, s.told,
          (SELECT p.body FROM memory_revisions p
            WHERE p.document_id = d.id AND p.revision = s.revision
              AND s.told <> '{}') AS told_in
        FROM ${toLookThrough(rules)}
        LIMIT ${pageSize}`),
    );
    const rows = page.map(({ document_id, revision, body, told, told_in }) => {
      let found: number[] = [];
      try {
        found = linesOf(body);
      } catch {
        scanned.unchecked += 1;
      }
      scanned.files += 1;
      if (found.length > 0) scanned.found += 1;
      return {
        document_id,
        revision,
        found,
        told: memoryLinesIn(body, told_in ?? "", told ?? []),
      };
    });
    if (rows.length > 0) {
      // One written since is looked through next, and one deleted is gone.
      await db.execute(sql`
        INSERT INTO memory_secret_scans AS s
          (document_id, revision, rules, found, told)
        SELECT d.id, x.revision, ${rules}, x.found, x.told
        FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb)
          AS x(document_id uuid, revision int, found int[], told int[])
        JOIN memory_documents d ON d.id = x.document_id
        ON CONFLICT (document_id) DO UPDATE SET
          revision = excluded.revision, rules = excluded.rules,
          found = excluded.found, tell_after = now(),
          told = CASE WHEN s.revision = excluded.revision
            THEN s.told ELSE excluded.told END
        WHERE s.revision <= excluded.revision`);
    }
    if (rows.length < pageSize || Date.now() >= end) return scanned;
  }
}

/**
 * For the transaction that takes lines out of a file and erases its text from
 * before: the lines found in it go on being found where they stand now, until
 * the file is looked through again.
 */
export async function carrySecretLines(
  tx: Database,
  documentId: string,
  before: { revision: number; body: string },
  after: { revision: number; body: string },
): Promise<void> {
  const [scan] = rowsOf<{ found: number[]; told: number[] }>(
    await tx.execute(sql`
      SELECT found, told FROM memory_secret_scans
      WHERE document_id = ${documentId}::uuid
        AND revision = ${before.revision}::int`),
  );
  if (scan === undefined) return;
  const [found, told] = [scan.found, scan.told].map((lines) =>
    JSON.stringify(memoryLinesIn(after.body, before.body, lines)),
  );
  await tx.execute(sql`
    UPDATE memory_secret_scans SET revision = ${after.revision}::int, rules = '',
      found = ARRAY(SELECT jsonb_array_elements_text(${found}::jsonb)::int),
      told = ARRAY(SELECT jsonb_array_elements_text(${told}::jsonb)::int)
    WHERE document_id = ${documentId}::uuid`);
}
