import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Caller } from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { DEFAULT_POOL_MAX, HEARTBEAT_CONNECTIONS } from "../pool.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { dmTalkWorld } from "../testing/dm-talk.ts";
import { dmWork } from "../testing/dm-work.ts";
import { longTalk } from "../testing/long-talk.ts";
import { teamTalkScene } from "../testing/team-talk.ts";
import { createPostgresDmTalkReadStore } from "./dm-talk-reads.ts";

// How a long talk reads on a real planner, and with a whole team at it, over
// as many connections as an API takes for its requests. The console reads the
// talk and its threads again every two seconds while the agent answers, and
// every five otherwise.
const integration = testDatabaseUrl() ? describe : describe.skip;

const READERS = 20;
const SIZES = [300, 3_000];

// A talk and its threads are to come in 0.3 s for one person and in 2 s for
// twenty at once, however long the talk. These are several times that, for a
// busy runner; a read that grows with the square of the threads passes none.
const ALONE_MS = 1_500;
const TOGETHER_MS = 6_000;

const timed = async <T>(read: () => Promise<T>) => {
  const from = performance.now();
  return { read: await read(), ms: Math.round(performance.now() - from) };
};

/** The quickest of five, which a pause of the runner does not reach. */
async function alone(
  talk: () => Promise<{ items: unknown[] }>,
  threads: () => Promise<{ items: unknown[] }>,
) {
  const times: [number, number][] = [];
  for (let time = 0; time < 5; time += 1) {
    const read = await timed(talk);
    const listed = await timed(threads);
    expect(read.read.items).toHaveLength(50);
    expect(listed.read.items).toHaveLength(50);
    times.push([read.ms, listed.ms]);
  }
  return {
    best: Math.min(...times.map(([a, b]) => a + b)),
    told: times.map(([a, b]) => `${a}+${b}`).join(", "),
  };
}

integration("a long talk", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: Database;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "long_talk" });
    pool = new Pool({
      connectionString: database.url,
      max: DEFAULT_POOL_MAX - HEARTBEAT_CONNECTIONS,
    });
    db = drizzle(pool, { schema }) as unknown as Database;
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    await database?.drop();
  });

  test.each(SIZES)(
    "of a team, %i threads long, gives each of twenty people its newest page in time",
    async (size) => {
      const scene = await teamTalkScene(db);
      const asker = await scene.teammate();
      await longTalk(db, scene.work, await scene.write(asker), size);
      const talk = (who: Caller) => scene.readAs(who);
      const threads = (who: Caller) => scene.threadsAs(who);
      const one = await alone(
        () => talk(asker),
        () => threads(asker),
      );
      const readers = [asker];
      while (readers.length < READERS) readers.push(await scene.teammate());
      const { read: screens, ms } = await timed(() =>
        Promise.all(
          readers.map((who) =>
            Promise.all([timed(() => talk(who)), timed(() => threads(who))]),
          ),
        ),
      );
      console.log(
        `a team's talk of ${size} threads, talk+threads in ms: alone ${one.told}; ${READERS} people at once ${screens.map(([a, b]) => `${a.ms}+${b.ms}`).join(", ")}, all in ${ms}`,
      );
      for (const [read, listed] of screens) {
        expect(read.read.items).toHaveLength(50);
        expect(listed.read.items).toHaveLength(50);
      }
      expect(one.best).toBeLessThan(ALONE_MS);
      expect(ms).toBeLessThan(TOGETHER_MS);
    },
    120_000,
  );

  test.each(
    SIZES.flatMap((size) => [
      ["agent", size] as const,
      ["assistant", size] as const,
    ]),
  )(
    "of one person with the %s, %i threads long, gives its newest page in time",
    async (kind, size) => {
      const world = await dmTalkWorld(db, { kind });
      const dm = await world.person({ linked: false });
      await longTalk(db, dmWork(db, world), dm, size);
      const reads = createPostgresDmTalkReadStore(db);
      const input = {
        workspaceId: world.workspaceId,
        conversationId: dm.conversationId,
        cursor: undefined,
        limit: 50,
      };
      const one = await alone(
        () => reads.talk(input),
        () => reads.threads(input),
      );
      console.log(
        `a talk of ${size} threads with the ${kind}, talk+threads in ms: ${one.told}`,
      );
      expect(one.best).toBeLessThan(ALONE_MS);
    },
    120_000,
  );
});
