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
import { longTalk } from "../testing/long-talk.ts";
import { teamTalkScene } from "../testing/team-talk.ts";

// How a long talk reads on a real planner, and with a whole team at it, over
// as many connections as an API takes for its requests. The console reads the
// talk and its threads again every two seconds while the agent answers, and
// every five otherwise.
const integration = testDatabaseUrl() ? describe : describe.skip;

const READERS = 20;

integration("a talk a whole team has open", () => {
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

  test.each([300, 3_000])(
    "of %i threads gives each of twenty people its newest page",
    async (size) => {
      const scene = await teamTalkScene(db);
      const asker = await longTalk(db, scene, size);
      const timed = async <T>(read: () => Promise<T>) => {
        const from = performance.now();
        return { read: await read(), ms: Math.round(performance.now() - from) };
      };
      const talk = (who: Caller) => timed(() => scene.readAs(who));
      const threads = (who: Caller) => timed(() => scene.threadsAs(who));
      const alone: string[] = [];
      for (let time = 0; time < 5; time += 1) {
        alone.push(`${(await talk(asker)).ms}+${(await threads(asker)).ms}`);
      }
      const readers = [asker];
      while (readers.length < READERS) readers.push(await scene.teammate());
      const { read: screens, ms } = await timed(() =>
        Promise.all(
          readers.map((who) => Promise.all([talk(who), threads(who)])),
        ),
      );
      console.log(
        `a talk of ${size} threads, talk+threads in ms: alone ${alone.join(", ")}; ${READERS} people at once ${screens.map(([a, b]) => `${a.ms}+${b.ms}`).join(", ")}, all in ${ms}`,
      );
      for (const [read, listed] of screens) {
        expect(read.read.items).toHaveLength(50);
        expect(listed.read.items).toHaveLength(50);
      }
    },
    120_000,
  );
});
