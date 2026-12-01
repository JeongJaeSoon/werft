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
  const at = (channel_id: string, ts: string) => ({
    team_id: "T0LOCKS",
    channel_id,
    ts,
  });

  await db.transaction((tx) =>
    lockedDeletedSource(tx, {
      workspaceId,
      sessionId: null,
      sources: {
        direct: [at("C0B", "600.000001"), at("C0A", "600.000003")],
        inherited: [at("C0A", "600.000002"), at("C0B", "600.000001")],
      },
      throughTurn: null,
    }),
  );

  const locked = sent
    .filter(({ query }) => query.includes("'slack_source_marks'"))
    .map(({ params }) => params.join("|"));
  expect(locked).toEqual([
    `${workspaceId}|T0LOCKS|C0A|600.000002`,
    `${workspaceId}|T0LOCKS|C0A|600.000003`,
    `${workspaceId}|T0LOCKS|C0B|600.000001`,
  ]);
});
