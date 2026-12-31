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
import { insertHiddenConversation } from "../conversations/hidden-conversation-rows.ts";
import { conversationTurnMemory } from "../conversations/turn-voices.ts";
import { createWorkReadStoreWith } from "../conversations/work-reads.ts";
import { memoryFoldersOf, type SlackAudience } from "../memory/index.ts";
import { createMemoryStoreWith } from "../memory/memory-store.ts";
import { recordUpdateSession } from "../package-security/index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentWorkReads,
  attempts,
  conversationTurns,
  sessionCarriedTurns,
  sessions,
  turns,
} from "../schema.ts";
import { conversationTurnOf } from "../testing/memory-scenes.ts";
import { oldMemoryScene } from "../testing/old-memory.ts";
import { packagesRepository } from "../testing/package-sessions.ts";
import { heldByWorker, memorySince, type TurnMemory } from "./memory-turns.ts";
import { unsavedMemoryLine } from "./turn-handoff.ts";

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
      kind: "slack_user" | "bot" | "agent" | "unknown" | "unkept";
      is?: "member" | "guest" | "external";
    }[],
    audience: SlackAudience = { kind: "channel", ...AT },
    asker: "user" | "agent" = "agent",
    wokenFor?: "member" | "guest",
  ) => {
    const s = await scene();
    await s.channel(AT.channelId, audience);
    const { turnId, scope } = await conversationTurnOf(
      db,
      { workspaceId: s.workspaceId, agentId: s.agentId, userId: s.maker },
      { teamId: AT.slackTeamId, channelId: AT.channelId },
    );
    const posts = writers.map((_, at) => `170000000${at}.000200`);
    for (const [at, { kind, is }] of writers.entries()) {
      if (kind === "unkept") continue;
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
    if (wokenFor !== undefined) {
      await client.query(
        "INSERT INTO slack_people_kinds (installation_id, slack_user_id, kind, seen_at) VALUES ($1, 'U0WOKE', $2, now())",
        [s.installationId, wokenFor],
      );
      await client.query(
        "INSERT INTO conversation_topics (id, workspace_id, agent_id, conversation_id, conversation_kind, slack_team_id, slack_channel_id, slack_thread_ts) VALUES ($1, $2, $3, $4, 'channel', $5, $6, '1700000000.000100')",
        [
          scope.topic_id,
          s.workspaceId,
          s.agentId,
          scope.conversation_id,
          AT.slackTeamId,
          AT.channelId,
        ],
      );
      await client.query(
        "INSERT INTO conversation_follow_ups (id, workspace_id, agent_id, conversation_id, topic_id, armed_turn_id, asked_by_kind, asked_by_id, source_ts, due_at, state, woken_turn_id, ended_at) VALUES ($1, $2, $3, $4, $5, $6, 'slack_user', 'U0WOKE', '1700000000.000100', now() + interval '1 minute', 'woken', $6, now())",
        [
          randomUUID(),
          s.workspaceId,
          s.agentId,
          scope.conversation_id,
          scope.topic_id,
          turnId,
        ],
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
    ["one nobody kept the writer of", "agent", { kind: "unkept" }],
  ] as const)(
    "are none in a members' channel when one is %s, asked by the %s",
    async (_what, asker, other) => {
      expect(await readsOf([member, other], undefined, asker)).toEqual([]);
    },
  );

  test.each([
    ["the channel's", "member", ["everyone", "channel"]],
    ["none", "guest", []],
  ] as const)(
    "are %s when a %s asked for what woke the turn",
    async (_what, who, folders) => {
      expect(await readsOf([member], undefined, "agent", who)).toEqual([
        ...folders,
      ]);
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

describe("[보안] the folder a session that updates a repository's packages writes", () => {
  type Scene = Awaited<ReturnType<typeof scene>>;
  const team = (s: Scene): MemoryFolderKey => ({
    kind: "team",
    teamId: s.team,
  });
  /** A session handed the updates, closed to guests and told of no channel. */
  const updating = async (
    s: Scene,
    of: Parameters<Scene["session"]>[0] = {},
  ) => {
    const id = await s.session(of);
    await db
      .update(sessions)
      .set({ closedToGuests: true, toldChannelIds: [] })
      .where(eq(sessions.id, id));
    await recordUpdateSession(
      db,
      id,
      await packagesRepository(db, `app-${randomUUID()}`),
    );
    return id;
  };
  const forkOf = (id: string, source: string) =>
    db
      .update(sessions)
      .set({ forkedFromSessionId: source, forkedFromRevision: 1 })
      .where(eq(sessions.id, id));
  const carriedFrom = (id: string, source: string) =>
    db.insert(sessionCarriedTurns).values({
      sessionId: id,
      position: 0,
      fromSessionId: source,
      saidAt: new Date(),
    });

  test("is none a guest may read: its person's own as ever, and what the others are told stays", async () => {
    const s = await scene();
    const handed = await updating(s);
    const shown = await updating(s, { scope: "private" });
    const other = await s.session();
    for (const id of [handed, shown, other]) await s.turn(id);
    expect([
      await s.writes(handed),
      await s.writes(shown),
      await s.writes(other),
    ]).toEqual([null, "person", "team"]);
    const memory = await memorySince(db, handed, 1, s.readers);
    expect(memory.read.map(({ key }) => key.kind)).toEqual([
      "everyone",
      "team",
    ]);
    // Asked to remember something, it says that it was not saved, and why.
    expect(memory.saving).toBe("update");
    expect((await memorySince(db, shown, 1, s.readers)).saving).toBe("here");
  });

  /** Has the session read of `source`, by its words or how it stands alone. */
  const told = async (
    { readers }: Scene,
    id: string,
    source: string,
    statusOnly = false,
  ) => {
    const attemptId = `attempt-${randomUUID()}`;
    await db
      .update(turns)
      .set({ status: "running", attemptId })
      .where(eq(turns.sessionId, id));
    const reads = createWorkReadStoreWith(db, readers);
    const work = {
      id: source,
      channels: [],
      sources: [],
      staysPrivate: false,
      ...(statusOnly && { statusOnly: true as const }),
    };
    expect(
      await reads.keepForSession({ sessionId: id, attemptId }, [work]),
    ).toBe(true);
    return reads.updateNotSaved({ sessionId: id, attemptId });
  };

  test("is none a guest may read from when the session is told its words, however many others passed them on", async () => {
    const s = await scene();
    const source = await updating(s);
    const [first, second, own, listed] = [
      await s.session(),
      await s.session(),
      await s.session({ scope: "private" }),
      await s.session(),
    ];
    const ids = [first, second, own, listed];
    for (const id of ids) await s.turn(id);
    const writes = () => Promise.all(ids.map((id) => s.writes(id)));
    expect(await writes()).toEqual(["team", "team", "person", "team"]);
    // The turn that reads it is told that it saves no more.
    expect([
      await told(s, first, source),
      await told(s, second, first),
      await told(s, own, source),
      await told(s, listed, source, true),
    ]).toEqual([true, true, false, false]);
    expect(await writes()).toEqual([null, null, "person", "team"]);
    // The list a session was shown first takes nothing from what it reads next.
    expect(await told(s, listed, source)).toBe(true);
    expect(await s.writes(listed)).toBeNull();
  });

  test("and one told of other work closed to guests writes as before", async () => {
    const s = await scene();
    const other = await s.session();
    await db
      .update(sessions)
      .set({ closedToGuests: true, toldChannelIds: ["C1"] })
      .where(eq(sessions.id, other));
    const id = await s.session();
    await s.turn(id);
    expect(await told(s, id, other)).toBe(false);
    expect(await s.writes(id)).toBe("team");
  });

  test.each([
    ["kept as they are", null],
    ["kept before what they were of was written down", { ofUpdate: null }],
  ] as const)(
    "stays as the work it was told of is cleaned up or hidden, its reads %s",
    async (_, reads) => {
      const s = await scene();
      const other = await s.session();
      await db
        .update(sessions)
        .set({ closedToGuests: true, toldChannelIds: ["C1"] })
        .where(eq(sessions.id, other));
      for (const [source, written] of [
        [await updating(s), [null, "update"]],
        [other, ["team", "here"]],
      ] as const) {
        const id = await s.session();
        await s.turn(id);
        await told(s, id, source);
        if (reads !== null) await db.update(agentWorkReads).set(reads);
        const memory = async () => {
          const { write, saving } = await memorySince(db, id, 1, s.readers);
          return [write?.key.kind ?? null, saving];
        };
        expect(await memory()).toEqual([...written]);
        await insertHiddenConversation(db, {
          id: randomUUID(),
          workspaceId: s.workspaceId,
          sessionId: source,
          topicId: null,
          thread: null,
          reason: "mistake",
          userId: null,
          saw: true,
          at: new Date(),
        });
        expect(await memory()).toEqual([...written]);
        await s.purge(source);
        expect(await memory()).toEqual([...written]);
      }
    },
  );

  test("its turn is told to say that nothing was saved, and why", () => {
    for (const place of ["session", "thread"] as const) {
      const line = unsavedMemoryLine("update", place);
      expect(line).toContain("package update");
      expect(line).toContain("not saved");
      expect(line).toContain("this is why");
    }
  });

  test("is the channel's own only while nobody from outside is in it", async () => {
    const s = await scene();
    for (const [channelId, audience, written] of [
      ["C0PUBLIC", { kind: "workspace" }, null],
      ["C0GUESTS", { kind: "shared_channel" }, null],
      ["C0MEMBERS", { kind: "channel" }, "channel"],
    ] as const) {
      const under = await s.channel(channelId, {
        slackTeamId: "T1",
        channelId,
        ...audience,
      });
      const scope = audience.kind === "channel" ? "private_channel" : undefined;
      const handed = await updating(s, { under, ...(scope && { scope }) });
      const other = await s.session({ under, ...(scope && { scope }) });
      for (const id of [handed, other]) await s.turn(id);
      expect([channelId, await s.writes(handed)]).toEqual([channelId, written]);
      expect(await s.writes(other)).not.toBeNull();
    }
  });

  test.each([
    ["copied", forkOf],
    ["carried on", carriedFrom],
  ])(
    "is none a guest may read once %s, twice over and after the first is cleaned up",
    async (_, goOn) => {
      const s = await scene();
      const updated = await updating(s);
      const plain = await s.session();
      for (const [source, written] of [
        [updated, null],
        [plain, "team"],
      ] as const) {
        // As a turn that wrote is kept, so nothing else holds its copy back.
        await s.turn(source, [EVERYONE, team(s)], team(s));
        const [next, last] = [await s.session(), await s.session()];
        await goOn(next, source);
        await goOn(last, next);
        await s.turn(next, [EVERYONE, team(s)], team(s));
        await s.turn(last);
        expect([await s.writes(next), await s.writes(last)]).toEqual([
          written,
          written,
        ]);
        if (goOn !== carriedFrom) continue;
        await s.purge(source);
        expect([await s.writes(next), await s.writes(last)]).toEqual([
          written,
          written,
        ]);
      }
    },
  );

  test("is as before for another session closed to guests, and one that goes on from it", async () => {
    const s = await scene();
    const closed = await s.session();
    await db
      .update(sessions)
      .set({ closedToGuests: true, toldChannelIds: ["C1"] })
      .where(eq(sessions.id, closed));
    const next = await s.session();
    await carriedFrom(next, closed);
    // As a turn that wrote is kept, so nothing else holds back what follows.
    await s.turn(closed, [EVERYONE, team(s)], team(s));
    await s.turn(next);
    expect([await s.writes(closed), await s.writes(next)]).toEqual([
      "team",
      "team",
    ]);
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
