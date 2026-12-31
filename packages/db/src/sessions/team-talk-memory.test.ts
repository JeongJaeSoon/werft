import { afterAll, beforeAll, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { agents } from "../schema.ts";
import { slackSessionPlaceParticipation as readers } from "../surface/session-slack-place.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { idOf } from "../testing/people.ts";
import { teamTalkScene } from "../testing/team-talk.ts";
import { conversationMemory, memoryOfNext } from "./memory-turns.ts";

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(() => client.close());

const EVERYONE = { kind: "everyone" };

async function remembering() {
  const s = await teamTalkScene(db);
  await db
    .update(agents)
    .set({ memoryAccess: "read_write" })
    .where(eq(agents.id, s.agentId));
  const mina = await s.teammate();
  const talk = await s.write(mina);
  const team = {
    kind: "team",
    teamId: await fixtureTeam(db, s.workspaceId),
  };
  return {
    ...s,
    mina,
    talk,
    team,
    /** The folders a turn of the talk itself is told from; it writes none. */
    talkReads: async () =>
      (
        await conversationMemory(
          db,
          s,
          talk.conversationId,
          {
            agentAccess: "read_write",
            ceiling: "read_write",
            requesterKind: "user",
            askerKind: "member",
          },
          readers,
        )
      ).map(({ key }) => key),
    async foldersOf(sessionId: string) {
      const { read, write } = await memoryOfNext(db, sessionId, readers);
      return { read: read.map(({ key }) => key), write: write?.key ?? null };
    },
  };
}

test("a team's talk is told from the memory of everyone and of the team, and its work writes the team's alone", async () => {
  const s = await remembering();
  expect(await s.talkReads()).toEqual([EVERYONE, s.team] as never);
  const { sessionId } = await s.work.askedFor(s.talk, "sort tickets");
  expect(await s.foldersOf(sessionId)).toEqual({
    read: [EVERYONE, s.team],
    write: s.team,
  } as never);
});

test("a thread kept to its person writes nothing the team is told from", async () => {
  const s = await remembering();
  const { sessionId } = await s.work.askedFor(s.talk, "sort tickets");
  await s.keepToSelf(s.mina, sessionId);
  const { write } = await s.foldersOf(sessionId);
  expect(write).toEqual({ kind: "person", userId: idOf(s.mina) } as never);
});

test("a talk whose team lost the agent is told from what everyone may know, and its work writes nothing", async () => {
  const s = await remembering();
  const { sessionId } = await s.work.askedFor(s.talk, "sort tickets");
  const others = await s.anotherTeam();
  await s.manage(others.teamId);
  expect(await s.talkReads()).toEqual([EVERYONE] as never);
  expect((await s.foldersOf(sessionId)).write).toBeNull();
});
