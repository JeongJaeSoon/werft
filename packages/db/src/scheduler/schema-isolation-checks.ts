import {
  ISOLATION_CHECK_KIND_VALUES,
  ISOLATION_CHECK_REASON_VALUES,
  ISOLATION_CHECK_VERDICT_VALUES,
  type IsolationCheckKind,
  type IsolationCheckReason,
  type IsolationCheckVerdict,
} from "@werft-ai/contracts";
import type { IsolationCheckDetails } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  check,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sqlLiterals } from "../sql-literals.ts";

// What each isolation check of the installation found. Rows are added and
// never changed. The newest row of a kind is the one that counts.
export const isolationChecks = pgTable(
  "isolation_checks",
  {
    id: uuid().primaryKey().defaultRandom(),
    kind: text().$type<IsolationCheckKind>().notNull(),
    checkedAt: timestamp("checked_at", { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    // For `docker`, a hash of the Docker settings when the check began; for
    // `worker`, the Werft version whose chart ran it.
    fingerprint: text().notNull(),
    verdict: text().$type<IsolationCheckVerdict>().notNull(),
    reasonCodes: text("reason_codes")
      .array()
      .$type<IsolationCheckReason[]>()
      .notNull(),
    // Names and ports, never an address of the cluster's.
    details: jsonb().$type<IsolationCheckDetails>().notNull().default({}),
    // The node's name, for the operator's logs and the next check's choice of
    // another node. No API shows it.
    node: text(),
    // The Job Pod a `worker` result was read from, so it is stored once.
    podUid: text("pod_uid"),
  },
  (table) => [
    index("isolation_checks_kind_idx").on(table.kind, table.checkedAt),
    uniqueIndex("isolation_checks_pod_idx")
      .on(table.podUid)
      .where(sql`${table.podUid} IS NOT NULL`),
    check(
      "isolation_checks_kind_check",
      sql`${table.kind} IN (${sqlLiterals(ISOLATION_CHECK_KIND_VALUES)})`,
    ),
    check(
      "isolation_checks_verdict_check",
      sql`${table.verdict} IN (${sqlLiterals(ISOLATION_CHECK_VERDICT_VALUES)})`,
    ),
    check(
      "isolation_checks_reason_codes_check",
      sql`${table.reasonCodes} <@ ARRAY[${sqlLiterals(ISOLATION_CHECK_REASON_VALUES)}]::text[]`,
    ),
    // A pass has no reason against it, and nothing else goes without one.
    check(
      "isolation_checks_passed_check",
      sql`(${table.verdict} = 'passed') = (cardinality(${table.reasonCodes}) = 0)`,
    ),
  ],
);
