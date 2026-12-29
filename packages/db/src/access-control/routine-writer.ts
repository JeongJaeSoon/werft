import type {
  RequesterAuth,
  RoutineHold,
  SlackUserKind,
} from "@werft-ai/contracts";
import { linkedKindOf, SessionServiceError } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { UUID } from "../control-shared.ts";
import { readEach, rowsOfEach } from "../one-read.ts";
import type { Database } from "../queries.ts";
import type { PersonKind } from "../schema-shared.ts";
import { rowsOf } from "../statement-rows.ts";
import { findLiveRole } from "./identity-reader.ts";
import { outsideKindOfUser } from "./linked-slack-accounts.ts";
import {
  createPostgresSlackGuestSetting,
  guestsWereOn,
} from "./workspace-settings.ts";

type Writer = {
  workspace_id: string;
  instructions: string;
  by_user_id: string | null;
  by_kind: PersonKind | null;
  created_by_user_id: string | null;
  /** The guest setting was written once: turned on, then maybe off. */
  guests_were_on: boolean;
};

const writerOf = readEach(
  async (db, asked: [routineId: string][]): Promise<(Writer | undefined)[]> => {
    const rows = rowsOf<Writer & { id: string }>(
      await db.execute(sql`
        SELECT r.id, r.workspace_id, r.instructions,
          r.instructions_by_user_id AS by_user_id,
          r.instructions_by_kind AS by_kind, r.created_by_user_id,
          ${guestsWereOn} AS guests_were_on
        FROM routines r JOIN workspaces w ON w.id = r.workspace_id
        WHERE r.id = ANY(${sql.param(asked.flat())}::uuid[])`),
    );
    return asked.map(([id]) => rows.find((row) => row.id === id.toLowerCase()));
  },
);

/** What Slack last said of each account the person linked, taken off or not. */
const kindsLinked = readEach(
  async (db, asked: [workspaceId: string, userId: string][]) =>
    (
      await rowsOfEach<{ kind: SlackUserKind }>(
        db,
        {
          workspace_id: ["uuid", asked.map(([workspace]) => workspace)],
          user_id: ["uuid", asked.map(([, user]) => user)],
        },
        sql`SELECT DISTINCT ON (la.external_tenant, la.external_user_id) k.kind
          FROM linked_accounts la
          JOIN slack_installations i ON i.workspace_id = la.workspace_id
            AND i.team_id = la.external_tenant
          JOIN slack_people_kinds k ON k.installation_id = i.id
            AND k.slack_user_id = la.external_user_id
          WHERE la.workspace_id = asked.workspace_id
            AND la.user_id = asked.user_id AND la.provider = 'slack'
          ORDER BY la.external_tenant, la.external_user_id, k.seen_at DESC,
            (k.kind = 'member')`,
      )
    ).map((rows) => rows.map(({ kind }) => kind)),
);

/**
 * What whoever last wrote a routine's instructions is to the workspace: what
 * was kept then, or a guest or another organization's person when they are one
 * now. A member's instructions stay a member's after they leave. The
 * instructions come from the same read, for a caller that holds a copy.
 */
async function writerKindOf(
  db: Database,
  routineId: string,
): Promise<{ workspaceId: string; instructions: string; kind: PersonKind }> {
  const row = await writerOf(db, routineId);
  if (row === undefined) throw new Error("routine writer: routine lost");
  const { workspace_id: workspaceId, instructions } = row;
  const as = (kind: PersonKind) => ({ workspaceId, instructions, kind });
  if (row.by_kind === null) return as(await unkeptKindOf(db, row));
  if (row.by_kind !== "member") return as(row.by_kind);
  const held = await outsideKindOfUser(db, workspaceId, row.by_user_id);
  return as(held === "guest" || held === "external" ? held : "member");
}

/**
 * The same where no kind was kept, by whoever first made the routine. A maker
 * still here is what their accounts say now. One who left is what Slack last
 * said of them, and with nothing said a member only where no guest could have
 * made it.
 */
async function unkeptKindOf(
  db: Database,
  routine: Pick<
    Writer,
    "workspace_id" | "created_by_user_id" | "guests_were_on"
  >,
): Promise<PersonKind> {
  const userId = routine.created_by_user_id;
  const held = await outsideKindOfUser(db, routine.workspace_id, userId);
  if (held === "guest" || held === "external") return held;
  if (
    userId !== null &&
    (await findLiveRole(db, userId, routine.workspace_id)) !== null
  ) {
    return held === null ? "member" : "unknown";
  }
  // Links taken off too: leaving takes a person's off.
  const told =
    userId === null ? [] : await kindsLinked(db, routine.workspace_id, userId);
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
 * turn's requester. `given` is the instructions the run carries: when the
 * routine has others by now they are not that writer's, so the turn is refused
 * for the next pass to take with the ones there are.
 */
export async function routineRequesterAuth(
  db: Database,
  routineId: string,
  given?: string,
): Promise<RequesterAuth> {
  const { kind, instructions } = await writerKindOf(db, routineId);
  if (given !== undefined && given !== instructions) {
    throw new SessionServiceError(
      "BACKEND_UNAVAILABLE",
      "The routine's instructions were saved while its run was starting",
      undefined,
      null,
      "routine_instructions_moved",
    );
  }
  return {
    method: "routine",
    ...(kind === "unknown" ? {} : { slack_user_kind: kind }),
  };
}

/**
 * Whose word a routine's turn is when it kept no kind: whoever made the
 * routine, since a save that came after the turn is not what it was given.
 * One whose routine is gone is as a maker nothing is known of.
 */
export async function unkeptRoutineTurnKind(
  db: Database,
  workspaceId: string,
  routineId: string | null,
): Promise<PersonKind> {
  const [row] = rowsOf<Parameters<typeof unkeptKindOf>[1]>(
    await db.execute(sql`
      SELECT w.id AS workspace_id, r.created_by_user_id,
        ${guestsWereOn} AS guests_were_on
      FROM workspaces w LEFT JOIN routines r ON r.workspace_id = w.id
        AND r.id = ${UUID.test(routineId ?? "") ? routineId : null}::uuid
      WHERE w.id = ${workspaceId}::uuid`),
  );
  return row === undefined ? "unknown" : unkeptKindOf(db, row);
}
