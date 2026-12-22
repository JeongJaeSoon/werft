import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { BudgetChoice } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, type SQL, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { budgetAccounts, installationConfig } from "../schema.ts";
import { createPostgresInstallationConfigStore } from "../sessions/installation-config.ts";
import { createBudgetLedger } from "../testing/budget-ledger.ts";
import { insertInstallationManager } from "../testing/installation-manager.ts";
import { saveBudgetLimit } from "./budget-accounts.ts";
import {
  budgetMonthStart,
  budgetMonthStartInstant,
  budgetNextMonthStart,
  pendingBudgetTimeZoneChange,
} from "./budget-month.ts";

const managerId = crypto.randomUUID();
let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  // Teams, workspaces and receipts' owners are not under test.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
  await insertInstallationManager(db, WORKSPACE, managerId);
}, 60_000);

afterEach(async () => {
  await client.close();
});

const WORKSPACE = crypto.randomUUID();

/**
 * Runs `then` with the database's clock_timestamp() standing at `iso`: a
 * clock_timestamp() on the search path ahead of pg_catalog's.
 */
async function at<T>(iso: string, then: () => Promise<T>): Promise<T> {
  const path = (await client.query<{ search_path: string }>("SHOW search_path"))
    .rows[0]?.search_path;
  await client.exec(`CREATE SCHEMA IF NOT EXISTS frozen_clock;
    CREATE OR REPLACE FUNCTION frozen_clock.clock_timestamp()
      RETURNS timestamptz LANGUAGE sql VOLATILE
      AS 'SELECT current_setting(''frozen_clock.at'')::timestamptz';
    SET frozen_clock.at = '${iso}';
    SET search_path = ${path}, frozen_clock, pg_catalog`);
  try {
    return await then();
  } finally {
    await client.exec(`SET search_path = ${path}`);
  }
}

async function monthOf(iso: string): Promise<string> {
  const [row] = await db
    .select({ start: budgetMonthStart(sql`${iso}`) })
    .from(sql`(SELECT 1) AS one`);
  return row?.start ?? "";
}

async function monthStartOf(iso: string): Promise<string> {
  const [row] = await db
    .select({
      start: sql<string>`(${budgetMonthStartInstant(sql`${iso}`)})::text`,
    })
    .from(sql`(SELECT 1) AS one`);
  return row?.start ?? "";
}

async function nextMonthOf(iso: string) {
  const [row] = await db
    .select({
      startsAt: sql<string>`to_char(next_month.starts_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`,
      timeZone: sql<string>`next_month.time_zone`,
    })
    .from(sql`${budgetNextMonthStart(sql`${iso}`)} AS next_month`);
  return row;
}

/** A zone saved with no change waiting: it cuts every month. */
const zoneInForce = (zone: string) =>
  db
    .insert(installationConfig)
    .values({ key: "budget_time_zone", value: zone });

const store = () => createPostgresInstallationConfigStore(db);
const saveZone = (zone: string) =>
  store().setValues({
    values: { budget_time_zone: zone },
    audit: {
      userId: managerId,
      workspaceId: WORKSPACE,
      receiptId: crypto.randomUUID(),
      requestId: crypto.randomUUID(),
    },
  });

const changeRow = async () =>
  (
    await db
      .select({ value: installationConfig.value })
      .from(installationConfig)
      .where(eq(installationConfig.key, "budget_time_zone_change"))
  )[0]?.value ?? null;

function newTeam() {
  const teamId = crypto.randomUUID();
  const owner = { kind: "team" as const, teamId };
  const choice: BudgetChoice = { rootKind: "key", owner };
  return { teamId, choice };
}

/** A team with a $10 limit that spent $9 of it at `iso`: $1 more reaches it. */
async function spentTeam(iso: string) {
  const { teamId, choice } = newTeam();
  await saveBudgetLimit(
    db,
    WORKSPACE,
    { kind: "team", teamId },
    { costUsd: 10, tokens: null },
  );
  const ledger = createBudgetLedger(db);
  const callId = crypto.randomUUID();
  const reserved = await at(iso, () =>
    ledger.reserve({
      callId,
      workspaceId: WORKSPACE,
      choice,
      reserve: { costUsd: 9, tokens: 100 },
      unmetered: false,
    }),
  );
  if (reserved.outcome !== "reserved") throw new Error(reserved.outcome);
  expect(
    await ledger.settle({ callId, actual: { costUsd: 9, tokens: 100 } }),
  ).toBe("settled");
  return { choice, accountId: reserved.accountId };
}

/** A $1 key reserve of the team at `iso`: its outcome and its row's month. */
async function reserveAt(choice: BudgetChoice, iso: string) {
  const result = await at(iso, () =>
    createBudgetLedger(db).reserve({
      callId: crypto.randomUUID(),
      workspaceId: WORKSPACE,
      choice,
      reserve: { costUsd: 1, tokens: 10 },
      unmetered: false,
    }),
  );
  if (result.outcome !== "reserved" || result.accountId === null) {
    return { outcome: result.outcome, month: null };
  }
  const [row] = await db
    .select({ periodStart: budgetAccounts.periodStart })
    .from(budgetAccounts)
    .where(eq(budgetAccounts.id, result.accountId));
  return { outcome: result.outcome, month: row?.periodStart ?? null };
}

// Each side of the boundaries a zone could move.
const INSTANTS = [
  "2026-12-01T00:00:00.000Z",
  "2026-12-17T03:00:00.000Z",
  "2026-12-31T14:59:59.999Z",
  "2026-12-31T15:00:00.000Z",
  "2026-12-31T23:59:59.999Z",
  "2027-01-01T00:00:00.000Z",
  "2027-02-28T23:59:59.999Z",
  "2027-03-01T00:00:00.000Z",
];

describe("the budget month with no zone saved (UTC)", () => {
  test("cuts every instant into the month the UTC expression did, byte for byte", async () => {
    for (const iso of INSTANTS) {
      const [old] = await db
        .select({
          start: sql<string>`date_trunc('month', (${iso})::timestamptz AT TIME ZONE 'UTC')::date::text`,
          instant: sql<string>`(date_trunc('month', ${iso}::timestamptz AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')::text`,
        })
        .from(sql`(SELECT 1) AS one`);
      expect(await monthOf(iso)).toBe(old?.start ?? "");
      expect(await monthStartOf(iso)).toBe(old?.instant ?? "");
    }
    expect(await monthOf("2026-12-31T23:59:59.999Z")).toBe("2026-12-01");
    expect(await monthOf("2027-01-01T00:00:00.000Z")).toBe("2027-01-01");
    expect(await monthStartOf("2026-12-17T03:00:00.000Z")).toBe(
      "2026-12-01 00:00:00+00",
    );
  });

  test("a team that spent its limit in December stays refused until 00:00 UTC on January 1st", async () => {
    const { choice } = await spentTeam("2026-12-31T14:00:00.000Z");
    expect(await reserveAt(choice, "2026-12-31T15:00:00.000Z")).toEqual({
      outcome: "refused",
      month: null,
    });
    expect(await reserveAt(choice, "2026-12-31T23:59:59.999Z")).toEqual({
      outcome: "refused",
      month: null,
    });
    expect(await reserveAt(choice, "2027-01-01T00:00:00.000Z")).toEqual({
      outcome: "reserved",
      month: "2027-01-01",
    });
  });
});

describe("Asia/Seoul in force", () => {
  test("the month turns at 00:00 on the 1st in Seoul, 15:00 UTC the day before", async () => {
    await zoneInForce("Asia/Seoul");
    expect(await monthOf("2026-12-31T14:59:59.999Z")).toBe("2026-12-01");
    expect(await monthOf("2026-12-31T15:00:00.000Z")).toBe("2027-01-01");
    expect(await monthStartOf("2027-01-10T00:00:00.000Z")).toBe(
      "2026-12-31 15:00:00+00",
    );
  });

  test("a team that spent its limit in December is let through at 00:00 on January 1st in Seoul", async () => {
    await zoneInForce("Asia/Seoul");
    const { choice } = await spentTeam("2026-12-31T14:00:00.000Z");
    expect(await reserveAt(choice, "2026-12-31T14:59:59.999Z")).toEqual({
      outcome: "refused",
      month: null,
    });
    expect(await reserveAt(choice, "2026-12-31T15:00:00.000Z")).toEqual({
      outcome: "reserved",
      month: "2027-01-01",
    });
  });
});

describe("America/New_York in force: months that begin and end on either side of a clock change", () => {
  test("March begins in standard time and April in daylight time", async () => {
    await zoneInForce("America/New_York");
    expect(await monthOf("2027-03-01T04:59:59.999Z")).toBe("2027-02-01");
    expect(await monthOf("2027-03-01T05:00:00.000Z")).toBe("2027-03-01");
    expect(await monthOf("2027-04-01T03:59:59.999Z")).toBe("2027-03-01");
    expect(await monthOf("2027-04-01T04:00:00.000Z")).toBe("2027-04-01");
    expect(await monthStartOf("2027-03-20T12:00:00.000Z")).toBe(
      "2027-03-01 05:00:00+00",
    );
    expect(await monthStartOf("2027-04-15T12:00:00.000Z")).toBe(
      "2027-04-01 04:00:00+00",
    );
  });

  test("November begins in daylight time and December in standard time", async () => {
    await zoneInForce("America/New_York");
    expect(await monthOf("2027-11-01T03:59:59.999Z")).toBe("2027-10-01");
    expect(await monthOf("2027-11-01T04:00:00.000Z")).toBe("2027-11-01");
    expect(await monthOf("2027-12-01T04:59:59.999Z")).toBe("2027-11-01");
    expect(await monthOf("2027-12-01T05:00:00.000Z")).toBe("2027-12-01");
  });
});

describe("a zone saved in the middle of a month", () => {
  test("the month under way keeps the old boundary; the saved zone cuts from the next 1st", async () => {
    await at("2026-12-17T03:00:00.000Z", async () => {
      expect(await saveZone("Asia/Seoul")).toEqual({ changed: true });
    });
    expect(await changeRow()).toEqual({
      previous: "UTC",
      applies_from: "2027-01-01T00:00:00.000Z",
    });
    // Past 00:00 in Seoul but before 00:00 UTC: still December.
    expect(await monthOf("2026-12-31T16:00:00.000Z")).toBe("2026-12-01");
    expect(await monthOf("2027-01-01T00:00:00.000Z")).toBe("2027-01-01");
    expect(await monthOf("2027-01-31T14:59:59.999Z")).toBe("2027-01-01");
    expect(await monthOf("2027-01-31T15:00:00.000Z")).toBe("2027-02-01");
  });

  test("a reserve after 00:00 in Seoul on December 31st still lands on December's row", async () => {
    const { choice, accountId } = await spentTeam("2026-12-10T00:00:00.000Z");
    await at("2026-12-17T03:00:00.000Z", () => saveZone("Asia/Seoul"));
    expect(await reserveAt(choice, "2026-12-31T16:00:00.000Z")).toEqual({
      outcome: "refused",
      month: null,
    });
    expect(await reserveAt(choice, "2027-01-01T00:00:00.000Z")).toEqual({
      outcome: "reserved",
      month: "2027-01-01",
    });
    const rows = await db
      .select({
        id: budgetAccounts.id,
        periodStart: budgetAccounts.periodStart,
      })
      .from(budgetAccounts)
      .orderBy(budgetAccounts.periodStart);
    expect(rows.map((row) => row.periodStart)).toEqual([
      "2026-12-01",
      "2027-01-01",
    ]);
    expect<string | undefined>(rows[0]?.id).toBe(accountId ?? "");
  });

  test("a second change in the same month keeps the zone in force as previous, not the first change", async () => {
    await at("2026-12-17T03:00:00.000Z", () => saveZone("Asia/Seoul"));
    await at("2026-12-20T03:00:00.000Z", async () => {
      expect(await saveZone("America/New_York")).toEqual({ changed: true });
    });
    expect(await changeRow()).toEqual({
      previous: "UTC",
      applies_from: "2027-01-01T00:00:00.000Z",
    });
    expect(await monthOf("2026-12-31T15:00:00.000Z")).toBe("2026-12-01");
    // From 00:00 UTC New York cuts; there it is still December 31st.
    expect(await monthOf("2027-01-01T04:59:59.999Z")).toBe("2026-12-01");
    expect(await monthOf("2027-01-01T05:00:00.000Z")).toBe("2027-01-01");
  });

  test("a change once the saved zone is in force starts from that zone's next 1st", async () => {
    await at("2026-12-17T03:00:00.000Z", () => saveZone("Asia/Seoul"));
    await at("2027-01-10T00:00:00.000Z", () => saveZone("UTC"));
    expect(await changeRow()).toEqual({
      previous: "Asia/Seoul",
      applies_from: "2027-01-31T15:00:00.000Z",
    });
    expect(await monthOf("2027-01-31T15:00:00.000Z")).toBe("2027-01-01");
    expect(await monthOf("2027-02-01T00:00:00.000Z")).toBe("2027-02-01");
  });

  test("the change waits until its 1st, and is not waiting once the zone in force is saved back", async () => {
    await at("2026-12-17T03:00:00.000Z", async () => {
      await saveZone("Asia/Seoul");
      expect(await pendingBudgetTimeZoneChange(db)).toEqual({
        previous: "UTC",
        applies_from: "2027-01-01T00:00:00.000Z",
      });
    });
    await at("2027-01-01T00:00:00.000Z", async () => {
      expect(await pendingBudgetTimeZoneChange(db)).toBeNull();
    });
    await at("2026-12-18T03:00:00.000Z", async () => {
      await saveZone("UTC");
      expect(await pendingBudgetTimeZoneChange(db)).toBeNull();
    });
  });
});

describe("the month a change takes over begins where its account month does", () => {
  test("UTC to Asia/Seoul (east): January begins at the change, not at 00:00 on January 1st in Seoul", async () => {
    await at("2026-12-17T03:00:00.000Z", () => saveZone("Asia/Seoul"));
    // 05:00 on January 1st in Seoul, but December's last hours in UTC.
    expect(await monthOf("2026-12-31T20:00:00.000Z")).toBe("2026-12-01");
    expect(await monthOf("2027-01-01T00:00:00.000Z")).toBe("2027-01-01");
    for (const iso of [
      "2027-01-01T00:00:00.000Z",
      "2027-01-10T00:00:00.000Z",
    ]) {
      expect(await monthStartOf(iso)).toBe("2027-01-01 00:00:00+00");
    }
    // From February the saved zone alone cuts.
    expect(await monthStartOf("2027-02-10T00:00:00.000Z")).toBe(
      "2027-01-31 15:00:00+00",
    );
  });

  test("UTC to Pacific/Kiritimati (+14, east): January begins at the change, fourteen hours after 00:00 there", async () => {
    await at("2026-12-17T03:00:00.000Z", () => saveZone("Pacific/Kiritimati"));
    expect(await monthOf("2026-12-31T12:00:00.000Z")).toBe("2026-12-01");
    expect(await monthStartOf("2027-01-10T00:00:00.000Z")).toBe(
      "2027-01-01 00:00:00+00",
    );
  });

  test("Asia/Seoul to UTC (west): the hours UTC adds to January still begin at 00:00 on January 1st in Seoul", async () => {
    await zoneInForce("Asia/Seoul");
    await at("2027-01-10T00:00:00.000Z", () => saveZone("UTC"));
    // Past the change, still January 31st in UTC.
    expect(await monthOf("2027-01-31T20:00:00.000Z")).toBe("2027-01-01");
    expect(await monthStartOf("2027-01-31T20:00:00.000Z")).toBe(
      "2026-12-31 15:00:00+00",
    );
    expect(await monthStartOf("2027-02-10T00:00:00.000Z")).toBe(
      "2027-02-01 00:00:00+00",
    );
  });
});

describe("the next month begins where its account month does", () => {
  test("a zone in force with no change: its next 1st", async () => {
    await zoneInForce("Asia/Seoul");
    expect(await nextMonthOf("2027-01-20T00:00:00.000Z")).toEqual({
      startsAt: "2027-01-31T15:00:00.000Z",
      timeZone: "Asia/Seoul",
    });
  });

  test("UTC to Asia/Seoul (east): while the change waits, at the change, 00:00 on January 1st in UTC; once it cuts, Seoul's 1st", async () => {
    await at("2026-12-17T03:00:00.000Z", () => saveZone("Asia/Seoul"));
    expect(await nextMonthOf("2026-12-31T20:00:00.000Z")).toEqual({
      startsAt: "2027-01-01T00:00:00.000Z",
      timeZone: "UTC",
    });
    expect(await monthOf("2026-12-31T23:59:59.999Z")).toBe("2026-12-01");
    expect(await monthOf("2027-01-01T00:00:00.000Z")).toBe("2027-01-01");
    expect(await nextMonthOf("2027-01-10T00:00:00.000Z")).toEqual({
      startsAt: "2027-01-31T15:00:00.000Z",
      timeZone: "Asia/Seoul",
    });
  });

  test("Asia/Seoul to UTC (west): while the change waits, not at the change but at 00:00 on February 1st in UTC", async () => {
    await zoneInForce("Asia/Seoul");
    await at("2027-01-10T00:00:00.000Z", () => saveZone("UTC"));
    for (const iso of [
      "2027-01-20T00:00:00.000Z",
      // Past the change, still January 31st in UTC.
      "2027-01-31T20:00:00.000Z",
    ]) {
      expect(await nextMonthOf(iso)).toEqual({
        startsAt: "2027-02-01T00:00:00.000Z",
        timeZone: "UTC",
      });
    }
    expect(await monthOf("2027-01-31T23:59:59.999Z")).toBe("2027-01-01");
    expect(await monthOf("2027-02-01T00:00:00.000Z")).toBe("2027-02-01");
  });

  test("Asia/Seoul to America/New_York (west): while the change waits, at 00:00 on February 1st in New York", async () => {
    await zoneInForce("Asia/Seoul");
    await at("2027-01-10T00:00:00.000Z", () => saveZone("America/New_York"));
    expect(await nextMonthOf("2027-01-20T00:00:00.000Z")).toEqual({
      startsAt: "2027-02-01T05:00:00.000Z",
      timeZone: "America/New_York",
    });
    expect(await monthOf("2027-02-01T04:59:59.999Z")).toBe("2027-01-01");
    expect(await monthOf("2027-02-01T05:00:00.000Z")).toBe("2027-02-01");
  });
});

// Months before any day these tests run on: a clock other than the
// database's would land in another month and write another change.
describe("a change saved by the database's clock, not the process's", () => {
  test("a save in May writes June's 1st as the change", async () => {
    await at("2026-05-17T03:00:00.000Z", () => saveZone("Asia/Seoul"));
    expect(await changeRow()).toEqual({
      previous: "UTC",
      applies_from: "2026-06-01T00:00:00.000Z",
    });
  });

  test("a save in June, once the saved zone is in force, writes its next 1st", async () => {
    await zoneInForce("Asia/Seoul");
    await at("2026-06-10T00:00:00.000Z", () => saveZone("UTC"));
    expect(await changeRow()).toEqual({
      previous: "Asia/Seoul",
      applies_from: "2026-06-30T15:00:00.000Z",
    });
  });

  test("the change waits until the instant before its 1st", async () => {
    await at("2026-05-17T03:00:00.000Z", () => saveZone("Asia/Seoul"));
    await at("2026-05-31T23:59:59.999Z", async () => {
      expect(await pendingBudgetTimeZoneChange(db)).toEqual({
        previous: "UTC",
        applies_from: "2026-06-01T00:00:00.000Z",
      });
    });
    await at("2026-06-01T00:00:00.000Z", async () => {
      expect(await pendingBudgetTimeZoneChange(db)).toBeNull();
    });
  });

  test("the store reads the change as waiting while the database's clock is before it", async () => {
    await zoneInForce("Asia/Seoul");
    await at("2026-06-10T00:00:00.000Z", () => saveZone("UTC"));
    await at("2026-06-30T14:59:59.999Z", async () => {
      expect(await store().budgetTimeZoneChange()).toEqual({
        previous: "Asia/Seoul",
        applies_from: "2026-06-30T15:00:00.000Z",
      });
    });
  });
});

const historyRow = async () =>
  (
    await db
      .select({ value: installationConfig.value })
      .from(installationConfig)
      .where(eq(installationConfig.key, "budget_time_zone_changes"))
  )[0]?.value ?? null;

const utc = (at: SQL) =>
  sql<string>`to_char((${at}) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

type GridRow = {
  at: string;
  key: string;
  start: string;
  startKey: string;
  keyBeforeStart: string;
};

const monthAt = { at: utc(sql`g.at`), key: budgetMonthStart(sql`g.at`) };

/**
 * Every hour, plus each saved change and 1 ms on either side. Every zone here
 * is a whole number of hours from UTC, daylight saving included, so each month
 * begins on the hour and a finer grid would find nothing an hourly one does not.
 */
function instants(from: string, to: string) {
  return sql`(SELECT generate_series(${from}::timestamptz, ${to}::timestamptz, interval '1 hour') AS at
        UNION SELECT (entry ->> 'applies_from')::timestamptz + steps.step
        FROM ${installationConfig} AS history
        CROSS JOIN LATERAL jsonb_array_elements(history.value) AS entry
        CROSS JOIN (VALUES (interval '-1 millisecond'), (interval '0'),
          (interval '1 millisecond')) AS steps(step)
        WHERE history.key = 'budget_time_zone_changes') AS g`;
}

/**
 * The month each instant falls in, where that month begins, the month named
 * there and 1 ms before it.
 */
async function grid(from: string, to: string): Promise<GridRow[]> {
  const start = budgetMonthStartInstant(sql`g.at`);
  return db
    .select({
      ...monthAt,
      start: utc(start),
      startKey: budgetMonthStart(start),
      keyBeforeStart: budgetMonthStart(
        sql`(${start}) - interval '1 millisecond'`,
      ),
    })
    .from(instants(from, to))
    .orderBy(sql`g.at`);
}

const nextMonth = (key: string) => {
  const day = new Date(`${key}T00:00:00Z`);
  day.setUTCMonth(day.getUTCMonth() + 1);
  return day.toISOString().slice(0, 10);
};

/**
 * What breaks "a month begins at the earliest instant named it, and every
 * instant from there to its end is named it": months never go back or skip
 * one, and each has one beginning.
 */
function monthFaults(rows: GridRow[]): string[] {
  const faults: string[] = [];
  const startOf = new Map<string, string>();
  let last: string | undefined;
  for (const row of rows) {
    const { at: iso, key, start } = row;
    if (start > iso) faults.push(`${iso} ${key}: begins later, ${start}`);
    if (row.startKey !== key) {
      faults.push(`${iso} ${key}: its start ${start} is ${row.startKey}`);
    }
    if (row.keyBeforeStart === key) {
      faults.push(`${iso} ${key}: also before its start ${start}`);
    }
    if (last !== undefined && key !== last && key !== nextMonth(last)) {
      faults.push(`${iso} ${key}: follows ${last}`);
    }
    if ((startOf.get(key) ?? start) !== start) {
      faults.push(`${iso} ${key}: begins at ${start} and ${startOf.get(key)}`);
    }
    startOf.set(key, start);
    last = key;
  }
  return faults;
}

/**
 * Saves each zone at its instant, then reads the grid. `moved` lists the
 * instants before a save whose month that save, or a later one, changed:
 * an account row already keyed by it.
 */
async function savedInTurn(
  saves: ReadonlyArray<readonly [string, string]>,
  from: string,
  to: string,
) {
  const before = new Map<string, string>();
  for (const [iso, zone] of saves) {
    for (const row of await db.select(monthAt).from(instants(from, iso))) {
      if (row.at < iso && !before.has(row.at)) before.set(row.at, row.key);
    }
    await at(iso, () => saveZone(zone));
  }
  const rows = await grid(from, to);
  const moved = rows
    .filter((row) => (before.get(row.at) ?? row.key) !== row.key)
    .map((row) => `${row.at}: ${before.get(row.at)} → ${row.key}`);
  expect(rows.length).toBeGreaterThan(2_000);
  return { faults: monthFaults(rows).slice(0, 5), moved: moved.slice(0, 5) };
}

describe("changes saved in turn, each once the one before is in force", () => {
  test("two in two months: the second does not move December's last hours, cut in UTC, into January", async () => {
    expect(
      await savedInTurn(
        [
          ["2026-12-17T03:00:00.000Z", "Asia/Seoul"],
          ["2027-01-10T03:00:00.000Z", "America/New_York"],
        ],
        "2026-11-01T00:00:00.000Z",
        "2027-03-15T00:00:00.000Z",
      ),
    ).toEqual({ faults: [], moved: [] });
    expect(await historyRow()).toEqual([
      { previous: "UTC", applies_from: "2027-01-01T00:00:00.000Z" },
      { previous: "Asia/Seoul", applies_from: "2027-01-31T15:00:00.000Z" },
    ]);
    expect(await changeRow()).toEqual({
      previous: "Asia/Seoul",
      applies_from: "2027-01-31T15:00:00.000Z",
    });
    // 05:00 on January 1st in Seoul, December's last hours in UTC.
    expect(await monthOf("2026-12-31T20:00:00.000Z")).toBe("2026-12-01");
    expect(await monthStartOf("2027-01-20T00:00:00.000Z")).toBe(
      "2027-01-01 00:00:00+00",
    );
    // Past 00:00 on February 1st in Seoul, still January 31st in New York.
    expect(await monthOf("2027-02-01T04:59:59.999Z")).toBe("2027-01-01");
    expect(await monthOf("2027-02-01T05:00:00.000Z")).toBe("2027-02-01");
  });

  test("three, east then west then east: UTC, Asia/Seoul, America/New_York, Pacific/Kiritimati", async () => {
    expect(
      await savedInTurn(
        [
          ["2026-12-17T03:00:00.000Z", "Asia/Seoul"],
          ["2027-01-10T03:00:00.000Z", "America/New_York"],
          ["2027-02-10T03:00:00.000Z", "Pacific/Kiritimati"],
        ],
        "2026-11-01T00:00:00.000Z",
        "2027-04-15T00:00:00.000Z",
      ),
    ).toEqual({ faults: [], moved: [] });
    expect(await historyRow()).toEqual([
      { previous: "UTC", applies_from: "2027-01-01T00:00:00.000Z" },
      { previous: "Asia/Seoul", applies_from: "2027-01-31T15:00:00.000Z" },
      {
        previous: "America/New_York",
        applies_from: "2027-03-01T05:00:00.000Z",
      },
    ]);
    expect(await monthOf("2026-12-31T20:00:00.000Z")).toBe("2026-12-01");
    expect(await monthOf("2027-02-01T04:00:00.000Z")).toBe("2027-01-01");
    // 00:00 on March 1st in New York is 19:00 on March 1st in Kiritimati.
    expect(await monthOf("2027-03-01T04:59:59.999Z")).toBe("2027-02-01");
    expect(await monthStartOf("2027-03-10T00:00:00.000Z")).toBe(
      "2027-03-01 05:00:00+00",
    );
    expect(await monthStartOf("2027-04-10T00:00:00.000Z")).toBe(
      "2027-03-31 10:00:00+00",
    );
  });

  test("a save in the hours a westward change adds to December cuts from that zone's 1st", async () => {
    await zoneInForce("Asia/Seoul");
    expect(
      await savedInTurn(
        [
          ["2026-12-10T00:00:00.000Z", "Etc/GMT+12"],
          // 08:00 on December 31st at UTC-12, 05:00 on January 1st in Seoul.
          ["2026-12-31T20:00:00.000Z", "Pacific/Kiritimati"],
          ["2027-01-15T00:00:00.000Z", "UTC"],
        ],
        "2026-11-01T00:00:00.000Z",
        "2027-03-15T00:00:00.000Z",
      ),
    ).toEqual({ faults: [], moved: [] });
    expect(await historyRow()).toEqual([
      { previous: "Asia/Seoul", applies_from: "2026-12-31T15:00:00.000Z" },
      { previous: "Etc/GMT+12", applies_from: "2027-01-01T12:00:00.000Z" },
      {
        previous: "Pacific/Kiritimati",
        applies_from: "2027-01-31T10:00:00.000Z",
      },
    ]);
    expect(await monthStartOf("2027-01-01T11:59:59.999Z")).toBe(
      "2026-11-30 15:00:00+00",
    );
    expect(await monthStartOf("2027-01-01T12:00:00.000Z")).toBe(
      "2027-01-01 12:00:00+00",
    );
    expect(await monthStartOf("2027-01-31T20:00:00.000Z")).toBe(
      "2027-01-01 12:00:00+00",
    );
  });

  test("March's clock changes: America/New_York to Europe/Berlin and back", async () => {
    await zoneInForce("America/New_York");
    expect(
      await savedInTurn(
        [
          ["2027-02-10T00:00:00.000Z", "Europe/Berlin"],
          ["2027-03-15T00:00:00.000Z", "America/New_York"],
        ],
        "2027-02-01T00:00:00.000Z",
        "2027-05-15T00:00:00.000Z",
      ),
    ).toEqual({ faults: [], moved: [] });
    expect(await historyRow()).toEqual([
      {
        previous: "America/New_York",
        applies_from: "2027-03-01T05:00:00.000Z",
      },
      // Daylight time in Berlin from March 28th.
      { previous: "Europe/Berlin", applies_from: "2027-03-31T22:00:00.000Z" },
    ]);
    // Daylight time in New York from March 14th.
    expect(await monthStartOf("2027-04-01T03:59:59.999Z")).toBe(
      "2027-03-01 05:00:00+00",
    );
    expect(await monthOf("2027-04-01T04:00:00.000Z")).toBe("2027-04-01");
  });

  test("November's clock changes: America/New_York to Europe/Berlin and back", async () => {
    await zoneInForce("America/New_York");
    expect(
      await savedInTurn(
        [
          ["2027-10-10T00:00:00.000Z", "Europe/Berlin"],
          ["2027-11-10T00:00:00.000Z", "America/New_York"],
        ],
        "2027-10-01T00:00:00.000Z",
        "2028-01-15T00:00:00.000Z",
      ),
    ).toEqual({ faults: [], moved: [] });
    expect(await historyRow()).toEqual([
      // New York keeps daylight time until November 7th.
      {
        previous: "America/New_York",
        applies_from: "2027-11-01T04:00:00.000Z",
      },
      { previous: "Europe/Berlin", applies_from: "2027-11-30T23:00:00.000Z" },
    ]);
    expect(await monthStartOf("2027-11-10T00:00:00.000Z")).toBe(
      "2027-11-01 04:00:00+00",
    );
    expect(await monthOf("2027-12-01T04:59:59.999Z")).toBe("2027-11-01");
    expect(await monthStartOf("2027-12-10T00:00:00.000Z")).toBe(
      "2027-12-01 05:00:00+00",
    );
  });

  test("a second save in the month a change waits replaces it in the history too", async () => {
    await at("2026-12-17T03:00:00.000Z", () => saveZone("Asia/Seoul"));
    await at("2026-12-20T03:00:00.000Z", () => saveZone("America/New_York"));
    expect(await historyRow()).toEqual([
      { previous: "UTC", applies_from: "2027-01-01T00:00:00.000Z" },
    ]);
  });
});

describe("the change an API older than the history wrote", () => {
  test("is read as the history's first, and the next save keeps it there", async () => {
    // What the save of Asia/Seoul on December 17th wrote.
    await db.insert(installationConfig).values([
      { key: "budget_time_zone", value: "Asia/Seoul" },
      {
        key: "budget_time_zone_change",
        value: { previous: "UTC", applies_from: "2027-01-01T00:00:00.000Z" },
      },
    ]);
    expect(await monthOf("2026-12-31T20:00:00.000Z")).toBe("2026-12-01");
    await at("2027-01-10T03:00:00.000Z", () => saveZone("America/New_York"));
    expect(await historyRow()).toEqual([
      { previous: "UTC", applies_from: "2027-01-01T00:00:00.000Z" },
      { previous: "Asia/Seoul", applies_from: "2027-01-31T15:00:00.000Z" },
    ]);
    expect(await monthOf("2026-12-31T20:00:00.000Z")).toBe("2026-12-01");
  });

  test("again in the month a change waits is the history's last row once, not a second", async () => {
    await at("2026-12-17T03:00:00.000Z", () => saveZone("Asia/Seoul"));
    // An older API's save of America/New_York on December 20th: the same
    // change, the zone in force being UTC still.
    await db
      .update(installationConfig)
      .set({
        value: { previous: "UTC", applies_from: "2027-01-01T00:00:00.000Z" },
      })
      .where(eq(installationConfig.key, "budget_time_zone_change"));
    await db
      .update(installationConfig)
      .set({ value: "America/New_York" })
      .where(eq(installationConfig.key, "budget_time_zone"));
    expect(await monthOf("2027-01-01T04:59:59.999Z")).toBe("2026-12-01");
    expect(await monthStartOf("2027-01-10T00:00:00.000Z")).toBe(
      "2027-01-01 05:00:00+00",
    );
    await at("2027-01-10T03:00:00.000Z", () => saveZone("Asia/Seoul"));
    expect(await historyRow()).toEqual([
      { previous: "UTC", applies_from: "2027-01-01T00:00:00.000Z" },
      {
        previous: "America/New_York",
        applies_from: "2027-02-01T05:00:00.000Z",
      },
    ]);
  });

  test("over the latest change alone still leaves the history's earlier ones cutting their months", async () => {
    await at("2026-12-17T03:00:00.000Z", () => saveZone("Asia/Seoul"));
    // An older API's save of America/New_York on January 10th.
    await db
      .update(installationConfig)
      .set({
        value: {
          previous: "Asia/Seoul",
          applies_from: "2027-01-31T15:00:00.000Z",
        },
      })
      .where(eq(installationConfig.key, "budget_time_zone_change"));
    await db
      .update(installationConfig)
      .set({ value: "America/New_York" })
      .where(eq(installationConfig.key, "budget_time_zone"));
    expect(await monthOf("2026-12-31T20:00:00.000Z")).toBe("2026-12-01");
    expect(await monthOf("2027-02-01T04:00:00.000Z")).toBe("2027-01-01");
    expect(
      monthFaults(
        await grid("2026-11-01T00:00:00.000Z", "2027-03-15T00:00:00.000Z"),
      ),
    ).toEqual([]);
    await at("2027-02-10T03:00:00.000Z", () => saveZone("Pacific/Kiritimati"));
    expect(await historyRow()).toEqual([
      { previous: "UTC", applies_from: "2027-01-01T00:00:00.000Z" },
      { previous: "Asia/Seoul", applies_from: "2027-01-31T15:00:00.000Z" },
      {
        previous: "America/New_York",
        applies_from: "2027-03-01T05:00:00.000Z",
      },
    ]);
  });
});

test("a zone the database does not know is refused and nothing is written", async () => {
  expect(await saveZone("Mars/Olympus_Mons")).toEqual({
    changed: false,
    unknownTimeZone: "Mars/Olympus_Mons",
  });
  expect(
    await db.select({ key: installationConfig.key }).from(installationConfig),
  ).toEqual([]);
});
