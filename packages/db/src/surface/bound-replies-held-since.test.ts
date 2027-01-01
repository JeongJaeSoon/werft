import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { sessionLinks, slackApps, slackOutbox } from "../schema.ts";
import { lastTurnOf } from "../sessions/stopped-work.ts";
import { fixtureSessionThread } from "../testing/session-thread.ts";
import { newPartitionedSession } from "../testing/sessions.ts";
import { createPostgresBoundReplyStore } from "./bound-replies.ts";

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

/** A session with its thread, and a thread line of its own to mark. */
async function threaded() {
  const { sessionId } = await newPartitionedSession(db, `held-${randomUUID()}`);
  const { linkId, workspaceId } = await fixtureSessionThread(db, sessionId);
  const [link] = await db
    .select({
      agentId: sessionLinks.agentId,
      installationId: sessionLinks.installationId,
    })
    .from(sessionLinks)
    .where(eq(sessionLinks.id, linkId));
  const [app] = await db
    .select({ id: slackApps.id })
    .from(slackApps)
    .where(eq(slackApps.workspaceId, workspaceId));
  if (link === undefined || app === undefined) throw new Error("no thread");
  const store = createPostgresBoundReplyStore(db);
  const turns = await lastTurnOf(db, sessionId);
  /** Says a line in the thread, then marks it from `ts` at the session's last turn. */
  const line = async (ts: string, kind?: "bots") => {
    const dedupeKey = `thread_notice:${randomUUID()}`;
    await db.insert(slackOutbox).values({
      id: randomUUID(),
      workspaceId,
      agentId: link.agentId,
      slackAppId: app.id,
      installationId: link.installationId,
      kind: "failure_notice",
      channelId: "C1",
      threadTs: "100.1",
      sessionId,
      sessionLinkId: linkId,
      body: { text: "a line" },
      dedupeKey,
    });
    await store.holdFrom({
      sessionId,
      dedupeKey,
      ts,
      turns,
      ...(kind === undefined ? {} : { [kind]: true as const }),
    });
    return dedupeKey;
  };
  return { sessionId, store, line };
}

describe("where the replies the lines of one turn held begin (heldSince)", () => {
  test.each([
    ["before", "100.000200", "100.000300"],
    ["after", "100.000300", "100.000200"],
  ] as const)(
    "a bot talk's line and a stopped work's line of one turn, the bot talk's %s it: the turn is a bot talk's all the same, from the earliest mark",
    async (_, botsTs, workTs) => {
      const { sessionId, store, line } = await threaded();
      await line(workTs);
      await line(botsTs, "bots");
      expect(await store.heldSince(sessionId)).toEqual({
        ts: "100.000200",
        hidden: false,
        bots: true,
      });
    },
  );

  test("a bot talk's line and a hidden session's line, as an earlier release marked it, of one turn: both kinds hold", async () => {
    const { sessionId, store, line } = await threaded();
    const key = await line("100.000300");
    await db.execute(sql`
      UPDATE slack_outbox SET body = body || '{"held_kind": "hidden"}'
      WHERE dedupe_key = ${key}`);
    await line("100.000200", "bots");
    expect(await store.heldSince(sessionId)).toEqual({
      ts: "100.000200",
      hidden: true,
      bots: true,
    });
  });

  test("a stopped work's line alone is no bot talk's", async () => {
    const { sessionId, store, line } = await threaded();
    await line("100.000300");
    expect(await store.heldSince(sessionId)).toEqual({
      ts: "100.000300",
      hidden: false,
      bots: false,
    });
  });
});
