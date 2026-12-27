import { afterEach, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresSessionReader,
  createPostgresSessionUnitOfWork,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  SLACK_CHANNEL,
  slackAcceptanceStage,
  slackStart,
} from "../testing/slack-acceptance.ts";

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterEach(async () => {
  await client.close();
});

test("a session and turns started in Slack say where, for the service to name; the response field stays null", async () => {
  const s = await slackAcceptanceStage(db);
  const made = await createPostgresSessionUnitOfWork(db).acceptInputAtomic(
    slackStart(s),
  );
  if (made.outcome !== "accepted") throw new Error(made.outcome);
  const sessionId = made.response.session_id;
  const reader = createPostgresSessionReader(db);
  const owner = s.caller.ownerId;
  const place = { agentId: s.agentId, channelId: SLACK_CHANNEL };

  const session = await reader.getSession(owner, sessionId);
  expect(session?.slackPlace).toEqual(place);
  expect(session?.slack_channel).toBeNull();

  const listed = await reader.listSessions(
    owner,
    { limit: 10 } as Parameters<typeof reader.listSessions>[1],
    { userId: s.userId, apiKeyId: null, agentIds: [s.agentId] },
  );
  expect(listed.items.map((item) => item.slackPlace)).toEqual([place]);

  const turns = await reader.listTurns(owner, sessionId, { limit: 10 });
  expect(turns?.items.map((turn) => turn.slackPlace)).toEqual([place]);
  expect(turns?.items.map((turn) => turn.slack_channel)).toEqual([null]);

  const turn = await reader.getTurn(owner, sessionId, "1");
  expect(turn?.slackPlace).toEqual(place);
});

test("[보안] a session is closed to guests when its start says so, and only then, with the channels it is told of", async () => {
  for (const channels of [undefined, null, [], ["C0READ", "C0MORE"]]) {
    const closed =
      channels === undefined ? {} : { closedToGuests: { channels } };
    const s = await slackAcceptanceStage(db);
    const made = await createPostgresSessionUnitOfWork(db).acceptInputAtomic({
      ...slackStart(s),
      ...closed,
    });
    if (made.outcome !== "accepted") throw new Error(made.outcome);
    const { rows } = await client.query(
      "SELECT closed_to_guests, told_channel_ids FROM sessions WHERE id = $1",
      [made.response.session_id],
    );
    expect(rows).toEqual([
      {
        closed_to_guests: channels !== undefined,
        told_channel_ids: channels ?? null,
      },
    ]);
  }
});

test("a session keeps what a search found of its first message, and nothing when there was none", async () => {
  const foundBySearch = {
    history: [],
    search: [{ id: "C0PRODUCT", name: "product" }],
    found_at: "2026-12-03T04:12:00.000Z",
  };
  for (const found of [{}, { foundBySearch }]) {
    const s = await slackAcceptanceStage(db);
    const made = await createPostgresSessionUnitOfWork(db).acceptInputAtomic({
      ...slackStart(s),
      ...found,
    });
    if (made.outcome !== "accepted") throw new Error(made.outcome);
    const { rows } = await client.query(
      "SELECT found_by_search FROM sessions WHERE id = $1",
      [made.response.session_id],
    );
    expect(rows).toEqual([
      { found_by_search: "foundBySearch" in found ? foundBySearch : null },
    ]);
  }
});

test("a turn a Slack bot asked for says which, its Slack message kept or not; a person's names none", async () => {
  const s = await slackAcceptanceStage(db);
  const made = await createPostgresSessionUnitOfWork(db).acceptInputAtomic(
    slackStart(s),
  );
  if (made.outcome !== "accepted") throw new Error(made.outcome);
  const sessionId = made.response.session_id;
  const read = async () => {
    const turn = await createPostgresSessionReader(db).getTurn(
      s.caller.ownerId,
      sessionId,
      "1",
    );
    return turn?.slackBot;
  };
  expect(await read()).toBeNull();
  // The platform's rerun of a cut-off turn drops the message, not who asked.
  await db.execute(sql`
    UPDATE turns SET slack_message = NULL, requester_kind = 'slack_bot',
      requester_id = 'U0BOT' WHERE session_id = ${sessionId}::uuid`);
  expect(await read()).toEqual({ agentId: s.agentId, userId: "U0BOT" });
});

test("a turn that did not come from Slack has no place", async () => {
  const s = await slackAcceptanceStage(db);
  const made = await createPostgresSessionUnitOfWork(db).acceptInputAtomic(
    slackStart(s),
  );
  if (made.outcome !== "accepted") throw new Error(made.outcome);
  const sessionId = made.response.session_id;
  await db.execute(sql`
    UPDATE turns SET slack_message = NULL WHERE session_id = ${sessionId}::uuid`);
  const reader = createPostgresSessionReader(db);
  const turn = await reader.getTurn(s.caller.ownerId, sessionId, "1");
  expect(turn?.slackPlace).toBeNull();
  const session = await reader.getSession(s.caller.ownerId, sessionId);
  expect(session?.slackPlace).toBeNull();
});
