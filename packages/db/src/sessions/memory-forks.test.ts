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
import { memoryFoldersOf } from "../memory/index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { attempts, sessions } from "../schema.ts";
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
  const writes = async (id: string) =>
    (await memorySince(db, id, 1, s.readers)).write?.key.kind ?? null;
  return { ...s, idsOf, turn, forkOf, writes };
}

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
