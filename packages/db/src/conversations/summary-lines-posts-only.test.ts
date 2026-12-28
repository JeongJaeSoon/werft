import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type ChannelSummaryLineId,
  conversationIdSchema,
} from "@werft-ai/contracts";
import { CHANNEL_SUMMARY_HISTORY_MS } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  createPostgresChannelSummaryStore,
  pruneChannelSummaryHistory,
} from "./channel-summaries.ts";
import {
  createPostgresJudgmentContexts,
  createPostgresTopicTurnContexts,
} from "./context-fragments.ts";

let client: PGlite;
let db: Database;
let place: { workspaceId: string; teamId: string; channelId: string };
const agentId = randomUUID();

beforeAll(async () => {
  client = await migratedPGlite();
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);
afterAll(() => client.close());
beforeEach(() => {
  place = {
    workspaceId: randomUUID(),
    teamId: "T0SUM",
    channelId: `C0${randomUUID().slice(0, 8).toUpperCase()}`,
  };
});

const store = () => createPostgresChannelSummaryStore(db);
const texts = async () =>
  (await store().read(place))?.lines.map(({ text }) => text) ?? [];

/** A line as an image that does not know `posts_only` writes one. */
async function unmarked(text: string, version: number) {
  const id = randomUUID();
  const at = [place.workspaceId, place.teamId, place.channelId];
  await client.query(
    `INSERT INTO channel_summaries (workspace_id, team_id, channel_id, version)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (workspace_id, team_id, channel_id) DO UPDATE SET version = $4`,
    [...at, version],
  );
  await client.query(
    `INSERT INTO channel_summary_versions (workspace_id, team_id, channel_id, version)
     VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
    [...at, version],
  );
  await client.query(
    `INSERT INTO channel_summary_lines (id, origin_id, workspace_id, team_id,
       channel_id, text, written_by_agent_id, from_version)
     VALUES ($1, $1, $2, $3, $4, $5, $6, $7)`,
    [id, ...at, text, agentId, version],
  );
  return id as ChannelSummaryLineId;
}

const add = (text: string, expectedVersion: number) =>
  store().append({
    place,
    expectedVersion,
    agentId,
    lines: [
      {
        text,
        sources: [
          {
            inputId: null,
            place: {
              teamId: place.teamId,
              channelId: place.channelId,
              ts: `${1_700_000_000 + expectedVersion}.000100`,
            },
          },
        ],
      },
    ],
  });

test("a line not known to be of posts alone is in no read, whenever it was written", async () => {
  await unmarked("before the update", 1);
  expect(await texts()).toEqual([]);
  expect(await add("said in the channel", 1)).toMatchObject({
    outcome: "written",
    version: 2,
  });
  expect(await texts()).toEqual(["said in the channel"]);
  await unmarked("by the other image, during the update", 3);
  expect(await texts()).toEqual(["said in the channel"]);
});

test("neither a turn nor a judgment is given one, and the next lines are written without it", async () => {
  const conversationId = conversationIdSchema.parse(randomUUID());
  await db.insert(schema.conversations).values({
    id: conversationId,
    workspaceId: place.workspaceId,
    agentId,
    kind: "channel",
    teamId: place.teamId,
    channelId: place.channelId,
  });
  await unmarked("before the update", 1);
  await add("said in the channel", 1);
  const ref = { workspaceId: place.workspaceId, agentId, conversationId };
  const judged = await createPostgresJudgmentContexts(db).assemble(ref, {
    instructions: "",
    current: [],
  });
  const shown = await createPostgresTopicTurnContexts(
    db,
    async () => "internal",
  ).channelSummary(ref);
  for (const read of [judged, shown]) {
    expect(JSON.stringify(read)).toContain("said in the channel");
    expect(JSON.stringify(read)).not.toContain("before the update");
  }
});

test("one is folded into no line, and a fold of posts alone is read", async () => {
  const old = await unmarked("before the update", 1);
  const first = await add("one", 1);
  const second = await add("two", 2);
  if (first.outcome !== "written" || second.outcome !== "written") {
    throw new Error("not written");
  }
  const lineIds = [...first.lineIds, ...second.lineIds];
  const fold = (ids: ChannelSummaryLineId[]) =>
    store().fold({
      place,
      expectedVersion: 3,
      agentId,
      lineIds: ids,
      text: "one and two",
    });
  expect(await fold([old, ...lineIds])).toEqual({
    outcome: "line_not_found",
    lineId: old,
  });
  expect(await fold(lineIds)).toMatchObject({ outcome: "written" });
  expect(await texts()).toEqual(["one and two"]);
});

test("an unmarked line is folded by itself neither", async () => {
  const old = await unmarked("before the update", 1);
  expect(
    await store().fold({
      place,
      expectedVersion: 1,
      agentId,
      lineIds: [old],
      text: "again",
    }),
  ).toEqual({ outcome: "line_not_found", lineId: old });
});

test("going back to an earlier version brings none back, but does the others", async () => {
  await unmarked("before the update", 1);
  await add("said in the channel", 1);
  await add("said later", 2);
  for (const [toVersion, left] of [
    [2, ["said in the channel"]],
    [1, []],
    [2, ["said in the channel"]],
  ] as const) {
    const now = await store().read(place);
    expect(
      await store().revert({
        place,
        toVersion,
        expectedVersion: now?.version as number,
        agentId,
      } as never),
    ).toMatchObject({ outcome: "written" });
    expect(await texts()).toEqual([...left]);
  }
});

test("the next line written ends one, and the history's end deletes it", async () => {
  await unmarked("before the update", 1);
  await add("said in the channel", 1);
  const stored = async () =>
    (
      await client.query<{ text: string }>(
        `SELECT text FROM channel_summary_lines WHERE channel_id = $1 ORDER BY text`,
        [place.channelId],
      )
    ).rows.map(({ text }) => text);
  expect(await stored()).toEqual(["before the update", "said in the channel"]);
  const pruned = (after: number) =>
    pruneChannelSummaryHistory(db, {
      limit: 1_000,
      dryRun: false,
      now: new Date(Date.now() + after),
    });
  await pruned(CHANNEL_SUMMARY_HISTORY_MS - 60_000);
  expect(await stored()).toHaveLength(2);
  await pruned(CHANNEL_SUMMARY_HISTORY_MS + 60_000);
  expect(await stored()).toEqual(["said in the channel"]);
});
