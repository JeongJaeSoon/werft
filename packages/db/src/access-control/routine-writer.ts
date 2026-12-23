import type {
  RequesterAuth,
  RoutineHold,
  SlackUserKind,
} from "@werft-ai/contracts";
import { linkedKindOf } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import type { PersonKind } from "../schema-shared.ts";
import { rowsOf } from "../statement-rows.ts";
import { findLiveRole } from "./identity-reader.ts";
import { heldRequesterKind } from "./linked-slack-accounts.ts";
import { createPostgresSlackGuestSetting } from "./workspace-settings.ts";

type Writer = {
  workspace_id: string;
  by_user_id: string | null;
  by_kind: PersonKind | null;
  created_by_user_id: string | null;
  /** The guest setting was written once: turned on, then maybe off. */
  guests_were_on: boolean;
};

/**
 * What whoever last wrote a routine's instructions is to the workspace: what
 * was kept then, or a guest or another organization's person when they are one
 * now. A member's instructions stay a member's after they leave.
 */
async function writerKindOf(
  db: Database,
  routineId: string,
): Promise<{ workspaceId: string; kind: PersonKind }> {
  const [row] = rowsOf<Writer>(
    await db.execute(sql`
      SELECT r.workspace_id, r.instructions_by_user_id AS by_user_id,
        r.instructions_by_kind AS by_kind, r.created_by_user_id,
        w.settings ? 'slack_guest_enabled' AS guests_were_on
      FROM routines r JOIN workspaces w ON w.id = r.workspace_id
      WHERE r.id = ${routineId}::uuid`),
  );
  if (row === undefined) throw new Error("routine writer: routine lost");
  const workspaceId = row.workspace_id;
  const as = (kind: PersonKind) => ({ workspaceId, kind });
  if (row.by_kind !== null && row.by_kind !== "member") return as(row.by_kind);
  const userId = row.by_kind === null ? row.created_by_user_id : row.by_user_id;
  const held = await heldRequesterKind(db, workspaceId, {
    kind: "user",
    id: userId,
  });
  if (held === "guest" || held === "external") return as(held);
  if (row.by_kind === "member") return as("member");
  return as(await unkeptKindOf(db, row, userId, held !== null));
}

/**
 * The same for a routine from before the kind was kept. A maker still here is
 * what their accounts say now. One who left is what Slack last said of them,
 * and with nothing said a member only where no guest could have made it.
 */
async function unkeptKindOf(
  db: Database,
  routine: Writer,
  userId: string | null,
  held: boolean,
): Promise<PersonKind> {
  if (
    userId !== null &&
    (await findLiveRole(db, userId, routine.workspace_id)) !== null
  ) {
    return held ? "unknown" : "member";
  }
  // Links taken off too: leaving takes a person's off.
  const told =
    userId === null
      ? []
      : rowsOf<{ kind: SlackUserKind }>(
          await db.execute(sql`
            SELECT DISTINCT ON (la.external_tenant, la.external_user_id) k.kind
            FROM linked_accounts la
            JOIN slack_installations i ON i.workspace_id = la.workspace_id
              AND i.team_id = la.external_tenant
            JOIN slack_people_kinds k ON k.installation_id = i.id
              AND k.slack_user_id = la.external_user_id
            WHERE la.workspace_id = ${routine.workspace_id}::uuid
              AND la.user_id = ${userId}::uuid AND la.provider = 'slack'
            ORDER BY la.external_tenant, la.external_user_id, k.seen_at DESC,
              (k.kind = 'member')`),
        ).map(({ kind }) => kind);
  if (told.length > 0) {
    if (linkedKindOf(told) === "guest") return "guest";
    return told.every((kind) => kind === "member") ? "member" : "external";
  }
  return routine.guests_were_on ? "unknown" : "member";
}

/** RoutineStore.holdOf. */
export async function routineHoldOf(
  db: Database,
  routineId: string,
): Promise<RoutineHold | null> {
  const { workspaceId, kind } = await writerKindOf(db, routineId);
  if (
    kind === "member" ||
    (await createPostgresSlackGuestSetting(db).enabled(workspaceId))
  ) {
    return null;
  }
  return kind === "guest" ? "guest_instructions" : "writer_unconfirmed";
}

/**
 * What a run's turn keeps of its instructions' writer, for every reader of a
 * turn's requester; null for a member's, as a run came in on no credential.
 */
export async function routineRequesterAuth(
  db: Database,
  routineId: string,
): Promise<RequesterAuth | null> {
  const { kind } = await writerKindOf(db, routineId);
  if (kind === "member") return null;
  return {
    method: "routine",
    ...(kind === "unknown" ? {} : { slack_user_kind: kind }),
  };
}
