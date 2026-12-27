import {
  SLACK_PEOPLE_KINDS_MAX_AGE_MS,
  type SlackUserKind,
} from "@werft-ai/contracts";
import type { SurfacePeopleKindStore } from "@werft-ai/platform";
import { eq, sql } from "drizzle-orm";
import { linkSpeaks } from "../access-control/index.ts";
import { hastenLinesIn } from "../handoffs/index.ts";
import type { Database } from "../queries.ts";
import { linkedAccounts, slackInstallations } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { slackPeopleKinds, slackPeopleReads } from "./schema-slack-people.ts";

const MAX_AGE = sql`make_interval(secs => ${SLACK_PEOPLE_KINDS_MAX_AGE_MS / 1000})`;
const kinds = slackPeopleKinds;
const reads = slackPeopleReads;

// Slack tells an event's time in whole seconds, so two words within a second
// of each other may be in either order: there a guest or external wins, the
// kind that keeps a channel closed.
const NEWER_WORD = sql`CASE
  WHEN (${kinds.kind} = 'member') = (EXCLUDED.kind = 'member')
    THEN ${kinds.seenAt} < EXCLUDED.seen_at
  WHEN EXCLUDED.kind = 'member'
    THEN ${kinds.seenAt} + interval '1 second' < EXCLUDED.seen_at
  ELSE EXCLUDED.seen_at + interval '1 second' >= ${kinds.seenAt}
END`;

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
              WHERE ${NEWER_WORD}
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
      // Kept before any whole read too, so a read already running when the
      // event came, which began earlier, does not undo it. Ordered behind a
      // revoke as `rememberRead` is.
      const at = input.seenAt.toISOString();
      await db.transaction(async (tx) => {
        // `was` is the row as the statement found it, not as `put` left it.
        const [change] = rowsOf<{ left: boolean }>(
          await tx.execute(sql`
            WITH install AS (
              SELECT id FROM ${slackInstallations}
              WHERE id = ${input.installationId}
                AND status = 'verified'
                AND verified_at < ${at}::timestamptz
              FOR SHARE
            ),
            put AS (
              INSERT INTO ${kinds} (installation_id, slack_user_id, kind, seen_at)
              SELECT install.id, ${input.slackUserId}, ${input.kind},
                ${at}::timestamptz
              FROM install
              ON CONFLICT (installation_id, slack_user_id) DO UPDATE
                SET kind = EXCLUDED.kind, seen_at = EXCLUDED.seen_at
                WHERE ${NEWER_WORD}
              RETURNING kind
            )
            SELECT EXISTS (
              SELECT 1 FROM put, ${kinds} was
              WHERE was.installation_id = ${input.installationId}
                AND was.slack_user_id = ${input.slackUserId}
                AND was.kind = 'member' AND put.kind <> 'member') AS left`),
        );
        // They stay in their channels, and Slack does not say which.
        if (change?.left) await hastenLinesIn(tx, input.installationId);
      });
    },
  };
}

/**
 * Drops an install's people, inside the transaction that revokes it. A guest
 * or one of another organization whose link still says what someone is
 * (`linkSpeaks`), taken off or not, is kept: with the app gone no one could
 * tell it again, and the person would read as a member. Those kept of the
 * team's installs revoked before go too once their link no longer speaks,
 * while what says so is still here.
 */
export async function forgetInstallationPeople(
  tx: Database,
  installationId: string,
): Promise<void> {
  await tx.delete(kinds).where(
    sql`${kinds.installationId} IN (
        SELECT past.id FROM ${slackInstallations} i
        JOIN ${slackInstallations} past ON past.workspace_id = i.workspace_id
          AND past.team_id = i.team_id
        WHERE i.id = ${installationId}
          AND (past.id = i.id OR past.status = 'revoked'))
      AND NOT (${kinds.kind} <> 'member' AND EXISTS (
        SELECT 1 FROM ${linkedAccounts} la
        JOIN ${slackInstallations} i ON i.workspace_id = la.workspace_id
          AND i.team_id = la.external_tenant
        WHERE i.id = ${installationId} AND la.provider = 'slack'
          AND la.external_user_id = ${kinds}.slack_user_id
          AND ${linkSpeaks}))`,
  );
  await tx.delete(reads).where(eq(reads.installationId, installationId));
}
