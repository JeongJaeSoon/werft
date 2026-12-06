import { describe, expect, test } from "bun:test";
import {
  ADMISSION_STATE_VALUES,
  ENDED_ADMISSION_STATES,
  TERMINAL_TURN_STATUS_VALUES,
  TURN_STATUS_VALUES,
  UNFINISHED_TURN_STATUSES,
} from "@werft-ai/contracts";
import { PgDialect } from "drizzle-orm/pg-core";
import { sqlLiterals } from "../sql-literals.ts";
import {
  CLOSING_ADMISSION_STATES,
  RAN_TURN_STATUSES,
  SETTLED_TURN_STATUSES,
  UNSETTLED_TURN_STATUSES,
} from "./status-sets.ts";

/** The list as a statement holds it. */
const written = (values: readonly string[]) =>
  new PgDialect().sqlToQuery(sqlLiterals(values)).sql;

describe("status sets", () => {
  test("each list holds the values of the copies it replaced", () => {
    expect([...RAN_TURN_STATUSES]).toEqual([
      "completed",
      "failed",
      "interrupted",
    ]);
    expect([...SETTLED_TURN_STATUSES]).toEqual([
      "completed",
      "failed",
      "interrupted",
      "cancelled",
    ]);
    expect([...UNSETTLED_TURN_STATUSES]).toEqual([
      "queued",
      "running",
      "needs_input",
      "outcome_unknown",
    ]);
    expect([...CLOSING_ADMISSION_STATES]).toEqual(["closing", "closed"]);
  });

  test("a list written into a statement reads as the literals the statement spelled out", () => {
    expect(written(RAN_TURN_STATUSES)).toBe(
      "'completed', 'failed', 'interrupted'",
    );
    expect(written(UNFINISHED_TURN_STATUSES)).toBe(
      "'queued', 'running', 'needs_input'",
    );
    expect(written(UNSETTLED_TURN_STATUSES)).toBe(
      "'queued', 'running', 'needs_input', 'outcome_unknown'",
    );
    expect(written(CLOSING_ADMISSION_STATES)).toBe("'closing', 'closed'");
  });

  test("settled and unsettled split every turn status between them", () => {
    expect(
      [...SETTLED_TURN_STATUSES, ...UNSETTLED_TURN_STATUSES].sort(),
    ).toEqual([...TURN_STATUS_VALUES].sort());
  });

  test("settled is every terminal status but outcome_unknown, and the turns that ran are the settled ones but cancelled", () => {
    expect([...SETTLED_TURN_STATUSES].sort()).toEqual(
      TERMINAL_TURN_STATUS_VALUES.filter(
        (status) => status !== "outcome_unknown",
      ).sort(),
    );
    expect([...RAN_TURN_STATUSES].sort()).toEqual(
      SETTLED_TURN_STATUSES.filter((status) => status !== "cancelled").sort(),
    );
  });

  test("closing or closed is narrower than ended: a stopping or stopped session is ended and not closing", () => {
    const closing: readonly string[] = CLOSING_ADMISSION_STATES;
    const ended: readonly string[] = ENDED_ADMISSION_STATES;
    expect(closing.every((state) => ended.includes(state))).toBe(true);
    expect(
      ENDED_ADMISSION_STATES.filter((state) => !closing.includes(state)),
    ).toEqual(["stopping", "stopped"]);
    expect(
      closing.every((state) =>
        (ADMISSION_STATE_VALUES as readonly string[]).includes(state),
      ),
    ).toBe(true);
  });
});
