import {
  SLACK_PEOPLE_KINDS_MAX_AGE_MS,
  type SlackUserKind,
} from "@werft-ai/contracts";
import type { SurfacePeopleKindStore } from "@werft-ai/platform";
import { eq, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { slackInstallations } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { slackPeopleKinds, slackPeopleReads } from "./schema-slack-people.ts";

const MAX_AGE = sql`make_interval(secs => ${SLACK_PEOPLE_KINDS_MAX_AGE_MS / 1000})`;
const kinds = slackPeopleKinds;
const reads = slackPeopleReads;

export function createPostgresSlackPeopleKindStore(
  db: Database,
): SurfacePeopleKindStore {
  return {
    async kindsOf(installationId, slackUserIds) {
      const [head] = rowsOf<{
        checked_at: Date | string;
        read_at: Date | string | null;
      }>(
        await db.execute(sql`
          SELECT date_trunc('milliseconds', statement_timestamp()) AS checked_at,
            (SELECT read_at FROM ${reads}
              WHERE installation_id = ${installationId}) AS read_at`),
      );
      if (!head) throw new Error("statement_timestamp() returned no row");
      const known = rowsOf<{ slack_user_id: string; kind: SlackUserKind }>(
        await db.execute(sql`
          SELECT slack_user_id, kind FROM ${kinds}
          WHERE installation_id = ${installationId}
            AND slack_user_id = ANY(ARRAY(
              SELECT jsonb_array_elements_text(${JSON.stringify(slackUserIds)}::jsonb)))`),
      );
      return {
        readAt: head.read_at === null ? null : new Date(head.read_at),
        checkedAt: new Date(head.checked_at),
        kinds: new Map(known.map((row) => [row.slack_user_id, row.kind])),
      };
    },

    async rememberRead(installationId, people, startedAt) {
      // A read that began before the install's latest verification belongs
      // to the install that was revoked; FOR SHARE queues behind a revoke,
      // whose delete of these rows then comes first.
      const at = startedAt.toISOString();
      const unique = new Map(people.map((p) => [p.slackUserId, p.kind]));
      const listed = JSON.stringify(
        [...unique].map(([id, kind]) => ({ id, kind })),
      );
      const [result] = rowsOf<{ fresh: boolean; kept: boolean }>(
        await db.execute(sql`
          WITH install AS (
            SELECT id FROM ${slackInstallations}
            WHERE id = ${installationId}
              AND status = 'verified'
              AND verified_at < ${at}::timestamptz
            FOR SHARE
          ),
          span AS (
            SELECT ${at}::timestamptz > statement_timestamp() - ${MAX_AGE} AS fresh
          ),
          people AS (
            INSERT INTO ${kinds} (installation_id, slack_user_id, kind, seen_at)
            SELECT install.id, person->>'id', person->>'kind', ${at}::timestamptz
            FROM install, span, jsonb_array_elements(${listed}::jsonb) person
            WHERE span.fresh
            ON CONFLICT (installation_id, slack_user_id) DO UPDATE
              SET kind = EXCLUDED.kind, seen_at = EXCLUDED.seen_at
              WHERE ${kinds.seenAt} < EXCLUDED.seen_at
            RETURNING 1
          ),
          kept AS (
            INSERT INTO ${reads} (installation_id, read_at)
            SELECT install.id, ${at}::timestamptz FROM install, span
            WHERE span.fresh
            ON CONFLICT (installation_id) DO UPDATE
              SET read_at = greatest(${reads.readAt}, EXCLUDED.read_at)
            RETURNING installation_id
          )
          SELECT span.fresh, EXISTS (SELECT 1 FROM kept) AS kept FROM span`),
      );
      if (!result) throw new Error("rememberRead returned no row");
      return result.kept ? "kept" : result.fresh ? "overtaken" : "stale";
    },

    async applyChange(input) {
      // Only an install read whole keeps kinds: elsewhere the next whole
      // read tells everyone at once.
      await db.execute(sql`
        INSERT INTO ${kinds} (installation_id, slack_user_id, kind, seen_at)
        SELECT installation_id, ${input.slackUserId}, ${input.kind},
          ${input.seenAt.toISOString()}::timestamptz
        FROM ${reads} WHERE installation_id = ${input.installationId}
        ON CONFLICT (installation_id, slack_user_id) DO UPDATE
          SET kind = EXCLUDED.kind, seen_at = EXCLUDED.seen_at
          WHERE ${kinds.seenAt} < EXCLUDED.seen_at`);
    },
  };
}

/** Drops an install's people, inside the transaction that revokes it. */
export async function forgetInstallationPeople(
  tx: Database,
  installationId: string,
): Promise<void> {
  await tx.delete(kinds).where(eq(kinds.installationId, installationId));
  await tx.delete(reads).where(eq(reads.installationId, installationId));
}
