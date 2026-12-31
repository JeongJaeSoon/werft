import { type SQL, sql } from "drizzle-orm";
import type { Database } from "./queries.ts";
import { rowsOf } from "./statement-rows.ts";

type Ask = (...call: unknown[]) => Promise<unknown>;

// Of each `oneRead`, what asks for each `readEach` called with it.
const gathering = new WeakMap<Database, Map<unknown, Ask>>();

/**
 * `db` for the reads of one request or one delivery: calls of the same
 * `readEach` made in one turn of the event loop go out as one statement. It
 * keeps no answer. Made for that read and dropped with it, since a statement
 * runs under the deadline of whoever asked first.
 */
export function oneRead(db: Database): Database {
  const one: Database = Object.create(db);
  gathering.set(one, new Map());
  return one;
}

/**
 * A read that answers many calls in one statement, called for one of them. An
 * answer stands at its call's place. The arguments are plain data, and null
 * and undefined say the same.
 */
export function readEach<Call extends unknown[], Answer>(
  each: (db: Database, calls: Call[]) => Promise<Answer[]>,
): (db: Database, ...call: Call) => Promise<Answer> {
  return async (db, ...call) => {
    const asks = gathering.get(db);
    if (asks === undefined) return (await each(db, [call]))[0] as Answer;
    let ask = asks.get(each);
    if (ask === undefined) {
      ask = gathered((calls) => each(db, calls as Call[]));
      asks.set(each, ask);
    }
    return ask(...call) as Promise<Answer>;
  };
}

/** The rows `question` gives for one session, whose id it reads as `id`. */
export const readOfSession = <Row>(question: (id: SQL) => SQL) =>
  readEach((db, calls: [sessionId: string][]) =>
    rowsOfEach<Row>(
      db,
      { session_id: ["uuid", calls.map(([id]) => id)] },
      question(sql`asked.session_id`),
    ),
  );

/** `each`, asked once for the calls of one turn, a repeated one once. */
function gathered(each: (calls: unknown[][]) => Promise<unknown[]>): Ask {
  let waiting: Map<string, { call: unknown[]; answer: Promise<unknown> }>;
  let asked: Promise<unknown[]> | undefined;
  return (...call) => {
    if (asked === undefined) {
      const calls = new Map() as typeof waiting;
      waiting = calls;
      asked = new Promise<void>((resolve) => setImmediate(resolve)).then(() => {
        asked = undefined;
        return each([...calls.values()].map((one) => one.call));
      });
    }
    const key = JSON.stringify(call);
    let one = waiting.get(key);
    if (one === undefined) {
      const at = waiting.size;
      one = { call, answer: asked.then((answers) => answers[at]) };
      waiting.set(key, one);
    }
    return one.answer;
  };
}

/**
 * The rows `question` gives for each of the calls, whose arguments it reads as
 * the columns of `asked`: one type and one list of values a column.
 */
export async function rowsOfEach<Row>(
  db: Database,
  asked: Readonly<Record<string, readonly [type: string, values: unknown[]]>>,
  question: SQL,
): Promise<Row[][]> {
  const columns = Object.entries(asked);
  const answers: Row[][] = (columns[0]?.[1][1] ?? []).map(() => []);
  if (answers.length === 0) return answers;
  const rows = rowsOf<Row & { asked_n: number }>(
    await db.execute(sql`
      SELECT asked.n::int AS asked_n, answer.*
      FROM unnest(${sql.join(
        columns.map(
          ([, [type, values]]) => sql`${sql.param(values)}::${sql.raw(type)}[]`,
        ),
        sql`, `,
      )}) WITH ORDINALITY
        AS asked(${sql.raw(columns.map(([name]) => name).join(", "))}, n)
      CROSS JOIN LATERAL (${question}) answer`),
  );
  for (const { asked_n, ...row } of rows) {
    answers[asked_n - 1]?.push(row as unknown as Row);
  }
  return answers;
}
