import { afterAll, beforeAll, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { parseSessionId } from "@werft-ai/contracts";
import type { SessionViewer } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresSessionCleanupAdmin,
  createPostgresSessionReader,
  createPostgresSessionShareStore,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  HIDING_CHANNEL,
  HIDING_TEAM,
  hidingThread,
  hidingWorld,
  openedSession,
  shareWith,
  viewerIn,
} from "../testing/hiding.ts";
import { idOf } from "../testing/people.ts";
import { seedSessionCleanup } from "../testing/session-cleanups.ts";

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 120_000);
afterAll(() => client.close());

const LINK = `https://acme.slack.com/archives/${HIDING_CHANNEL}/p1700000000000100`;

/** The session's first message was the thread's in Slack. */
const fromSlack = (sessionId: string) =>
  db.execute(sql`
    UPDATE turns SET channel = 'slack', slack_message = ${JSON.stringify({
      team_id: HIDING_TEAM,
      channel_id: HIDING_CHANNEL,
      ts: "1700000000.000100",
      permalink: LINK,
    })}::jsonb
    WHERE session_id = ${sessionId}::uuid`);

test.each([
  ["private_channel", "outside it", false],
  ["private_channel", "in it", true],
  ["public_channel", "outside it", true],
] as const)(
  "[보안] a session of a %s, shown to one %s: its message's link and channel, and whom its share reaches, are told: %p",
  async (kind, where, told) => {
    const world = await hidingWorld(db, kind);
    const { sessionId, conversationId } = await hidingThread(
      db,
      world,
      "1700000000.000100",
    );
    // Its place alone says nothing of a session no conversation asked for.
    const bare = await openedSession(db, world, world.member, null);
    for (const id of [sessionId, bare]) {
      await fromSlack(id);
      await shareWith(db, id, { people: [world.admin] });
      await seedSessionCleanup(db, {
        sessionId: id,
        workspaceId: world.workspaceId,
        state: "notified",
      });
    }
    const viewer: SessionViewer = {
      ...viewerIn(world, world.admin),
      privateChannels: where === "in it" ? [conversationId] : [],
    };
    const reader = createPostgresSessionReader(db);
    const readBy = async () => viewer;
    const owner = world.workspaceId as Parameters<typeof reader.getSession>[0];
    const links = async (id: string) => {
      const sid = parseSessionId(id);
      const detail = await reader.getSession(owner, sid, viewer);
      const { items } = await reader.listSessions(owner, { limit: 9 }, viewer);
      const listed = items.find((item) => item.id === id);
      const turns = await reader.listTurns(owner, sid, { limit: 9 }, readBy);
      const turn = await reader.getTurn(owner, sid, "1", readBy);
      const cleaned = await createPostgresSessionCleanupAdmin(db).list({
        workspaceId: world.workspaceId,
        viewer,
        list: "notified",
        cursor: undefined,
        limit: 9,
      });
      return {
        links: [
          detail?.slack_permalink,
          listed?.slack_permalink,
          turns?.items[0]?.slack_permalink,
          turn?.slack_permalink,
          cleaned.items.find((row) => row.sessionId === id)?.slackPermalink,
        ],
        channels: [
          detail?.slackPlace,
          listed?.slackPlace,
          turns?.items[0]?.slackPlace,
          turn?.slackPlace,
        ].map((place) => place?.channelId ?? null),
        parent: detail?.parent_conversation_id,
        carries: detail?.carry_on !== undefined,
      };
    };
    const link = told ? LINK : null;
    expect(await links(sessionId)).toEqual({
      // The list has no session of a channel they do not see.
      links: [link, told ? LINK : undefined, link, link, link],
      channels: Array(4).fill(told ? HIDING_CHANNEL : null),
      parent: told ? conversationId : null,
      carries: told,
    });
    const shares = createPostgresSessionShareStore(db);
    const whole = await shares.get(owner, sessionId);
    expect(whole?.audience).toBeDefined();
    expect(whole?.audience === "channel_members").toBe(
      kind === "private_channel",
    );
    const share = await shares.get(owner, sessionId, viewer);
    if (share === null) throw new Error("no share");
    expect(share.scope).toBe("people");
    expect(share.audience).toBe(told ? whole?.audience : undefined);
    // What a change of it answers is the same.
    const change = await shares.set({
      principal: world.member,
      ownerId: owner,
      workspaceId: world.workspaceId,
      sessionId,
      scope: "people",
      userIds: [idOf(world.admin)],
      teamIds: [],
      updatedBy: idOf(world.member),
      receiptId: crypto.randomUUID(),
      viewer,
    });
    expect(change).toEqual({ outcome: "unchanged", share });
    expect(await links(bare)).toEqual({
      links: Array(5).fill(LINK),
      channels: Array(4).fill(HIDING_CHANNEL),
      parent: null,
      carries: true,
    });
    // A read for nobody in particular, as an audit's, keeps them.
    const audited = await reader.listTurns(owner, parseSessionId(sessionId), {
      limit: 9,
    });
    expect(audited?.items[0]?.slack_permalink).toBe(LINK);
  },
);
