import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  ROOTED_REQUESTER_METHODS,
  TURN_EMERGENCY_STOPPED_REASON,
} from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { type RoutineWorld, routineWorld } from "../testing/routines.ts";
import {
  attemptRequestersOf,
  carryingOnNeedsPerson,
  turnAskedFromOutside,
  turnAskersOf,
  turnRequestersOf,
  turnsAskedByEach,
} from "./attempt-requesters.ts";
import { PREPEND_SKIP_REASONS } from "./prepend-skip-reasons.ts";

// Who a turn counts with, in a session of very many turns: what PostgreSQL
// guesses each statement costs, and that whoever counted before counts still.

let client: PGlite;
let db: Database;
let world: RoutineWorld;
const seen: { query: string; params: unknown[] }[] = [];

beforeAll(async () => {
  client = await migratedPGlite();
  // PGlite starts with it off, which PostgreSQL does not.
  await client.exec("SET enable_seqscan = on");
  db = drizzle(client, {
    schema,
    logger: {
      logQuery: (query, params) => void seen.push({ query, params }),
    },
  }) as unknown as Database;
  world = await routineWorld(db);
  // The scene's own turn makes way for each test's.
  await db.execute(sql`DELETE FROM queue_messages`);
}, 60_000);

afterAll(() => client.close());

describe("whoever counted before counts still", () => {
  const LAST = 12;
  const ROOTED = sql.join(
    [...ROOTED_REQUESTER_METHODS].map((method) => sql`${method}`),
    sql`, `,
  );

  /** The turns the statement counted before it looked one up by its number. */
  const countedBefore = async (named: readonly number[]) =>
    rowsOf<{ sequence: number }>(
      await db.execute(sql`
        WITH RECURSIVE counted (sequence, delivered) AS (
          SELECT own.sequence, true FROM turns own
          WHERE own.session_id = ${world.sessionId}
            AND own.sequence = ANY(${sql.param(named)}::int[])
          UNION
          SELECT before.sequence, before.delivered
          FROM counted
          JOIN turns t ON t.session_id = ${world.sessionId}
            AND t.sequence = counted.sequence
          CROSS JOIN LATERAL (
            SELECT t.prepended_turn AS sequence,
              t.prepend_skip_reason IS NOT NULL AS delivered
            WHERE counted.delivered
              AND t.prepended_turn < t.sequence
              AND (t.prepend_skip_reason IS NULL
                OR t.prepend_skip_reason IN ('continuation', 'retry'))
            UNION ALL
            SELECT source.sequence, true FROM turns source
            WHERE t.requester_auth #>> '{carried_from,turn}' IS NOT NULL
              AND source.session_id = t.session_id
              AND source.sequence < t.sequence
              AND source.sequence::text = t.requester_auth #>> '{carried_from,turn}'
              AND lower(COALESCE(
                t.requester_auth #>> '{carried_from,session_id}',
                t.session_id::text)) = t.session_id::text
            UNION ALL
            SELECT (
              SELECT asked.sequence FROM turns asked
              WHERE asked.session_id = t.session_id
                AND asked.sequence < t.sequence
                AND asked.requester_kind IS DISTINCT FROM 'agent'
              ORDER BY asked.sequence DESC LIMIT 1), true
            WHERE t.requester_kind = 'agent'
              AND COALESCE(t.requester_auth->>'method', '') NOT IN (${ROOTED})
          ) before
        )
        SELECT DISTINCT t.sequence FROM turns t JOIN counted USING (sequence)
        WHERE t.session_id = ${world.sessionId} ORDER BY t.sequence`),
    ).map(({ sequence }) => sequence);

  type Made = {
    kind: string | null;
    method: unknown;
    from: { turn: string; at: string } | null;
    prepended: number | null;
    skipped: string | null;
  };

  /** Whose input the turns `named` carry, told one turn at a time. */
  const carriedBy = (made: readonly Made[], named: readonly number[]) => {
    const counted = new Set<number>();
    const seen = new Set<string>();
    const visit = (sequence: number, delivered: boolean) => {
      const turn = made[sequence - 1];
      if (!turn || seen.has(`${sequence}:${delivered}`)) return;
      seen.add(`${sequence}:${delivered}`);
      counted.add(sequence);
      const { from, kind, method } = turn;
      if (
        from !== null &&
        from.at !== "elsewhere" &&
        /^[1-9]\d*$/.test(from.turn) &&
        Number(from.turn) < sequence
      ) {
        visit(Number(from.turn), true);
      }
      if (kind === "agent" && !ROOTED_REQUESTER_METHODS.has(method as never)) {
        const cause = made
          .slice(0, sequence - 1)
          .map((before) => before.kind !== "agent")
          .lastIndexOf(true);
        visit(cause + 1, true);
      }
      if (!delivered) return;
      // The input of a turn taken up again is that of the one that took it up,
      // so it counts where that one does, however far back.
      let counts = true;
      for (let at = sequence; ; ) {
        const { prepended = null, skipped = null } = made[at - 1] ?? {};
        if (prepended === null || prepended >= at) return;
        if (skipped === TURN_EMERGENCY_STOPPED_REASON) return;
        const again = skipped === "continuation" || skipped === "retry";
        if (!again) counts = skipped === null || skipped === "left_trace";
        if (counts) visit(prepended, again && at === sequence);
        at = prepended;
      }
    };
    for (const sequence of named) visit(sequence, true);
    return [...counted].sort((a, b) => a - b);
  };

  // A turn is named by its number as it is written, and by nothing else.
  const named = fc.oneof(
    { weight: 6, arbitrary: fc.integer({ min: 1, max: LAST }).map(String) },
    {
      weight: 1,
      arbitrary: fc.constantFrom(
        ...["", " 1", "1 ", "+1", "-1", "01", "1.0", "1e0", "1\n", "one"],
        ...["0", "2147483648", "9".repeat(18), "9".repeat(40)],
      ),
    },
  );
  const at = fc.constantFrom("none", "here", "HERE", "elsewhere");
  const turn = fc.record({
    kind: fc.constantFrom("user", "agent", "routine", null),
    method: fc.constantFrom(undefined, ...ROOTED_REQUESTER_METHODS),
    from: fc.option(fc.record({ turn: named, at })),
    prepended: fc.option(fc.integer({ min: 1, max: LAST })),
    skipped: fc.constantFrom(null, ...PREPEND_SKIP_REASONS),
  });

  /** Writes `made` as the session's turns and holds the statement to the model. */
  const check = async (
    made: readonly Made[],
    sequence: number,
    prepended: number | null,
  ) => {
    const { sessionId } = world;
    const session = {
      none: undefined,
      here: sessionId,
      HERE: sessionId.toUpperCase(),
      elsewhere: randomUUID(),
    };
    await db.execute(sql`DELETE FROM turns WHERE session_id = ${sessionId}`);
    await db.insert(schema.turns).values(
      made.map(({ kind, method, from, prepended, skipped }, index) => ({
        sessionId,
        sequence: index + 1,
        message: "hi",
        status: "completed",
        requesterKind: kind,
        requesterId: randomUUID(),
        requesterAuth: {
          method,
          ...(from && {
            carried_from: {
              turn: from.turn,
              session_id: session[from.at as keyof typeof session],
            },
          }),
        },
        prependedTurn: prepended,
        prependSkipReason: prepended === null ? null : skipped,
      })) as (typeof schema.turns.$inferInsert)[],
    );
    const counted = await turnRequestersOf(db, {
      sessionId,
      sequence,
      prepended: prepended === null ? [] : [prepended],
    });
    const named = [sequence, prepended ?? sequence];
    const before = await countedBefore(named);
    const now = counted.map((turn) => turn.sequence);
    expect(now).toEqual(carriedBy(made, named));
    expect(now).toEqual(expect.arrayContaining(before));
    return { now, before };
  };

  test("counts the input a turn took up again, when that turn is handed on", async () => {
    const plain = {
      kind: "user",
      method: undefined,
      from: null,
      prepended: null,
      skipped: null,
    };
    const { now } = await check(
      [
        plain,
        plain,
        plain,
        { ...plain, prepended: 1, skipped: "continuation" },
        plain,
        plain,
        { ...plain, skipped: "emergency_stopped" },
        {
          ...plain,
          method: "follow_up",
          from: { turn: "1\n", at: "HERE" },
          prepended: 5,
          skipped: "retry",
        },
        { ...plain, prepended: 4, skipped: "left_trace" },
      ],
      12,
      9,
    );
    expect(now).toEqual([1, 4, 9]);
  });

  test("for any turns, however they carry one another", async () => {
    let carried = 0;
    await assertProperty(
      fc.asyncProperty(
        fc.array(turn, { minLength: 1, maxLength: LAST }),
        fc.integer({ min: 1, max: LAST }),
        fc.option(fc.integer({ min: 1, max: LAST })),
        async (made, sequence, prepended) => {
          const { before } = await check(made, sequence, prepended);
          if (before.length > 2) carried += 1;
        },
      ),
    );
    expect(carried).toBeGreaterThan(20);
  }, 60_000);

  test("asked of many turns and people at once, each turn is whose it is asked alone", async () => {
    const PEOPLE = [randomUUID(), randomUUID(), randomUUID()];
    const { sessionId } = world;
    const nth = fc.option(fc.integer({ min: 1, max: LAST }));
    const asked = fc.record({
      turn,
      who: fc.constantFrom(...PEOPLE),
      root: fc.option(fc.constantFrom(...PEOPLE)),
      along: nth,
      quoted: fc.option(fc.tuple(nth, fc.integer({ min: 1, max: LAST }))),
    });
    let carried = 0;
    await assertProperty(
      fc.asyncProperty(
        fc.array(asked, { minLength: 1, maxLength: LAST }),
        async (made) => {
          await db.execute(
            sql`DELETE FROM turns WHERE session_id = ${sessionId}`,
          );
          await db.insert(schema.turns).values(
            made.map(({ turn, who, root, along, quoted }, index) => ({
              sessionId,
              sequence: index + 1,
              message: "hi",
              status: "completed",
              requesterKind: turn.kind,
              requesterId: who.toUpperCase(),
              requesterAuth: {
                method: turn.method,
                ...(turn.from && {
                  carried_from: {
                    turn: turn.from.turn,
                    session_id:
                      turn.from.at === "elsewhere" ? randomUUID() : sessionId,
                  },
                }),
                ...(root && {
                  root: {
                    requester_kind: "user",
                    requester_id: root,
                    requester_auth: { method: "web_session" },
                    via: [],
                  },
                }),
              },
              prependedTurn: turn.prepended,
              prependSkipReason: turn.prepended === null ? null : turn.skipped,
              takenAlongBy: along !== null && along > index + 1 ? along : null,
              quotedAfter: quoted?.[0] ?? null,
              quotedThrough: quoted?.[1] ?? null,
            })) as (typeof schema.turns.$inferInsert)[],
          );
          const named = made.map((_, index) => ({
            sessionId,
            sequence: index + 1,
          }));
          const theirs = await turnsAskedByEach(db, named, PEOPLE);
          const alone = new Map<string, number[]>(
            PEOPLE.map((userId) => [userId, []]),
          );
          for (const { sequence } of named) {
            const { askers } = await turnAskersOf(db, {
              sessionId,
              sequence,
              prepended: [],
            });
            const of = new Set(askers.map((id) => id.toLowerCase()));
            for (const userId of of) alone.get(userId)?.push(sequence);
            if (of.size > 1) carried += 1;
          }
          expect(
            [...theirs].map(([userId, of]) => [
              userId,
              of.map(({ sequence }) => sequence),
            ]),
          ).toEqual([...alone]);
        },
      ),
    );
    expect(carried).toBeGreaterThan(20);
  }, 120_000);
});

describe("in a session of very many turns", () => {
  const JIT_ABOVE_COST = 100_000;
  const EARLIER = 20_000;
  const attemptId = randomUUID();

  beforeAll(async () => {
    const { sessionId } = world;
    await db.execute(sql`DELETE FROM turns WHERE session_id = ${sessionId}`);
    // The rows alone: the triggers' counts of 20,000 turns are most of a minute
    // on a busy runner, and no statement here reads them.
    await client.exec("SET session_replication_role = replica");
    // The last goes on from the one before it, and that from the one before.
    await db.execute(sql`
      INSERT INTO turns (session_id, sequence, message, status, attempt_id, started_at,
        requester_kind, requester_id, requester_auth, text_authors)
      SELECT ${sessionId}, n, 'hi', 'completed',
        CASE WHEN n > ${EARLIER}::int THEN ${attemptId} ELSE gen_random_uuid()::text END, now(),
        'user', gen_random_uuid()::text,
        jsonb_build_object('method', 'slack_link', 'installation_id', gen_random_uuid(),
          'linked_account_id', gen_random_uuid(), 'linked_account_revision', 1,
          'slack_user_kind', 'member')
          || CASE WHEN n > ${EARLIER}::int - 1 THEN jsonb_build_object('carried_from',
            jsonb_build_object('turn', (n - 1)::text, 'reason', 'boundary_stop')) ELSE '{}' END,
        '[{"kind": "agent"}]'
      FROM generate_series(1, ${EARLIER}::int + 1) n`);
    await client.exec("SET session_replication_role = DEFAULT");
  }, 60_000);

  for (const analyzed of [false, true]) {
    test(`every statement stays under the cost of compiling it, ${analyzed ? "tables analyzed" : "tables never analyzed"}`, async () => {
      if (analyzed) await client.exec("ANALYZE");
      const { sessionId } = world;
      const sequence = EARLIER + 1;
      const last = await turnRequestersOf(db, {
        sessionId,
        sequence,
        prepended: [],
      });
      expect(last.map((turn) => turn.sequence)).toEqual([
        EARLIER - 1,
        EARLIER,
        sequence,
      ]);
      const id = last.at(-1)?.id ?? 0;
      const root = {
        requester_kind: "user" as const,
        requester_id: randomUUID(),
        requester_auth: { slack_user_kind: "member" },
        via: [],
      };
      for (const read of [
        () => turnRequestersOf(db, { sessionId, sequence, prepended: [1] }),
        () => turnAskedFromOutside(db, { id, sessionId }),
        () => attemptRequestersOf(db, { sessionId, attemptId }),
        () => carryingOnNeedsPerson(db, { sessionId, root } as never),
      ]) {
        seen.length = 0;
        await read();
        const sent = seen.splice(0);
        expect(sent.length).toBeGreaterThan(0);
        for (const { query, params } of sent) {
          const { rows } = await client.query<Record<string, string>>(
            `EXPLAIN ${query}`,
            params,
          );
          const cost = Number(
            /\.\.([\d.]+) rows=/.exec(rows[0]?.["QUERY PLAN"] ?? "")?.[1],
          );
          if (cost >= JIT_ABOVE_COST) console.error(query);
          expect(cost).toBeLessThan(JIT_ABOVE_COST);
        }
      }
    }, 60_000);
  }
});
