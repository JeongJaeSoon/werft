import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type ConversationTurnId,
  conversationRuntimeIdSchema,
  conversationTurnLeaseIdSchema,
} from "@werft-ai/contracts";
import {
  conversationWorkTool,
  createTurnPeople,
  createWorkFinder,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresSessionReader,
  createPostgresWorkReadStore,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { dmTalkWorld } from "../testing/dm-talk.ts";
import { dmWork } from "../testing/dm-work.ts";
import { joinFixtureTeam } from "../testing/fixture-team.ts";
import { databasePolicy } from "../testing/policy.ts";
import { createPostgresConversationReadToolStore } from "./conversation-read-tools.ts";
import { createPostgresWorkStore } from "./find-work.ts";

let client: PGlite;
let db: Database;
let world: Awaited<ReturnType<typeof dmTalkWorld>>;
let work: ReturnType<typeof dmWork>;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await dmTalkWorld(db);
  work = dmWork(db, world);
}, 60_000);

afterAll(() => client.close());

type Dm = Awaited<ReturnType<typeof world.person>>;

/** What `find_work` tells the turn: of the works listed, and of the one. */
async function told(turnId: ConversationTurnId, id: string) {
  const turns = createPostgresConversationReadToolStore(db);
  const turn = await turns.toolTurn(turnId);
  if (turn === null) throw new Error("no turn");
  const tool = conversationWorkTool({
    turns,
    people: createTurnPeople({
      store: turns,
      door: {
        membership: async () => "member",
        slackMembership: async () => "member",
      },
    }),
    finder: createWorkFinder({
      store: createPostgresWorkStore(db),
      events: createPostgresSessionReader(db),
      consoleOrigin: null,
    }),
    reads: createPostgresWorkReadStore(db),
    readers: { settle: async () => {} },
    authorization: databasePolicy(db),
  });
  let all = "";
  for (const args of [{}, { id }]) {
    const answered = await tool.call(args, { turn, requestId: "r" });
    if (answered.isError) throw new Error(JSON.stringify(answered));
    all += JSON.stringify(answered.structuredContent);
  }
  return all;
}

/** The turn, handed out, decides on an answer: what became of it. */
async function answers(turnId: ConversationTurnId) {
  const leaseId = conversationTurnLeaseIdSchema.parse(randomUUID());
  const runtimeId = conversationRuntimeIdSchema.parse(randomUUID());
  await db.execute(sql`
    UPDATE conversation_turn_queue SET state = 'leased',
      turn_nonce = NULL, turn_ciphertext = NULL,
      lease_id = ${leaseId}::uuid, runtime_id = ${runtimeId}::uuid,
      lease_expires_at = now() + interval '150 seconds'
    WHERE turn_id = ${turnId}::uuid`);
  return await createPostgresConversationReadToolStore(db).recordDecision({
    turnId,
    leaseId,
    runtimeId,
    decision: { tool: "reply", body: "It goes well.", reason: "asked" },
  });
}

/** A work of the DM that answered `answer`, going on from the post `before`. */
async function answered(dm: Dm, answer: string, before: string) {
  const { sessionId } = await work.askedFor(dm, "count them");
  await work.ended(sessionId, 1, answer);
  await db
    .update(schema.turns)
    .set({
      sources: {
        direct: [],
        inherited: [
          {
            team_id: world.teamId,
            channel_id: dm.channelId,
            ts: before,
          },
        ],
      },
    })
    .where(eq(schema.turns.sessionId, sessionId));
  return sessionId;
}

test("[보안] a DM's turn told of work gives its answer, none of it from a post deleted before, and none at all once one it was told from is", async () => {
  const dm = await world.person({ linked: false });
  await joinFixtureTeam(db, world.workspaceId, dm.userId, "member");
  const [gone, stands] = [world.nextTs(), world.nextTs()];
  const id = await answered(dm, "there are nine", gone);
  await answered(dm, "there are four", stands);

  const during = await dm.writeOnWeb("how many?");
  expect(await told(during.turnId, id)).toContain("there are nine");
  await db.insert(schema.deletedSources).values({
    workspaceId: world.workspaceId,
    teamId: world.teamId,
    channelId: dm.channelId,
    ts: gone,
    deletedAt: new Date(),
  });
  expect(await answers(during.turnId)).toEqual({
    outcome: "recorded",
    state: "voided_by_delete",
  });

  const after = await dm.writeOnWeb("how many now?");
  const all = await told(after.turnId, id);
  expect(all).toContain("there are four");
  expect(all).not.toContain("there are nine");
  expect(await answers(after.turnId)).toEqual({
    outcome: "recorded",
    state: "decided",
  });
});
