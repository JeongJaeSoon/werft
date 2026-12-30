import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { type SQL, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { sessions } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { joinFixtureTeam } from "../testing/fixture-team.ts";
import { idOf, person } from "../testing/people.ts";
import { makeFixtureRelease, releaseAgent } from "../testing/spec-pins.ts";
import { uuidIn } from "./conversation-visibility.ts";
import { agentUsable } from "./relations.ts";
import { sessionShownTo } from "./session-shares.ts";
import { sessionShownToPerson } from "./session-shown-to-person.ts";

// One rule in two forms: of a viewer read before, and of a person a statement
// reads. Every place, share and person, each asked of both.

const ws = randomUUID();
const installation = randomUUID();
const PLACES = ["none", "public", "private", "own dm", "other dm"] as const;
const SHARES = [
  "none",
  "workspace",
  "private",
  "private_channel",
  "people",
  "team",
] as const;
const MADE = ["plain", "handed", "hidden", "code channel"] as const;

let client: PGlite;
let db: Database;
let agentId: string;
let release: string;
const people: Record<string, string> = {};
const conversations: Record<string, string> = {};
let teamId = "";
let codeChannel = "";

const run = (text: string, values: unknown[] = []) =>
  client.query(text, values);

beforeAll(async () => {
  client = await migratedPGlite();
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
  release = await makeFixtureRelease(db, { workspaceId: ws });
  ({ agentId } = await releaseAgent(db, release));
  for (const who of ["creator", "insider", "member", "teammate"]) {
    people[who] = idOf(await person(db, ws, "member"));
  }
  people.owner = idOf(await person(db, ws, "owner"));
  await joinFixtureTeam(db, ws, people.insider as string, "member");
  teamId = randomUUID();
  await run(
    "INSERT INTO member_teams (id, workspace_id, name) VALUES ($1, $2, 'named team')",
    [teamId, ws],
  );
  await run(
    "INSERT INTO member_team_members (id, team_id, workspace_id, user_id, role) VALUES (gen_random_uuid(), $1, $2, $3, 'member')",
    [teamId, ws, people.teammate],
  );
  await run(
    "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, 'A0APP', 'T0ACME')",
    [installation, ws],
  );
  for (const [place, kind, channel, whose] of [
    ["public", "public_channel", "C0PUB", null],
    ["private", "private_channel", "C0PRIV", null],
    ["code", "private_channel", "C0CODE", null],
    ["own dm", "dm", null, people.member],
    ["other dm", "dm", null, people.creator],
  ] as const) {
    const id = randomUUID();
    conversations[place] = id;
    await run(
      "INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id, channel_id, person_user_id) VALUES ($1, $2, $3, $4, $5, $6, $7)",
      [
        id,
        ws,
        agentId,
        kind === "dm" ? "dm" : "channel",
        kind === "dm" ? null : "T0ACME",
        channel,
        whose,
      ],
    );
    if (kind === "dm") continue;
    await run(
      `INSERT INTO surface_bindings (id, workspace_id, agent_id, installation_id, external_surface_id, surface_kind, mode, ceiling_actions, ceiling_disclosure, membership, status)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, 'on', '{}', 'full', 'joined', 'ready')`,
      [ws, agentId, installation, channel, kind],
    );
  }
  codeChannel = conversations.code as string;
}, 60_000);

afterAll(() => client.close());

async function session(
  place: (typeof PLACES)[number],
  share: (typeof SHARES)[number],
  from: string | null = null,
) {
  const id = randomUUID();
  await run(
    `INSERT INTO sessions (id, owner_id, workspace_id, repository_mode, agent_release_id, created_by_user_id, parent_conversation_id, handed_from_session_id, handed_by_agent_id, handed_share_scope)
     VALUES ($1, $2::text, $2::uuid, 'none', $3, $4, $5, $6, $7, $8)`,
    [
      id,
      ws,
      release,
      people.creator,
      place === "none" ? null : conversations[place],
      from,
      from === null ? null : agentId,
      from === null || share === "none" ? null : share,
    ],
  );
  if (share !== "none") {
    await run(
      "INSERT INTO session_shares (session_id, owner_id, workspace_id, scope, revision) VALUES ($1, $2::text, $2::uuid, $3, 1)",
      [id, ws, share],
    );
  }
  if (share === "people" || share === "team") {
    await run(
      "INSERT INTO session_share_targets (id, workspace_id, session_id, user_id, team_id) VALUES (gen_random_uuid(), $1, $2, $3, $4)",
      [
        ws,
        id,
        share === "people" ? people.member : null,
        share === "team" ? teamId : null,
      ],
    );
  }
  return id;
}

async function made(
  how: (typeof MADE)[number],
  place: (typeof PLACES)[number],
  share: (typeof SHARES)[number],
) {
  if (how === "handed") {
    return session("none", "private", await session(place, share));
  }
  const id = await session(place, share);
  if (how === "hidden") {
    await run(
      "INSERT INTO hidden_sessions (session_id, hidden_id, relation) VALUES ($1, gen_random_uuid(), 'own')",
      [id],
    );
  }
  if (how === "code channel") {
    await run(
      `INSERT INTO code_channels (id, workspace_id, agent_id, session_id, installation_id, origin_link_id, origin_channel_id, origin_thread_ts, origin_private, requested_slack_user_id, locale, state, channel_id, conversation_id, link_id, opened_at)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, gen_random_uuid(), 'C0PRIV', '900.1', true, 'U1', 'en', 'open', gen_random_uuid()::text, $5, gen_random_uuid(), now())`,
      [ws, agentId, id, installation, codeChannel],
    );
  }
  return id;
}

const PRESENT = [[], ["private"], ["private", "code"]] as const;

test("[보안] a person a statement reads is shown just what they are shown as a viewer", async () => {
  const ids: string[] = [];
  const named = new Map<string, string>();
  for (const how of MADE)
    for (const place of PLACES)
      for (const share of SHARES) {
        const id = await made(how, place, share);
        ids.push(id);
        named.set(id, `${how}, ${place}, ${share}`);
      }
  const shown = async (of: SQL) =>
    rowsOf<{ id: string }>(
      await db.execute(
        sql`SELECT ${sessions.id} AS id FROM ${sessions}
          WHERE ${sessions.id} = ANY(${sql.param(ids)}::uuid[]) AND ${of}`,
      ),
    ).map(({ id }) => named.get(id));
  const asPerson = async (userId: string, privateChannels: string[]) =>
    rowsOf<{ id: string }>(
      await db.execute(sql`
        SELECT asked.id FROM unnest(${sql.param(ids)}::uuid[]) AS asked (id)
        CROSS JOIN (SELECT ${userId}::uuid AS user_id) m
        WHERE ${sessionShownToPerson(db, {
          sessionId: sql`asked.id`,
          userId: sql`m.user_id`,
          presentIn: (conversationId) =>
            uuidIn(conversationId, privateChannels),
        })}`),
    ).map(({ id }) => named.get(id));
  let some = 0;
  for (const closed of [false, true]) {
    if (closed) {
      await run(
        "INSERT INTO agent_usage (agent_id, workspace_id, scope) VALUES ($1, $2, 'private')",
        [agentId, ws],
      );
    }
    for (const [who, userId] of Object.entries(people)) {
      const [use] = rowsOf<{ usable: boolean }>(
        await db.execute(
          sql`SELECT ${agentUsable(db, ws, { userId, keyAgentId: null }, sql`${agentId}::uuid`)} AS usable`,
        ),
      );
      for (const present of PRESENT) {
        const privateChannels = present.map(
          (place) => conversations[place] as string,
        );
        const viewed = await shown(
          sessionShownTo(db, {
            userId,
            apiKeyId: null,
            agentIds: use?.usable ? [agentId] : [],
            privateChannels,
          }),
        );
        expect({
          who,
          closed,
          present,
          shown: (await asPerson(userId, privateChannels)).sort(),
        }).toEqual({ who, closed, present, shown: viewed.sort() });
        if (viewed.length > 0 && viewed.length < ids.length) some += 1;
      }
    }
  }
  expect(some).toBeGreaterThan(20);
}, 60_000);
