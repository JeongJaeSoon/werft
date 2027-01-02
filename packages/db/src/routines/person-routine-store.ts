import type {
  PersonRoutinePausedReason,
  PersonRoutineRunReason,
  PersonRoutineState,
  ReceiptOperation,
  RequesterAuth,
  RoutineSchedule,
  RoutineTimeZone,
  SessionId,
  TurnStatus,
  UserId,
} from "@werft-ai/contracts";
import {
  nextFailStreak,
  type PersonRoutineChange,
  type PersonRoutineRecord,
  type PersonRoutineRunRecord,
  type PersonRoutineStore,
  type RoutineAudit,
  type RoutinePerson,
  type RoutineRunResult,
  type RoutineRunState,
  RoutineTransitionRefusedError,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { requesterAuthOf } from "../access-control/index.ts";
import {
  findIdempotent,
  lockIdempotencyScope,
  UUID,
} from "../control-shared.ts";
import type { Database } from "../queries.ts";
import {
  insertIdempotencyKey,
  personRoutineAnswerNotSaved,
  personRoutineBudgetRefused,
  personRoutineTurnStatuses,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";
import type { StoredPersonRoutineState } from "./schema-person-routines.ts";

type Instant = Date | string;

type RoutineRow = {
  id: string;
  workspace_id: string;
  agent_id: string;
  user_id: UserId;
  name: string;
  instructions: string;
  asked_on: RequesterAuth | null;
  replaces_id: string | null;
  revision: number;
  schedule: RoutineSchedule;
  time_zone: RoutineTimeZone;
  state: StoredPersonRoutineState;
  paused_reason: PersonRoutinePausedReason | null;
  next_run_at: Instant | null;
  consecutive_misses: number;
  created_at: Instant;
};

type RunRow = {
  id: string;
  routine_id: string;
  scheduled_at: Instant;
  state: RoutineRunState;
  reason: PersonRoutineRunReason | null;
  missed_count: number;
  session_id: SessionId | null;
  ended_at: Instant | null;
};

const ms = (at: Instant) => new Date(at).getTime();
const msOrNull = (at: Instant | null) => (at === null ? null : ms(at));
const instant = (at: number | null) =>
  at === null ? null : new Date(at).toISOString();

const routineOf = (row: RoutineRow): PersonRoutineRecord => ({
  id: row.id,
  workspaceId: row.workspace_id,
  agentId: row.agent_id,
  userId: row.user_id,
  name: row.name,
  instructions: row.instructions,
  schedule: row.schedule,
  timeZone: row.time_zone,
  // Every read leaves a deleted one out, but a run still open of one, which
  // ends as an ended one's does.
  state: row.state === "deleted" ? "ended" : row.state,
  pausedReason: row.paused_reason,
  nextRunAt: msOrNull(row.next_run_at),
  consecutiveMisses: row.consecutive_misses,
  replacesId: row.replaces_id,
  revision: row.revision,
  createdAt: ms(row.created_at),
});

const runOf = (row: RunRow): PersonRoutineRunRecord => ({
  id: row.id,
  routineId: row.routine_id,
  scheduledAt: ms(row.scheduled_at),
  state: row.state,
  reason: row.reason,
  missedCount: row.missed_count,
  sessionId: row.session_id,
  endedAt: msOrNull(row.ended_at),
});

/** The person's own, not deleted: what every read and change of one asks. */
const ownOf = (
  person: RoutinePerson,
) => sql`workspace_id = ${person.workspaceId}::uuid
  AND agent_id = ${person.agentId}::uuid AND user_id = ${person.userId}::uuid
  AND state <> 'deleted'`;

/** The person's own routine, held; null for another's, as for none. */
async function heldOf(
  tx: Database,
  person: RoutinePerson,
  routineId: string,
): Promise<RoutineRow | null> {
  if (!UUID.test(routineId)) return null;
  const [row] = rowsOf<RoutineRow>(
    await tx.execute(sql`
      SELECT * FROM person_routines
      WHERE id = ${routineId}::uuid AND ${ownOf(person)}
      FOR UPDATE`),
  );
  return row ?? null;
}

async function set(
  tx: Database,
  routineId: string,
  values: SQL,
): Promise<PersonRoutineRecord> {
  const [row] = rowsOf<RoutineRow>(
    await tx.execute(sql`
      UPDATE person_routines SET ${values}
      WHERE id = ${routineId}::uuid RETURNING *`),
  );
  if (row === undefined) throw new Error("person routine store: held row lost");
  return routineOf(row);
}

const deletedSet = sql`state = 'deleted', deleted_at = now(), name = '',
  came_of = NULL,
  instructions = '', asked_on = NULL, paused_reason = NULL, next_run_at = NULL`;

/** The login or Slack account the person is asking on; null for any other. */
async function askedOnOf(
  tx: Database,
  person: RoutinePerson,
  { principal: { actor } }: RoutineAudit,
): Promise<RequesterAuth | null> {
  if (actor === undefined || actor.userId !== person.userId) return null;
  const auth = await requesterAuthOf(tx, actor, {
    userId: actor.userId,
    apiKeyId: actor.apiKeyId ?? null,
    role: null,
    keyAgentId: null,
    slackBotUserId: null,
    routineId: null,
  });
  return auth?.method === "web_session" || auth?.method === "slack_link"
    ? auth
    : null;
}

/** The receipt says which routine and what was done, never a word of it. */
async function changed(
  tx: Database,
  routine: PersonRoutineRecord,
  operation: ReceiptOperation,
  audit: RoutineAudit,
): Promise<PersonRoutineChange> {
  const receiptId = await writeSucceededReceipt(tx, audit.principal, {
    id: audit.receiptId,
    operation,
    resource: { kind: "person_routine", id: routine.id },
    workspaceId: routine.workspaceId,
    result: {},
  });
  return { routine, receiptId };
}

/**
 * Counts one more result under the routine's lock: a one-time routine with no
 * time left is ended, and any other that is on is paused once enough in a row
 * did not go through.
 */
async function recordResult(
  tx: Database,
  routineId: string,
  result: RoutineRunResult,
): Promise<void> {
  const [held] = rowsOf<RoutineRow>(
    await tx.execute(sql`
      SELECT * FROM person_routines WHERE id = ${routineId}::uuid FOR UPDATE`),
  );
  if (held === undefined) throw new Error("person routine store: routine lost");
  const { streak, stop } = nextFailStreak(held.consecutive_misses, result);
  const over =
    held.schedule.kind === "once" &&
    held.next_run_at === null &&
    (held.state === "on" || held.state === "paused");
  await set(
    tx,
    routineId,
    sql`consecutive_misses = ${streak}${
      over
        ? sql`, state = 'ended', paused_reason = NULL`
        : stop && held.state === "on"
          ? sql`, state = 'paused', paused_reason = 'misses'`
          : sql``
    }`,
  );
}

/** How `came_of` names the turn of a session that wrote a draft. */
export const draftedIn = (sessionId: string, turn: number) =>
  `session:${sessionId}:${turn}`;

/**
 * Has each draft of the person the message is from, who had it in their talk
 * with the assistant, go with it too when it came of it: `behind` says by
 * which messages a session's turn was asked, as known by now.
 */
export async function placeDraftsOf(
  tx: Database,
  inputId: string,
  behind: (sessionId: string, turn: number) => Promise<readonly string[]>,
): Promise<void> {
  const drafts = rowsOf<{ id: string; came_of: string[] }>(
    await tx.execute(sql`
      SELECT r.id, r.came_of FROM person_routines r
      WHERE r.state = 'draft' AND r.came_of IS NOT NULL
        AND (r.agent_id, r.user_id) IN (
          SELECT i.agent_id, c.person_user_id FROM conversation_inputs i
          JOIN conversation_topics tp ON tp.id = i.topic_id
          JOIN conversations c ON c.id = tp.conversation_id
          WHERE i.id = ${inputId}::uuid)
      ORDER BY r.id FOR UPDATE`),
  );
  for (const { id, came_of: cameOf } of drafts) {
    const places = new Set(cameOf);
    for (const one of cameOf) {
      const [kind, sessionId = "", turn] = one.split(":");
      if (kind !== "session") continue;
      for (const place of await behind(sessionId, Number(turn))) {
        places.add(place);
      }
    }
    if (places.size === new Set(cameOf).size) continue;
    await tx.execute(sql`
      UPDATE person_routines SET came_of = ARRAY(
        SELECT jsonb_array_elements_text(${JSON.stringify([...places])}::jsonb))
      WHERE id = ${id}::uuid`);
  }
}

/** SQL: a draft waits that goes with the message once it is deleted. */
export const draftCameOf = (mark: {
  workspaceId: SQL;
  teamId: SQL;
  channelId: SQL;
  ts: SQL;
}): SQL => sql`EXISTS (
  SELECT 1 FROM person_routines pr
  WHERE pr.workspace_id = ${mark.workspaceId} AND pr.state = 'draft'
    AND pr.came_of @> ARRAY[${mark.teamId} || '/' || ${mark.channelId}
      || '/' || ${mark.ts}])`;

/**
 * Deletes the drafts that came of the message, but for those their person
 * saved. Answers whose they were, each once.
 */
export const deleteDraftsOf = (
  tx: Database,
  workspaceId: string,
  place: string,
) => deleteDrafts(tx, workspaceId, sql`came_of @> ARRAY[${place}::text]`);

/** As `deleteDraftsOf`, of the messages in the topics and of the sessions. */
export const deleteDraftsOfTopics = (
  tx: Database,
  workspaceId: string,
  topics: SQL,
  sessionIds: readonly string[],
) =>
  deleteDrafts(
    tx,
    workspaceId,
    sql`EXISTS (
      SELECT 1 FROM unnest(came_of) AS o(source)
      WHERE (split_part(o.source, ':', 1) = 'session'
          AND split_part(o.source, ':', 2)
            = ANY(${`{${sessionIds.join(",")}}`}::text[]))
        OR o.source IN (
          SELECT i.slack_team_id || '/' || i.slack_channel_id || '/' || i.slack_ts
          FROM conversation_inputs i WHERE i.topic_id IN (${topics})))`,
  );

async function deleteDrafts(
  tx: Database,
  workspaceId: string,
  of: SQL,
): Promise<RoutinePerson[]> {
  const people = rowsOf<Pick<RoutineRow, "agent_id" | "user_id">>(
    await tx.execute(sql`
      WITH gone AS (
        UPDATE person_routines SET ${deletedSet}
        WHERE workspace_id = ${workspaceId}::uuid AND state = 'draft'
          AND ${of}
        RETURNING agent_id, user_id)
      SELECT DISTINCT agent_id, user_id FROM gone ORDER BY 1, 2`),
  );
  return people.map((row) => ({
    workspaceId,
    agentId: row.agent_id,
    userId: row.user_id,
  }));
}

/** `cameOf`: the messages the turn that writes through it came of. */
export function createPostgresPersonRoutineStore(
  db: Database,
  cameOf: readonly string[] = [],
): PersonRoutineStore {
  const thisTurns = sql`ARRAY(
    SELECT jsonb_array_elements_text(${JSON.stringify(cameOf)}::jsonb))`;
  const read = async (person: RoutinePerson, only: SQL) =>
    rowsOf<
      RoutineRow & { last_run: RunRow | null; answer_not_saved: boolean | null }
    >(
      await db.execute(sql`
        SELECT r.*, last.run AS last_run, last.answer_not_saved
        FROM (SELECT * FROM person_routines WHERE ${ownOf(person)} ${only}) r
        LEFT JOIN LATERAL (
          SELECT row_to_json(u.*) AS run, u.state = 'ended'
            AND ${personRoutineAnswerNotSaved(sql`u.session_id`)}
            AS answer_not_saved
          FROM person_routine_runs u
          WHERE u.routine_id = r.id
          ORDER BY u.scheduled_at DESC LIMIT 1) last ON true
        ORDER BY r.created_at DESC, r.id DESC`),
    ).map((row) => ({
      routine: routineOf(row),
      lastRun: row.last_run && {
        ...runOf(row.last_run),
        answerNotSaved: row.answer_not_saved === true,
      },
    }));

  const insert = async (
    tx: Database,
    person: RoutinePerson,
    input: Parameters<PersonRoutineStore["draft"]>[1],
    as: {
      state: SQL;
      askedOn: RequesterAuth | null;
      nextRunAt: number | null;
      cameOf: SQL;
    },
  ) => {
    const [row] = rowsOf<RoutineRow>(
      await tx.execute(sql`
        INSERT INTO person_routines (id, workspace_id, agent_id, user_id, name,
          instructions, asked_on, replaces_id, schedule, time_zone, state,
          next_run_at, came_of)
        VALUES (${input.id}::uuid, ${person.workspaceId}::uuid,
          ${person.agentId}::uuid, ${person.userId}::uuid, ${input.name},
          ${input.instructions},
          ${as.askedOn === null ? null : JSON.stringify(as.askedOn)}::jsonb,
          ${input.replacesId}::uuid, ${JSON.stringify(input.schedule)}::jsonb,
          ${input.timeZone}, ${as.state}, ${instant(as.nextRunAt)}::timestamptz,
          ${as.cameOf})
        ON CONFLICT (id) DO NOTHING
        RETURNING *`),
    );
    return row === undefined ? null : routineOf(row);
  };

  /** One change of a routine the person holds; `state`: those it may be in. */
  const change = (
    person: RoutinePerson,
    routineId: string,
    from: readonly PersonRoutineState[],
    make: (tx: Database, held: RoutineRow) => Promise<PersonRoutineChange>,
  ): Promise<PersonRoutineChange> =>
    db.transaction(async (tx) => {
      const held = await heldOf(tx, person, routineId);
      if (held === null) return { refused: "not_found" };
      const { state } = held;
      return state !== "deleted" && from.includes(state)
        ? make(tx, held)
        : { refused: "state" };
    });

  const wordsSet = (
    words: Pick<
      PersonRoutineRecord,
      "name" | "instructions" | "schedule" | "timeZone"
    >,
  ) => sql`name = ${words.name}, instructions = ${words.instructions},
    schedule = ${JSON.stringify(words.schedule)}::jsonb,
    time_zone = ${words.timeZone}, revision = revision + 1`;

  return {
    ofPerson: (person) => read(person, sql``),

    async find(person, routineId) {
      if (!UUID.test(routineId)) return null;
      const [found] = await read(person, sql`AND id = ${routineId}::uuid`);
      return found ?? null;
    },

    create: (person, input, audit) =>
      db.transaction(async (tx) => {
        const { payloadHash, receiptId } = audit;
        const scope = {
          principal: person.workspaceId,
          operation: "create_routine",
          resource: person.userId,
          key: audit.idempotencyKey,
          actor: null,
          requestId: null,
        } as const;
        await lockIdempotencyScope(tx, scope);
        const sent = await findIdempotent(tx, scope);
        if (sent !== undefined && sent.payloadHash !== payloadHash) {
          return { refused: "key_reused" };
        }
        if (sent === undefined) {
          const askedOn = await askedOnOf(tx, person, audit);
          if (askedOn === null) return { refused: "not_in_person" };
          const made = await insert(
            tx,
            person,
            { ...input, replacesId: null },
            {
              state: sql`'on'`,
              askedOn,
              nextRunAt: input.nextRunAt,
              cameOf: sql`NULL`,
            },
          );
          if (made !== null) {
            const change = await changed(tx, made, scope.operation, audit);
            await insertIdempotencyKey(tx, {
              ...scope,
              payloadHash,
              receiptId,
            });
            return change;
          }
        }
        // The body a key came with names the routine, so its id finds it.
        const held = await heldOf(tx, person, input.id);
        return held === null
          ? { refused: "not_found" }
          : { routine: routineOf(held), receiptId: sent?.receiptId ?? null };
      }),

    draft: (person, input) =>
      db.transaction(async (tx) => {
        const made = await insert(tx, person, input, {
          state: sql`'draft'`,
          askedOn: null,
          nextRunAt: null,
          cameOf: sql`${thisTurns} || coalesce((SELECT came_of
            FROM person_routines WHERE id = ${input.overId ?? null}::uuid
              AND ${ownOf(person)}), '{}')`,
        });
        if (made !== null) return made;
        const held = await heldOf(tx, person, input.id);
        if (held === null) {
          throw new Error("person routine store: the id is another's");
        }
        return routineOf(held);
      }),

    start: (person, routineId, from, audit) =>
      change(
        person,
        routineId,
        ["draft", "on", "paused"],
        async (tx, shown) => {
          if (shown.revision !== from.revision) return { refused: "moved" };
          if (shown.state === "on") {
            return { routine: routineOf(shown), receiptId: null };
          }
          const askedOn = await askedOnOf(tx, person, audit);
          if (askedOn === null) return { refused: "not_in_person" };
          const on = sql`state = 'on', paused_reason = NULL,
            consecutive_misses = 0, replaces_id = NULL,
            asked_on = ${JSON.stringify(askedOn)}::jsonb,
            next_run_at = ${instant(from.nextRunAt)}::timestamptz`;
          const replaced =
            shown.replaces_id === null
              ? null
              : await heldOf(tx, person, shown.replaces_id);
          if (replaced === null) {
            const operation =
              shown.state === "draft" ? "create_routine" : "resume_routine";
            const routine = await set(tx, routineId, on);
            return changed(tx, routine, operation, audit);
          }
          // The routine keeps its id and its runs, and takes the draft's words.
          const { instructions, name, schedule } = shown;
          const words = { name, instructions, schedule };
          const routine = await set(
            tx,
            replaced.id,
            sql`${wordsSet({ ...words, timeZone: shown.time_zone })}, ${on}`,
          );
          await set(tx, routineId, deletedSet);
          return changed(tx, routine, "edit_routine", audit);
        },
      ),

    save: (person, routineId, save, audit) =>
      change(person, routineId, ["draft", "on", "paused"], async (tx, held) => {
        if (held.revision !== save.revision) return { refused: "moved" };
        const askedOn = await askedOnOf(tx, person, audit);
        if (askedOn === null) return { refused: "not_in_person" };
        const words = wordsSet(save);
        // A draft its person edited still waits for them to start it.
        if (held.state === "draft") {
          const same = sql`(name, instructions, schedule, time_zone)
            = (${save.name}, ${save.instructions},
              ${JSON.stringify(save.schedule)}::jsonb, ${save.timeZone})`;
          const routine = await set(
            tx,
            routineId,
            sql`${words}, came_of = CASE WHEN ${same} THEN came_of END`,
          );
          return { routine, receiptId: null };
        }
        const routine = await set(
          tx,
          routineId,
          sql`${words}, asked_on = ${JSON.stringify(askedOn)}::jsonb,
            next_run_at = ${instant(save.nextRunAt)}::timestamptz`,
        );
        return changed(tx, routine, "edit_routine", audit);
      }),

    reschedule: (person, routineId, times, audit) =>
      change(person, routineId, ["draft", "on", "paused"], async (tx, held) => {
        const draft = held.state === "draft";
        const routine = await set(
          tx,
          routineId,
          sql`schedule = ${JSON.stringify(times.schedule)}::jsonb,
            time_zone = ${times.timeZone}, revision = revision + 1,
            came_of = CASE WHEN came_of IS NOT NULL
              THEN came_of || ${thisTurns} END,
            next_run_at = ${instant(draft ? null : times.nextRunAt)}::timestamptz`,
        );
        return draft
          ? { routine, receiptId: null }
          : changed(tx, routine, "edit_routine", audit);
      }),

    pause: (person, routineId, audit) =>
      change(person, routineId, ["on", "paused"], async (tx, held) =>
        held.state === "paused"
          ? { routine: routineOf(held), receiptId: null }
          : changed(
              tx,
              await set(
                tx,
                routineId,
                sql`state = 'paused', paused_reason = 'person'`,
              ),
              "pause_routine",
              audit,
            ),
      ),

    remove: (person, routineId, audit) =>
      change(
        person,
        routineId,
        ["draft", "on", "paused", "ended"],
        async (tx, held) => {
          await tx.execute(sql`
            UPDATE person_routines SET ${deletedSet}
            WHERE replaces_id = ${routineId}::uuid AND state = 'draft'`);
          const routine = await set(tx, routineId, deletedSet);
          return held.state === "draft"
            ? { routine, receiptId: null }
            : changed(tx, routine, "delete_routine", audit);
        },
      ),

    async due(limit) {
      return rowsOf<
        Pick<RoutineRow, "id" | "workspace_id" | "agent_id" | "user_id">
      >(
        await db.execute(sql`
          SELECT id, workspace_id, agent_id, user_id FROM person_routines
          WHERE state = 'on' AND next_run_at <= now()
          ORDER BY next_run_at, id
          LIMIT ${limit}`),
      ).map((row) => ({
        id: row.id,
        workspaceId: row.workspace_id,
        agentId: row.agent_id,
        userId: row.user_id,
      }));
    },

    claim: (routineId, decide) =>
      db.transaction(async (tx) => {
        const [held] = rowsOf<
          RoutineRow & { db_now: Instant; previous_run_open: boolean }
        >(
          await tx.execute(sql`
            SELECT r.*, now() AS db_now, EXISTS (
              SELECT 1 FROM person_routine_runs o
              WHERE o.routine_id = r.id AND o.state = 'open')
              AS previous_run_open
            FROM person_routines r
            WHERE r.id = ${routineId}::uuid AND r.state = 'on'
              AND r.next_run_at <= now()
            FOR UPDATE OF r SKIP LOCKED`),
        );
        if (held === undefined) return null;
        const { start, skipped, nextRunAt } = decide({
          routine: routineOf(held),
          nowMs: ms(held.db_now),
          previousRunOpen: held.previous_run_open,
        });
        let run: PersonRoutineRunRecord | null = null;
        if (start !== null || skipped !== null) {
          const [inserted] = rowsOf<RunRow>(
            await tx.execute(sql`
              INSERT INTO person_routine_runs (id, routine_id, scheduled_at,
                state, reason, missed_count, ended_at)
              VALUES (gen_random_uuid(), ${routineId}::uuid, ${
                skipped === null
                  ? sql`${instant(start)}::timestamptz, 'open', NULL, 0, NULL`
                  : sql`${instant(skipped.at)}::timestamptz, 'skipped',
                      ${skipped.reason},
                      ${skipped.reason === "server_down" ? skipped.count : 0},
                      now()`
              })
              ON CONFLICT (routine_id, scheduled_at) DO NOTHING
              RETURNING *`),
          );
          run = inserted === undefined ? null : runOf(inserted);
        }
        await set(
          tx,
          routineId,
          sql`next_run_at = ${instant(nextRunAt)}::timestamptz`,
        );
        if (run?.state === "skipped" && run.reason !== null) {
          await recordResult(tx, routineId, run.reason);
        }
        return { run };
      }),

    async pauseUnable(routineId) {
      await db.execute(sql`
        UPDATE person_routines SET state = 'paused', paused_reason = 'unable'
        WHERE id = ${routineId}::uuid AND state = 'on'`);
    },

    async openRuns(limit, after) {
      const later =
        after === undefined
          ? sql``
          : sql`AND (u.scheduled_at, u.id) >
              (${instant(after.scheduledAt)}::timestamptz, ${after.id}::uuid)`;
      return rowsOf<RunRow & { routine: RoutineRow; turns: TurnStatus[] }>(
        await db.execute(sql`
          SELECT u.*, row_to_json(r.*) AS routine,
            ${personRoutineTurnStatuses(sql`u.session_id`)} AS turns
          FROM person_routine_runs u
          JOIN person_routines r ON r.id = u.routine_id
          WHERE u.state = 'open' ${later}
          ORDER BY u.scheduled_at, u.id
          LIMIT ${limit}`),
      ).map((row) => ({
        routine: routineOf(row.routine),
        askedOn: row.routine.asked_on,
        run: runOf(row),
        turns: row.turns,
      }));
    },

    async skipsBefore(run) {
      const at = sql`${instant(run.scheduledAt)}::timestamptz`;
      return rowsOf<{ reason: PersonRoutineRunReason; count: number }>(
        await db.execute(sql`
          SELECT s.reason, sum(greatest(s.missed_count, 1))::int AS count
          FROM person_routine_runs s
          WHERE s.routine_id = ${run.routineId}::uuid
            AND s.state = 'skipped' AND s.scheduled_at < ${at}
            AND s.scheduled_at > coalesce((
              SELECT max(p.scheduled_at) FROM person_routine_runs p
              WHERE p.routine_id = ${run.routineId}::uuid
                AND p.state <> 'skipped' AND p.scheduled_at < ${at}),
              '-infinity'::timestamptz)
          GROUP BY s.reason ORDER BY s.reason`),
      );
    },

    async attachSession(runId, sessionId) {
      const attached = rowsOf(
        await db.execute(sql`
          UPDATE person_routine_runs SET session_id = ${sessionId}::uuid
          WHERE id = ${runId}::uuid AND state = 'open'
            AND (session_id IS NULL OR session_id = ${sessionId}::uuid)
          RETURNING id`),
      );
      if (attached.length === 0) {
        throw new RoutineTransitionRefusedError("run", runId, "open");
      }
    },

    finishRun: (runId, end) =>
      db.transaction(async (tx) => {
        const reason = end.state === "ended" ? null : end.reason;
        const [row] = rowsOf<RunRow>(
          await tx.execute(sql`
            UPDATE person_routine_runs SET state = ${end.state},
              reason = ${reason}, ended_at = now()
            WHERE id = ${runId}::uuid AND state = 'open'
            RETURNING *`),
        );
        if (row === undefined) {
          throw new RoutineTransitionRefusedError("run", runId, end.state);
        }
        await recordResult(tx, row.routine_id, reason ?? "succeeded");
      }),

    async budgetRefused(sessionId) {
      const [row] = rowsOf<{ refused: boolean }>(
        await db.execute(sql`
          SELECT ${personRoutineBudgetRefused(sql`${sessionId}::uuid`)}
            AS refused`),
      );
      return row?.refused === true;
    },
  };
}
