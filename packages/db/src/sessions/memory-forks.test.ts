import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  MEMORY_FOLDER_DIRECTORIES,
  type MemoryFolderKey,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { conversationTurnMemory } from "../conversations/turn-voices.ts";
import { memoryFoldersOf, type SlackAudience } from "../memory/index.ts";
import { createMemoryStoreWith } from "../memory/memory-store.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { attempts, conversationTurns, sessions } from "../schema.ts";
import { conversationTurnOf } from "../testing/memory-scenes.ts";
import { oldMemoryScene } from "../testing/old-memory.ts";
import { heldByWorker, memorySince, type TurnMemory } from "./memory-turns.ts";

let client: PGlite;
let db: Database;
beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);
afterEach(() => client.close());

const AT = { slackTeamId: "T1", channelId: "C0FIRST" };
const EVERYONE: MemoryFolderKey = { kind: "everyone" };
const CHANNEL: MemoryFolderKey = { kind: "channel", ...AT };
const SHARED: MemoryFolderKey = { kind: "shared_channel", ...AT };

async function scene() {
  const s = await oldMemoryScene(client, db);
  await client.query(
    "UPDATE agents SET memory_access = 'read_write' WHERE id = $1",
    [s.agentId],
  );
  const agent = { workspaceId: s.workspaceId, agentId: s.agentId };
  const idsOf = async (keys: MemoryFolderKey[]) =>
    (await memoryFoldersOf(db, agent, keys)).map(({ id }) => id);
  /** A turn of the maker's; handed the folders of `read` when given. */
  const turn = async (
    sessionId: string,
    read?: MemoryFolderKey[],
    write?: MemoryFolderKey,
  ) => {
    await client.query(
      "INSERT INTO turns (session_id, sequence, message, status, started_at, requester_kind, requester_id, requester_auth, memory_access, memory_folder_ids, memory_write_folder_id) VALUES ($1, 1, 'hi', 'completed', now(), 'user', $2, $3, $4, $5, $6)",
      [
        sessionId,
        s.maker,
        JSON.stringify({ method: "web_session", web_session_id: randomUUID() }),
        read === undefined
          ? null
          : write === undefined
            ? "read_only"
            : "read_write",
        read === undefined ? null : await idsOf(read),
        write === undefined ? null : ((await idsOf([write]))[0] ?? null),
      ],
    );
  };
  /** The maker's own session, forked from `source`. */
  const forkOf = async (source: string) => {
    const id = await s.session({ scope: "private" });
    await db
      .update(sessions)
      .set({ forkedFromSessionId: source, forkedFromRevision: 1 })
      .where(eq(sessions.id, id));
    await turn(id);
    return id;
  };
  /** The maker's own session, carrying on what was said in `source`. */
  const carriedFrom = async (source: string) => {
    const id = await s.session({ scope: "private" });
    await client.query(
      "INSERT INTO session_carried_turns (session_id, position, from_session_id, asked, answered, said_at) SELECT $1, p, $2, 'hi', 'hello', now() FROM generate_series(0, 1) p",
      [id, source],
    );
    await turn(id);
    return id;
  };
  const writes = async (id: string) =>
    (await memorySince(db, id, 1, s.readers)).write?.key.kind ?? null;
  return { ...s, idsOf, turn, forkOf, carriedFrom, writes };
}

describe("the folder a session that carries another on writes", () => {
  test("is its own as long as the other took in nothing but what its readers may read", async () => {
    const s = await scene();
    const me: MemoryFolderKey = { kind: "person", userId: s.maker };
    const source = await s.session({ scope: "private" });
    await s.turn(source, [EVERYONE, me], me);
    const next = await s.carriedFrom(source);
    expect(await s.writes(next)).toBe("person");
  });

  test("is none when the other, or one before it, was handed another place's folder", async () => {
    const s = await scene();
    const under = await s.channel(AT.channelId, {
      kind: "shared_channel",
      ...AT,
    });
    await client.query(
      "UPDATE surface_bindings SET surface_kind = 'public_channel' WHERE external_surface_id = $1",
      [AT.channelId],
    );
    const source = await s.session({ under, scope: "workspace" });
    await s.turn(source, [SHARED], SHARED);
    const next = await s.carriedFrom(source);
    expect(await s.writes(next)).toBeNull();
    expect(await s.writes(await s.carriedFrom(next))).toBeNull();
    expect(await s.writes(await s.forkOf(next))).toBeNull();
    expect(
      await s.writes(await s.carriedFrom(await s.forkOf(source))),
    ).toBeNull();
  });
});

describe("the folder a forked session writes", () => {
  test("is its own as long as its source took in nothing but what its readers may read", async () => {
    const s = await scene();
    const own = await s.session({ scope: "private" });
    await s.turn(own);
    expect(await s.writes(own)).toBe("person");
    const me: MemoryFolderKey = { kind: "person", userId: s.maker };
    const source = await s.session({ scope: "private" });
    await s.turn(source, [EVERYONE, me], me);
    expect(await s.writes(await s.forkOf(source))).toBe("person");
  });

  test("is none when its source, or the source of that, was handed another place's folder", async () => {
    const s = await scene();
    const under = await s.channel(
      AT.channelId,
      SHARED as typeof SHARED & { kind: "shared_channel" },
    );
    await client.query(
      "UPDATE surface_bindings SET surface_kind = 'public_channel' WHERE external_surface_id = $1",
      [AT.channelId],
    );
    const source = await s.session({ under, scope: "workspace" });
    await s.turn(source, [SHARED], SHARED);
    const fork = await s.forkOf(source);
    expect(await s.writes(fork)).toBeNull();
    expect(await s.writes(await s.forkOf(fork))).toBeNull();
  });

  test("is none when its source read and had no folder to write", async () => {
    const s = await scene();
    const source = await s.session({ scope: "people" });
    await s.turn(source, [EVERYONE]);
    expect(await s.writes(await s.forkOf(source))).toBeNull();
  });

  test("is none when its source is a private channel's now, whatever its turns were handed", async () => {
    const s = await scene();
    const under = await s.channel(AT.channelId, { kind: "channel", ...AT });
    const source = await s.session({ under, scope: "private_channel" });
    await s.turn(source, [EVERYONE], EVERYONE);
    expect(await s.writes(await s.forkOf(source))).toBeNull();
  });
});

describe("the folders a conversation's turn reads of the posts it answers", () => {
  /** The folders of a turn in the channel that answers a post of each writer. */
  const readsOf = async (
    writers: readonly {
      kind: "slack_user" | "bot" | "agent" | "unknown";
      is?: "member" | "guest" | "external";
    }[],
    audience: SlackAudience = { kind: "channel", ...AT },
    asker: "user" | "agent" = "agent",
  ) => {
    const s = await scene();
    await s.channel(AT.channelId, audience);
    const { turnId } = await conversationTurnOf(
      db,
      { workspaceId: s.workspaceId, agentId: s.agentId, userId: s.maker },
      { teamId: AT.slackTeamId, channelId: AT.channelId },
    );
    const posts = writers.map((_, at) => `170000000${at}.000200`);
    for (const [at, { kind, is }] of writers.entries()) {
      const id = kind === "unknown" ? null : `U0WRITER${at}`;
      await client.query(
        "INSERT INTO slack_post_authors (workspace_id, team_id, channel_id, ts, author_kind, author_id) VALUES ($1, $2, $3, $4, $5, $6)",
        [s.workspaceId, AT.slackTeamId, AT.channelId, posts[at], kind, id],
      );
      if (is === undefined) continue;
      await client.query(
        "INSERT INTO slack_people_kinds (installation_id, slack_user_id, kind, seen_at) VALUES ($1, $2, $3, now())",
        [s.installationId, id, is],
      );
    }
    await db
      .update(conversationTurns)
      .set({
        inputPosts: posts,
        ...(asker === "agent"
          ? { requesterKind: "agent", requesterId: s.agentId }
          : {}),
      })
      .where(eq(conversationTurns.id, turnId));
    const store = createMemoryStoreWith(
      db,
      s.readers,
      "disabled",
      conversationTurnMemory,
    );
    return (await store.conversationFolders(turnId)).map(({ key }) => key.kind);
  };
  const member = { kind: "slack_user", is: "member" } as const;

  test.each([
    ["a member's request, with the agent's own post", "user", "agent"],
    ["members' posts and a bot's, which no one asked about", "agent", "bot"],
  ] as const)("are the channel's: %s", async (_what, asker, kind) => {
    expect(await readsOf([member, { kind }], undefined, asker)).toEqual([
      "everyone",
      "channel",
    ]);
  });

  test.each([
    ["a guest's", "user", { kind: "slack_user", is: "guest" }],
    ["a guest's", "agent", { kind: "slack_user", is: "guest" }],
    ["another company's", "agent", { kind: "slack_user", is: "external" }],
    ["someone's Slack told nothing of", "agent", { kind: "slack_user" }],
    ["one whose writer is not known", "agent", { kind: "unknown" }],
  ] as const)(
    "are none in a members' channel when one is %s, asked by the %s",
    async (_what, asker, other) => {
      expect(await readsOf([member, other], undefined, asker)).toEqual([]);
    },
  );

  test("are a shared channel's own whoever wrote them", async () => {
    expect(
      await readsOf([member, { kind: "slack_user", is: "external" }], {
        kind: "shared_channel",
        ...AT,
      }),
    ).toEqual(["shared_channel"]);
  });
});

test("a session of a channel's members alone writes nothing for everyone once the channel is public", async () => {
  const s = await scene();
  const under = await s.channel(AT.channelId, { kind: "workspace" });
  const open = await s.session({ under });
  await s.turn(open);
  expect(await s.writes(open)).toBe("everyone");
  const members = await s.session({ under, scope: "private_channel" });
  await s.turn(members);
  expect(await s.writes(members)).toBeNull();
});

test("a worker keeps a turn that reads only while it was handed that turn's folders, and one handed the single folder of before does not", async () => {
  const s = await scene();
  const [everyone, channel] = await s.idsOf([EVERYONE, CHANNEL]);
  const memory = (...keys: [MemoryFolderKey, string | undefined][]) =>
    ({
      access: "read_only",
      read: keys.map(([key, id]) => ({
        id,
        key,
        directory: MEMORY_FOLDER_DIRECTORIES[key.kind],
      })),
      write: null,
    }) as unknown as TurnMemory;
  const worker = async (
    mounted: boolean,
    folderIds: (string | undefined)[] | null,
  ) => {
    const id = await s.attempt(await s.session(), "running");
    await db
      .update(attempts)
      .set({
        memoryMountedAt: mounted ? new Date() : null,
        memoryFolderIds: folderIds as string[] | null,
      })
      .where(eq(attempts.id, id));
    return id;
  };
  const reads = memory([EVERYONE, everyone]);
  expect(await heldByWorker(db, await worker(true, [everyone]), reads)).toBe(
    "same",
  );
  expect(
    await heldByWorker(db, await worker(true, [everyone, channel]), reads),
  ).toBe("other");
  const before = await worker(true, null);
  expect(await heldByWorker(db, before, reads)).toBe("other");
  expect(await heldByWorker(db, before, memory())).toBe("same");
  expect(await heldByWorker(db, await worker(false, null), reads)).toBe("none");
});
