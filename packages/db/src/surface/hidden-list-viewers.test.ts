import { afterAll, beforeAll, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  type Caller,
  createConversationHidingService,
  createSessionCleanupAdminService,
  SessionServiceError,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresSessionCleanupAdmin } from "../index.ts";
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

// What each kind of viewer is answered of what is hidden: the rows, how many
// there are and each one's deadline, over both lists the console shows as one.
// It reads only what a release before the two became one answers too, so the
// same file compares the two.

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

/** The refusal's code, or what `read` answers. */
const answer = <T>(read: Promise<T>) =>
  read.catch((error: unknown) => {
    if (error instanceof SessionServiceError) return error.code;
    throw error;
  });

const inDays = (at: string | null) =>
  at === null ? null : Math.round((Date.parse(at) - Date.now()) / DAY);

async function seenBy(caller: Caller) {
  const cleanups = createSessionCleanupAdminService({
    authorization: databasePolicy(db),
    store: createPostgresSessionCleanupAdmin(db),
  });
  const list = (state: "notified" | "deleted") =>
    answer(
      cleanups
        .list(caller, { state, limit: 100 })
        .then(({ counts, items }) => ({
          count: counts[state],
          rows: items.map((item) => [
            names.get(item.session_id),
            inDays(state === "notified" ? item.delete_after : item.purge_after),
            item.restorable,
          ]),
        })),
    );
  return {
    soon: await list("notified"),
    cleaned: await list("deleted"),
    hidden: await answer(
      hidingOf()
        .list(caller, { limit: 100 })
        .then(({ items }) =>
          items.map((item) => [
            names.get(item.conversation?.session_id ?? ""),
            inDays(item.delete_after),
            item.restorable,
          ]),
        ),
    ),
  };
}

test("each viewer is answered the rows, the count and the deadlines that are theirs", async () => {
  const seen: Record<string, unknown> = {};
  for (const [viewer, caller] of Object.entries(viewers)) {
    seen[viewer] = await seenBy(caller);
  }
  const nothing = {
    soon: "FORBIDDEN",
    cleaned: "FORBIDDEN",
    hidden: [],
  };
  expect(seen).toEqual({
    owner: {
      soon: { count: 1, rows: [["told", -3, false]] },
      cleaned: {
        // One being purged is counted under its own word.
        count: 3,
        rows: [
          ["cleaned up, days out", -1, false],
          ["being purged", -1, false],
          ["cleaned up", 4, true],
          ["cleaned up, a DM", 5, true],
        ],
      },
      hidden: [
        ["hidden, and cleaned up", null, true],
        ["hidden", null, true],
      ],
    },
    member: nothing,
    "the 1:1's person": {
      ...nothing,
      hidden: [["hidden by its person", null, true]],
    },
    "team manager": nothing,
    "agent manager": nothing,
    "agent member": nothing,
  });
});
