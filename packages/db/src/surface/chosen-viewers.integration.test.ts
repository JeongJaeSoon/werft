import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  CHOSEN_VIEWERS_EXPECTED,
  chosenViewers,
  chosenViewersThroughTurns,
  EVERYONE,
} from "../testing/chosen-viewers.ts";
import { createPostgresSessionLinkStore } from "./session-links.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

integration("who sees a channel's session, on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "chosen_viewers" });
    pool = new Pool({ connectionString: database.url, max: 4 });
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    await database?.drop();
  }, 60_000);

  test("[보안] the people or team chosen stay chosen as the channel turns private and public, and those in it alone see it while private", async () => {
    const db = drizzle(pool, { schema }) as unknown as Database;
    expect(await chosenViewersThroughTurns(db)).toEqual(
      CHOSEN_VIEWERS_EXPECTED as never,
    );
  }, 60_000);

  /** Until some statement of this database waits on another's lock. */
  async function blocked() {
    for (let i = 0; i < 500; i += 1) {
      const { rows } = await pool.query(
        `SELECT 1 FROM pg_stat_activity
         WHERE datname = current_database() AND wait_event_type = 'Lock'`,
      );
      if (rows.length > 0) return;
      await Bun.sleep(10);
    }
    throw new Error("nothing waits on a lock");
  }

  /**
   * A session is joined to a private channel's thread and shared with one
   * person, in this order: one after the other, or the second while the first
   * is not committed. Returns what the share said, its scope, and who opens it.
   */
  async function joinedAndShared(
    first: "join" | "share",
    how: "in turn" | "at once",
  ) {
    const db = drizzle(pool, { schema }) as unknown as Database;
    const scene = await chosenViewers(db);
    // With no conversation yet, a share is not behind the channel's door until
    // the join puts it there.
    const sessionId = await scene.session(
      first === "join" ? scene.conversationId : null,
    );
    const [link] = await db
      .update(schema.sessionLinks)
      .set({ sessionId: null })
      .where(eq(schema.sessionLinks.sessionId, sessionId))
      .returning({ id: schema.sessionLinks.id });
    await scene.turn("private_channel");
    let said: string | undefined;
    const acts = {
      join: async (on: Database) => {
        await createPostgresSessionLinkStore(on).attachSession(
          link?.id as string,
          sessionId,
        );
      },
      share: async (on: Database) => {
        said = (await scene.share(sessionId, "people", "picked", on)).outcome;
      },
    };
    const second = first === "join" ? "share" : "join";
    if (how === "in turn") {
      await acts[first](db);
      await acts[second](db);
    } else {
      const written = Promise.withResolvers<void>();
      const commit = Promise.withResolvers<void>();
      const holding = db.transaction(async (tx) => {
        await acts[first](tx as unknown as Database);
        written.resolve();
        await commit.promise;
      });
      await Promise.race([written.promise, holding]);
      const waiting = acts[second](db);
      try {
        await blocked();
      } finally {
        commit.resolve();
      }
      await Promise.all([holding, waiting]);
    }
    const opens = async () => {
      const seen: string[] = [];
      for (const who of EVERYONE) {
        if (await scene.decides(who, "session.read", sessionId)) seen.push(who);
      }
      return seen;
    };
    const inChannel = await opens();
    scene.leavesChannel("picked");
    return {
      said,
      scope: (await scene.shares.get(scene.ws, sessionId))?.scope,
      inChannel,
      pickedGone: await opens(),
    };
  }

  test.each([
    ["join", { said: "channel_fixed", scope: "private_channel" }],
    ["share", { said: "changed", scope: "people" }],
  ] as const)(
    "[보안] a session joined to a private channel's thread as it is shared ends as if one came after the other: %s first",
    async (first, ends) => {
      const inTurn = await joinedAndShared(first, "in turn");
      expect(inTurn).toMatchObject(ends);
      expect(inTurn.inChannel).toContain("picked");
      expect(inTurn.pickedGone).not.toContain("picked");
      expect(await joinedAndShared(first, "at once")).toEqual(inTurn);
    },
    60_000,
  );
});
