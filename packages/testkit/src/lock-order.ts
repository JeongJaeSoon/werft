import { readFileSync } from "node:fs";
import { join } from "node:path";
import { rowLocksOf } from "./row-locks.ts";

const DOCUMENT = join(
  import.meta.dir,
  "../../../docs/architecture/lock-order.md",
);

/** The document's row of tables that belong to one session. */
const SESSION_ROWS = "세션의 줄";

export type LockOrder = {
  /** Where each table stands; one the document does not name has no place. */
  readonly places: ReadonlyMap<string, number>;
  readonly sessionRows: ReadonlySet<string>;
  /** `held>taken`, the pairs the document lists as going the other way. */
  readonly known: ReadonlySet<string>;
};

const namesIn = (cell = "") =>
  [...cell.matchAll(/`(\w+)`/g)].map(([, name]) => name as string);

/** The order `lock-order.md` states, and the pairs it lists against it. */
export function readLockOrder(
  document: string = readFileSync(DOCUMENT, "utf8"),
): LockOrder {
  const rowsUnder = (heading: string) =>
    (document.split(`\n## ${heading}\n`)[1] ?? "")
      .split("\n## ")[0]
      ?.split("\n")
      .filter((line) => line.startsWith("| ") && line.includes("`"))
      .map((line) => line.split("|").map((cell) => cell.trim())) ?? [];
  const ordered = rowsUnder("차례");
  const places = new Map(
    ordered
      .flatMap(([, , tables]) => namesIn(tables))
      .map((table, place) => [table, place]),
  );
  const sessionRows = new Set(
    ordered
      .filter(([, name]) => name === SESSION_ROWS)
      .flatMap(([, , tables]) => namesIn(tables)),
  );
  const known = new Set(
    rowsUnder("거꾸로 잡는 짝").flatMap(([, held, taken]) =>
      namesIn(held).flatMap((first) =>
        namesIn(taken).map((then) => `${first}>${then}`),
      ),
    ),
  );
  return { known, places, sessionRows };
}

/** Takes what one transaction ran, in order; throws on a lock out of order. */
export type LockWatch = (
  statement: unknown,
  result: { affectedRows?: number; rows?: unknown[] } | undefined,
) => void;

export function lockWatch(order: LockOrder): LockWatch {
  const held = new Set<string>();
  return (statement, result) => {
    if (typeof statement !== "string") return;
    const locks = locksOf(statement);
    // No row found, none locked. Of several, the count says it of the last.
    if (
      locks.length === 1 &&
      !result?.affectedRows &&
      (result?.rows?.length ?? 0) === 0
    ) {
      return;
    }
    for (const table of locks) {
      if (held.has(table)) continue;
      const place = order.places.get(table);
      if (place === undefined) continue;
      for (const first of held) {
        if ((order.places.get(first) ?? 0) < place) continue;
        if (order.known.has(`${first}>${table}`)) continue;
        // Whoever holds the session's row is alone with the rest of it.
        if (
          held.has("sessions") &&
          order.sessionRows.has(first) &&
          order.sessionRows.has(table)
        ) {
          continue;
        }
        throw new Error(
          `This transaction holds rows of ${first} and now locks rows of ${table}, the other way round from docs/architecture/lock-order.md. Take ${table} first, open the transaction with transactionWithBindingRetry, or list the pair there with what happens to the side that loses.`,
        );
      }
      held.add(table);
    }
  };
}

const parsed = new Map<string, readonly string[]>();

function locksOf(statement: string): readonly string[] {
  let locks = parsed.get(statement);
  if (locks === undefined) {
    locks = rowLocksOf(statement);
    parsed.set(statement, locks);
  }
  return locks;
}

/** Product code that opens a transaction for the caller it is given. */
const OPENS_FOR_CALLER = /\/packages\/db\/src\/sessions\/input-limits\.ts/;
/** It runs again when it loses a deadlock, so it may take any order. */
const RUNS_AGAIN = /\/packages\/db\/src\/control-shared\.ts/;
const OF_A_TEST = /\.test\.tsx?:|\/testing\/|\/test-support\/|\/tests\//;

let documented: LockOrder | undefined;

/**
 * The watch of the transaction being opened now, or undefined where the order
 * does not bind it: a test's own, or one that runs again.
 */
export function watchOpened(
  stack: string = new Error().stack ?? "",
): LockWatch | undefined {
  const callers = stack
    .split("\n")
    .filter(
      (frame) =>
        /\/(packages|apps|tests)\//.test(frame) &&
        !/\/node_modules\/|\/testkit\/src\//.test(frame) &&
        !OPENS_FOR_CALLER.test(frame),
    );
  const [opener] = callers;
  if (
    opener === undefined ||
    RUNS_AGAIN.test(opener) ||
    OF_A_TEST.test(opener)
  ) {
    return undefined;
  }
  documented ??= readLockOrder();
  return lockWatch(documented);
}
