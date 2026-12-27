// Who an agent may call in its work's thread: those of the company who wrote.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  type AskingWorld,
  askingWorld,
  toldPerson,
} from "../testing/asking-session.ts";
import { idOf } from "../testing/people.ts";
import { createPostgresThreadPeopleReader } from "./thread-people.ts";

let client: PGlite;
let db: Database;
let world: AskingWorld;

const SESSION = randomUUID();
const AGENT = randomUUID();
const CHANNEL = "C0PEOPLE";
const THREAD = "900.000100";
const slackIdOf = (userId: string) => `U${userId.slice(0, 8).toUpperCase()}`;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await askingWorld(db);
}, 60_000);

afterAll(() => client.close());

test("those of the company who wrote in the thread, latest first, and nobody of another thread or company", async () => {
  const opener = idOf(await toldPerson(db, world, "member"));
  const later = idOf(await toldPerson(db, world, "member"));
  const guest = idOf(await toldPerson(db, world, "guest"));
  const elsewhere = idOf(await toldPerson(db, world, "member"));
  await client.query(
    `INSERT INTO slack_people_kinds (installation_id, slack_user_id, kind, seen_at)
     VALUES ($1, 'U0UNLINKED', 'member', now())`,
    [world.installationId],
  );
  const reader = createPostgresThreadPeopleReader(db);
  expect(await reader.peopleInThread(SESSION)).toBeNull();

  // Only the rows the reader joins.
  await client.exec("SET session_replication_role = replica");
  await client.query(
    `INSERT INTO session_links (id, workspace_id, owner_id, session_id,
       installation_id, surface_binding_id, surface_ref, channel_id,
       thread_id, opened_by_ts, agent_id, release_id, created_by)
     VALUES (gen_random_uuid(), $1, 'owner', $2, $3, gen_random_uuid(), 'ref',
       $4, $5, $5, $6, 'release', $7)`,
    [
      world.workspaceId,
      SESSION,
      world.installationId,
      CHANNEL,
      THREAD,
      AGENT,
      opener,
    ],
  );
  expect(await reader.peopleInThread(SESSION)).toEqual([]);

  const team = (
    await client.query<{ team_id: string }>(
      "SELECT team_id FROM slack_installations WHERE id = $1",
      [world.installationId],
    )
  ).rows[0]?.team_id;
  const topic = async (thread: string) => {
    const id = randomUUID();
    await client.query(
      `INSERT INTO conversation_topics (id, workspace_id, agent_id,
         conversation_id, conversation_kind, slack_team_id, slack_channel_id,
         slack_thread_ts)
       VALUES ($1, $2, $3, gen_random_uuid(), 'channel', $4, $5, $6)`,
      [id, world.workspaceId, AGENT, team, CHANNEL, thread],
    );
    return id;
  };
  let seq = 0;
  const wrote = (topicId: string, kind: string, id: string) =>
    client.query(
      `INSERT INTO conversation_inputs (id, workspace_id, agent_id, topic_id,
         seq, slack_team_id, slack_channel_id, slack_ts, requester_kind,
         requester_id, turn_id, received_at)
       VALUES (gen_random_uuid(), $1, $2, $3, $4::int, $5, $6,
         '950.' || $4::int, $7, $8, $4::int,
         timestamptz '2026-01-01 00:00Z' + make_interval(mins => $4::int))`,
      [world.workspaceId, AGENT, topicId, ++seq, team, CHANNEL, kind, id],
    );
  const here = await topic(THREAD);
  await wrote(here, "user", opener);
  await wrote(here, "slack_user", slackIdOf(later));
  await wrote(here, "slack_user", "U0UNLINKED");
  await wrote(here, "slack_user", slackIdOf(guest));
  await wrote(here, "slack_bot", "U0BOT");
  await wrote(here, "user", opener);
  await wrote(await topic("901.000100"), "user", elsewhere);

  expect(await reader.peopleInThread(SESSION)).toMatchObject([
    {
      slackUserId: slackIdOf(opener),
      name: expect.any(String),
      opener: true,
      lastWroteAt: new Date("2026-01-01T00:06:00Z"),
    },
    { slackUserId: "U0UNLINKED", name: null, opener: false },
    { slackUserId: slackIdOf(later), opener: false },
  ]);
});
