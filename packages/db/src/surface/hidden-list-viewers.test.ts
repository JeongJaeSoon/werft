import { afterAll, beforeAll, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  type Caller,
  createConversationHidingService,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { joinFixtureTeam } from "../testing/fixture-team.ts";
import {
  type HidingWorld,
  hidingDm,
  hidingThread,
  hidingWorld,
} from "../testing/hiding.ts";
import { idOf, person } from "../testing/people.ts";
import { databasePolicy } from "../testing/policy.ts";
import {
  type CleanupState,
  seedSessionCleanup,
} from "../testing/session-cleanups.ts";
import { createPostgresConversationHiding } from "./conversation-hiding.ts";

// What each kind of viewer is answered of what is hidden and of the sessions
// whose deletion is booked as unused: the rows and each one's deadline.

const DAY = 86_400_000;
let client: PGlite;
let db: Database;
let world: HidingWorld;
let viewers: Record<string, Caller>;
/** Each scene's session by its name. */
const names = new Map<string, string>();

const hidingOf = () =>
  createConversationHidingService({
    authorization: databasePolicy(db),
    store: createPostgresConversationHiding(db, "disabled"),
  });

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await hidingWorld(db);
  const { workspaceId, agentId } = world;
  const member = () => person(db, workspaceId, "member");
  const [outside, lead, manager, inside] = [
    await member(),
    await member(),
    await member(),
    await member(),
  ];
  await joinFixtureTeam(db, workspaceId, idOf(lead), "manager");
  await joinFixtureTeam(db, workspaceId, idOf(inside), "member");
  await db.execute(sql`
    INSERT INTO agent_admins (workspace_id, agent_id, user_id)
    VALUES (${workspaceId}::uuid, ${agentId}::uuid, ${idOf(manager)}::uuid)`);
  viewers = {
    owner: world.admin,
    member: outside,
    "the 1:1's person": world.member,
    "team manager": lead,
    "agent manager": manager,
    "agent member": inside,
  };

  let ts = 1700020000;
  const thread = async (name: string) => {
    ts += 1;
    const { sessionId } = await hidingThread(db, world, `${ts}.000100`);
    names.set(sessionId, name);
    return sessionId;
  };
  const cleaned = (sessionId: string, state: CleanupState, days?: number) =>
    seedSessionCleanup(db, {
      sessionId,
      workspaceId,
      state,
      ...(days === undefined
        ? {}
        : { purgeAfter: new Date(Date.now() + days * DAY) }),
    });
  await cleaned(await thread("told"), "notified");
  await cleaned(await thread("cleaned up"), "deleted", 4);
  await cleaned(await thread("cleaned up, days out"), "deleted", -1);
  await cleaned(await thread("being purged"), "purging", -1);
  await cleaned(await thread("purged"), "purged", -2);
  await cleaned(await thread("brought back"), "restored");
  const { sessionId: dm } = await hidingDm(db, world);
  names.set(dm, "cleaned up, a DM");
  await cleaned(dm, "deleted", 5);
  await thread("shown");

  const hide = (sessionId: string) =>
    hidingOf().hide(world.admin, { conversation: sessionId });
  await hide(await thread("hidden"));
  const both = await thread("hidden, and cleaned up");
  await cleaned(both, "deleted", 6);
  await hide(both);
  const { sessionId: own } = await hidingDm(db, world);
  names.set(own, "hidden by its person");
  await hidingOf().hide(world.member, { conversation: own });
  // Last: the conversations' own member is outside the agent's teams.
  await db.execute(sql`
    INSERT INTO agent_usage (agent_id, workspace_id, scope)
    VALUES (${agentId}::uuid, ${workspaceId}::uuid, 'private')
    ON CONFLICT (agent_id) DO UPDATE SET scope = 'private'`);
}, 120_000);
afterAll(() => client.close());

const inDays = (at: string | null) =>
  at === null ? null : Math.round((Date.parse(at) - Date.now()) / DAY);

async function seenBy(caller: Caller) {
  const { items } = await hidingOf().list(caller, { limit: 100 });
  return items
    .map((item) => [
      names.get(item.conversation?.session_id ?? ""),
      item.state,
      inDays(item.delete_after),
      item.unused ?? false,
    ])
    .sort(([a], [b]) => String(a).localeCompare(String(b)));
}

test("each viewer is answered the rows and the deadlines that are theirs, and none past its deadline", async () => {
  const seen: Record<string, unknown> = {};
  for (const [viewer, caller] of Object.entries(viewers)) {
    seen[viewer] = await seenBy(caller);
  }
  expect(seen).toEqual({
    owner: [
      ["cleaned up", "delete_scheduled", 4, true],
      // The 1:1 is not among them: an owner does not see it.
      ["hidden", "hidden", null, false],
      ["hidden, and cleaned up", "hidden", null, false],
    ],
    member: [],
    "the 1:1's person": [
      ["cleaned up, a DM", "delete_scheduled", 5, true],
      ["hidden by its person", "hidden", null, false],
    ],
    "team manager": [],
    "agent manager": [],
    "agent member": [],
  });
});
