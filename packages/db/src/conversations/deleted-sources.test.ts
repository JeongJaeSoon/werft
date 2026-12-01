import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { lockedDeletedSource } from "./deleted-sources.ts";

let client: PGlite;
let db: Database;
let sent: { query: string; params: unknown[] }[];

beforeEach(async () => {
  client = await migratedPGlite();
  sent = [];
  db = drizzle(client, {
    schema,
    logger: {
      logQuery(query: string, params: unknown[]) {
        sent.push({ query, params });
      },
    },
  }) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

test("each source's mark lock is taken in one order, whatever order the set names them", async () => {
  const workspaceId = randomUUID();
  const at = (team_id: string, channel_id: string, ts: string) => ({
    team_id,
    channel_id,
    ts,
  });

  await db.transaction((tx) =>
    lockedDeletedSource(tx, {
      workspaceId,
      sessionId: null,
      sources: {
        direct: [
          at("T0B", "C0A", "600.000001"),
          at("T0A", "C0B", "600.000003"),
          at("T0A", "C0A1", "600.000001"),
          at("T0", "CC1", "600.000001"),
        ],
        inherited: [
          at("T0A", "C0A", "999999999.000002"),
          at("T0A", "C0AA", "600.000001"),
          at("T0A", "C0A", "1000000000.000002"),
          at("T0A", "C0A", "1000000000.000001"),
          at("T0B", "C0A", "600.000001"),
          at("T0C", "C1", "600.000001"),
        ],
      },
      throughTurn: null,
    }),
  );

  // The statement as a whole: one that kept the keys and took no lock reads
  // as another.
  const MARK_LOCK =
    "SELECT pg_advisory_xact_lock(hashtext('slack_source_marks'), hashtext(concat_ws('|', $1::text, $2::text, $3::text, $4::text)))";
  const text = sent.map(({ query }) => query.replace(/\s+/g, " ").trim());
  const locked = sent
    .filter((_, i) => text[i] === MARK_LOCK)
    .map(({ params }) => params.join("|"));
  // Every lock is held before the deleted sources are read.
  const read = text.findIndex((query) =>
    query.includes("FROM deleted_sources"),
  );
  expect(read).toBeGreaterThan(text.lastIndexOf(MARK_LOCK));
  expect(locked).toEqual([
    `${workspaceId}|T0A|C0A1|600.000001`,
    `${workspaceId}|T0A|C0AA|600.000001`,
    `${workspaceId}|T0A|C0A|1000000000.000001`,
    `${workspaceId}|T0A|C0A|1000000000.000002`,
    `${workspaceId}|T0A|C0A|999999999.000002`,
    `${workspaceId}|T0A|C0B|600.000003`,
    `${workspaceId}|T0B|C0A|600.000001`,
    `${workspaceId}|T0C|C1|600.000001`,
    `${workspaceId}|T0|CC1|600.000001`,
  ]);
});
