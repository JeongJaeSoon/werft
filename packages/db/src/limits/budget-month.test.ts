import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { BudgetChoice } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { budgetAccounts, installationConfig } from "../schema.ts";
import { createPostgresInstallationConfigStore } from "../sessions/installation-config.ts";
import { createBudgetLedger } from "../testing/budget-ledger.ts";
import { saveBudgetLimit } from "./budget-accounts.ts";
import {
  budgetMonthStart,
  budgetMonthStartInstant,
  budgetNextMonthStart,
  pendingBudgetTimeZoneChange,
} from "./budget-month.ts";

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  // Teams, workspaces and receipts' owners are not under test.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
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
      userId: crypto.randomUUID(),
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

test("a zone the database does not know is refused and nothing is written", async () => {
  expect(await saveZone("Mars/Olympus_Mons")).toEqual({
    changed: false,
    unknownTimeZone: "Mars/Olympus_Mons",
  });
  expect(
    await db.select({ key: installationConfig.key }).from(installationConfig),
  ).toEqual([]);
});
