import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { type SQL, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { oneRead } from "../one-read.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { sessions } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { joinFixtureTeam } from "../testing/fixture-team.ts";
import { idOf, person } from "../testing/people.ts";
import { makeFixtureRelease, releaseAgent } from "../testing/spec-pins.ts";
import { uuidIn } from "./conversation-visibility.ts";
import { agentUsable } from "./relations.ts";
import {
  createPostgresSessionShareStore,
  sessionShownTo,
} from "./session-shares.ts";
import { sessionShownToPerson } from "./session-shown-to-person.ts";

// One rule in two forms: of a viewer read before, asked of one statement and of
// many sessions together, and of a person a statement reads. Every place, share and person, each asked of both, of an agent's own
// work and of work another agent handed it.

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
const MADE = [
  "plain",
  "handed by a session",
  "handed in a talk",
  "hidden",
  "code channel",
  // Neither narrows whom a member's page shows it to.
  "kept from guests",
] as const;
type Place = (typeof PLACES)[number];
type Share = (typeof SHARES)[number];
type Agent = { id: string; release: string; at: Record<string, string> };

let client: PGlite;
let db: Database;
let worker: Agent;
let giver: Agent;
const people: Record<string, string> = {};
let teamId = "";

const run = (text: string, values: unknown[] = []) =>
  client.query(text, values);

/** An agent, with a conversation of its own in every place. */
async function agent(name: string): Promise<Agent> {
  const release = await makeFixtureRelease(db, { workspaceId: ws });
  const { agentId: id } = await releaseAgent(db, release);
  const at: Record<string, string> = {};
  for (const [place, kind, whose] of [
    ["public", "public_channel", null],
    ["private", "private_channel", null],
    ["code", "private_channel", null],
    ["own dm", "dm", people.member],
    ["other dm", "dm", people.creator],
  ] as const) {
    const conversation = randomUUID();
    at[place] = conversation;
    const channel = kind === "dm" ? null : `C0${name}${place}`;
    await run(
      "INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id, channel_id, person_user_id) VALUES ($1, $2, $3, $4, $5, $6, $7)",
      [
        conversation,
        ws,
        id,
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
      [ws, id, installation, channel, kind],
    );
  }
  return { id, release, at };
}

beforeAll(async () => {
  client = await migratedPGlite();
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
  for (const who of ["creator", "insider", "member", "teammate"]) {
    people[who] = idOf(await person(db, ws, "member"));
  }
  people.owner = idOf(await person(db, ws, "owner"));
  await run(
    "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, 'A0APP', 'T0ACME')",
    [installation, ws],
  );
  worker = await agent("worker");
  giver = await agent("giver");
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
}, 60_000);

afterAll(() => client.close());

/** A session of `of`; one handed on is in a conversation of who handed it. */
async function session(
  of: Agent,
  place: Place,
  share: Share,
  handed: { by: Agent; from: string | null } | null = null,
) {
  const id = randomUUID();
  await run(
    `INSERT INTO sessions (id, owner_id, workspace_id, repository_mode, agent_release_id, created_by_user_id, parent_conversation_id, handed_from_session_id, handed_by_agent_id, handed_share_scope)
     VALUES ($1, $2::text, $2::uuid, 'none', $3, $4, $5, $6, $7, $8)`,
    [
      id,
      ws,
      of.release,
      people.creator,
      place === "none" ? null : (handed?.by ?? of).at[place],
      handed?.from ?? null,
      handed?.by.id ?? null,
      handed === null || share === "none" ? null : share,
    ],
  );
  if (share !== "none") {
    await run(
      "INSERT INTO session_shares (session_id, owner_id, workspace_id, scope, revision) VALUES ($1, $2::text, $2::uuid, $3, 1)",
      [id, ws, handed === null ? share : "private"],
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

async function made(how: (typeof MADE)[number], place: Place, share: Share) {
  if (how === "handed by a session") {
    const from = await session(giver, place, share);
    return session(worker, place, "workspace", { by: giver, from });
  }
  if (how === "handed in a talk") {
    return session(worker, place, share, { by: giver, from: null });
  }
  const id = await session(worker, place, share);
  if (how === "hidden") {
    await run(
      "INSERT INTO hidden_sessions (session_id, hidden_id, relation) VALUES ($1, gen_random_uuid(), 'own')",
      [id],
    );
  }
  if (how === "kept from guests") {
    await run(
      "UPDATE sessions SET closed_to_guests = true, stays_private = true WHERE id = $1",
      [id],
    );
  }
  if (how === "code channel") {
    await run(
      `INSERT INTO code_channels (id, workspace_id, agent_id, session_id, installation_id, origin_link_id, origin_channel_id, origin_thread_ts, origin_private, requested_slack_user_id, locale, state, channel_id, conversation_id, link_id, opened_at)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, gen_random_uuid(), 'C0PRIV', '900.1', true, 'U1', 'en', 'open', gen_random_uuid()::text, $5, gen_random_uuid(), now())`,
      [ws, worker.id, id, installation, worker.at.code],
    );
  }
  return id;
}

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
  // `visibleTo` leaves hidden ones to whoever asks it.
  const notHidden = ids.filter((id) => !named.get(id)?.startsWith("hidden"));
  const asViewer = async (
    userId: string,
    agentIds: string[],
    privateChannels: string[],
  ) =>
    rowsOf<{ id: string }>(
      await db.execute(
        sql`SELECT ${sessions.id} AS id FROM ${sessions}
          WHERE ${sessions.id} = ANY(${sql.param(ids)}::uuid[])
            AND ${sessionShownTo(db, { userId, apiKeyId: null, agentIds, privateChannels })}`,
      ),
    ).map(({ id }) => named.get(id) as string);
  const asPerson = async (userId: string, privateChannels: string[]) =>
    rowsOf<{ id: string }>(
      await db.execute(sql`
        SELECT asked.id FROM unnest(${sql.param(ids)}::uuid[]) AS asked (id)
        CROSS JOIN (SELECT ${userId}::uuid AS user_id) m
        WHERE ${sessionShownToPerson(db, {
          sessionId: sql`asked.id`,
          userId: sql`m.user_id`,
          presentIn: (conversationId: SQL) =>
            uuidIn(conversationId, privateChannels),
        })}`),
    ).map(({ id }) => named.get(id) as string);
  const PRESENT = {
    none: [],
    "the worker's private": [worker.at.private],
    "every private": [worker.at.private, giver.at.private, worker.at.code],
  } as Record<string, string[]>;
  const CLOSED: Record<string, Agent[]> = {
    neither: [],
    worker: [worker],
    giver: [giver],
    both: [worker, giver],
  };
  let some = 0;
  const handedToMember: Record<string, boolean> = {};
  for (const [closed, agents] of Object.entries(CLOSED)) {
    await run("DELETE FROM agent_usage");
    for (const { id } of agents) {
      await run(
        "INSERT INTO agent_usage (agent_id, workspace_id, scope) VALUES ($1, $2, 'private')",
        [id, ws],
      );
    }
    for (const [who, userId] of Object.entries(people)) {
      const agentIds: string[] = [];
      for (const { id } of [worker, giver]) {
        const [use] = rowsOf<{ usable: boolean }>(
          await db.execute(
            sql`SELECT ${agentUsable(db, ws, { userId, keyAgentId: null }, sql`${id}::uuid`)} AS usable`,
          ),
        );
        if (use?.usable) agentIds.push(id);
      }
      const shares = createPostgresSessionShareStore(oneRead(db));
      const together = new Map(
        await Promise.all(
          Object.entries(PRESENT).map(async ([present, privateChannels]) => {
            const seen = await Promise.all(
              notHidden.map((id) =>
                shares.visibleTo(ws, id, {
                  userId,
                  apiKeyId: null,
                  agentIds,
                  privateChannels,
                }),
              ),
            );
            const names = notHidden.filter((_, at) => seen[at]);
            return [present, names.map((id) => named.get(id))] as const;
          }),
        ),
      );
      for (const [present, privateChannels] of Object.entries(PRESENT)) {
        const viewed = await asViewer(userId, agentIds, privateChannels);
        expect({
          who,
          closed,
          present,
          shown: together.get(present)?.sort(),
        }).toEqual({ who, closed, present, shown: [...viewed].sort() });
        expect({
          who,
          closed,
          present,
          shown: (await asPerson(userId, privateChannels)).sort(),
        }).toEqual({ who, closed, present, shown: viewed.sort() });
        const of = (how: (typeof MADE)[number]) =>
          viewed
            .filter((name) => name.startsWith(`${how}, `))
            .map((name) => name.slice(how.length));
        expect(of("kept from guests")).toEqual(of("plain"));
        if (viewed.length > 0 && viewed.length < ids.length) some += 1;
        if (who === "member" && present === "none") {
          handedToMember[closed] = viewed.includes(
            "handed in a talk, public, workspace",
          );
        }
      }
    }
  }
  expect(some).toBeGreaterThan(40);
  // Who reads work handed on in a public channel uses both agents.
  expect(handedToMember).toEqual({
    neither: true,
    worker: false,
    giver: false,
    both: false,
  });
}, 60_000);
