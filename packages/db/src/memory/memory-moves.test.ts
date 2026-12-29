import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type AgentId,
  memoryMovedText,
  type UserId,
  type WorkspaceId,
} from "@werft-ai/contracts";
import type {
  Caller,
  DeletionRecords,
  MemoryDeletionRecord,
  MemoryFileReader,
  MemoryFolderKey,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { oldMemoryOfChannel } from "../access-control/index.ts";
import {
  createPostgresManagingTeamStore,
  createPostgresMemoryFileStore,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { memoryDocuments, sessions } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { createPostgresSlackOutboxStore } from "../surface/slack-outbox.ts";
import { holdFixtureTeam } from "../testing/fixture-team.ts";
import {
  answeringFiles,
  type OldRevision,
  oldMemoryScene,
  said,
} from "../testing/old-memory.ts";
import { acting, idOf, joinTeam, newTeam, person } from "../testing/people.ts";
import { seedSessionCleanup } from "../testing/session-cleanups.ts";
import { sha256 } from "./folder.ts";
import { deleteMemoryAgain, memoryFoldersOf } from "./index.ts";
import { createMemoryStoreWith } from "./memory-store.ts";
import { createPostgresMemoryRefusalListStore } from "./refusal-list.ts";
import { forgetUntakenOf } from "./session-purge.ts";

const at = (channelId: string) => ({ slackTeamId: "T1", channelId });

describe("the memory files that no folder could be chosen for", () => {
  let client: PGlite;
  let db: Database;
  let records: MemoryDeletionRecord[];
  let storeDown: boolean;

  beforeEach(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
    records = [];
    storeDown = false;
  });
  afterEach(() => client.close());

  const deletions: DeletionRecords = {
    write: async (record) => {
      if (storeDown) return "refused";
      records.push(record as MemoryDeletionRecord);
      return "stored";
    },
    list: async () => [],
    read: async () => "",
  };

  async function scene() {
    const s = await oldMemoryScene(client, db);
    const whole = createPostgresMemoryFileStore(db, deletions);
    const store = answeringFiles(whole);
    const admin = await person(db, s.workspaceId, "admin");
    /** `who` managing the agent, in those of its private channels now. */
    const as = (
      who: Caller,
      ...privateChannels: string[]
    ): MemoryFileReader => ({
      principal: who,
      manages: true,
      userId: idOf(who) as UserId,
      workspaceId: s.workspaceId as WorkspaceId,
      agentId: s.agentId as AgentId,
      viewer: {
        userId: idOf(who),
        apiKeyId: null,
        agentIds: [s.agentId],
        privateChannels,
      },
    });
    const paths = async (reader: MemoryFileReader) =>
      (await store.unplaced(reader)).map(({ path }) => path).sort();
    const shown = async (reader: MemoryFileReader) =>
      (await store.unplaced(reader)).map(({ document_id, revision }) => ({
        document_id,
        revision,
      }));
    const team = { kind: "team" as const, team_id: s.team };
    const preview = (reader: MemoryFileReader, ids: string[], alone = false) =>
      store.preview(reader, ids as never, async () => alone);
    return { ...s, whole, store, admin, as, paths, shown, team, preview };
  }
  type Scene = Awaited<ReturnType<typeof scene>>;

  const turnOf = (session: string, sequence: number, from: object[]) =>
    client.query(
      "INSERT INTO turns (session_id, sequence, message, status, sources) VALUES ($1, $2, 'hi', 'completed', $3)",
      [
        session,
        sequence,
        from.length === 0
          ? null
          : JSON.stringify({ direct: from, inherited: [] }),
      ],
    );
  const refusal = (
    s: Scene,
    path: string,
    of: { session: string | null; turn: number | null; folder?: string },
  ) =>
    client.query(
      "INSERT INTO memory_harvest_refusals (workspace_id, agent_id, path, body_sha256, reason, session_id, turn_id, folder_id) VALUES ($1, $2, $3, $4, 'secret', $5, $6, $7)",
      [
        s.workspaceId,
        s.agentId,
        path,
        sha256(randomUUID()),
        of.session,
        of.turn,
        of.folder ?? null,
      ],
    );
  const listsOf = () => {
    const lists = createPostgresMemoryRefusalListStore(db, "disabled");
    const named = async (reader: MemoryFileReader) => {
      const page = { ...reader, cursor: undefined, limit: 50 };
      return {
        held: (await lists.heldPage(page)).items.map(({ path }) => path).sort(),
        refused: (await lists.page(page)).items.map(({ path }) => path).sort(),
      };
    };
    return { lists, named };
  };

  /** Two places everyone who manages the agent may see: in no one folder. */
  const anywhere = async (s: Scene): Promise<OldRevision[]> => [
    { by: await s.session() },
    {
      by: await s.session({
        under: await s.channel("C0OPEN", { kind: "workspace" }),
      }),
      from: [said("C0OPEN")],
    },
  ];

  const receipts = async () =>
    (
      await client.query<{ operation: string; result: object }>(
        "SELECT operation, result FROM receipts ORDER BY created_at, id",
      )
    ).rows;

  test("a file is told of to those alone who may see every place it is from now", async () => {
    const s = await scene();
    const open = await s.channel("C0OPEN", { kind: "workspace" });
    const first = await s.channel("C0FIRST", {
      kind: "channel",
      ...at("C0FIRST"),
    });
    const second = await s.channel("C0SECOND", {
      kind: "channel",
      ...at("C0SECOND"),
    });
    // Public now, with a session of when it was private.
    const opened = await s.channel("C0OPENED", { kind: "workspace" });
    await s.session({ under: opened, scope: "private_channel" });
    const other = await person(db, s.workspaceId, "admin");
    const dm = await s.conversation({ personUserId: idOf(s.admin) });
    const inOpen = await s.session({ under: open });
    const inDm = await s.session({ under: dm, by: idOf(s.admin) });
    const asked = await s.attempt(inDm, "exited");
    await client.query(
      "INSERT INTO turns (session_id, sequence, message, status, attempt_id, requester_kind, requester_id, slack_message) VALUES ($1, 1, 'hi', 'completed', $2, 'user', $3, $4)",
      [
        inDm,
        asked,
        idOf(s.admin),
        JSON.stringify({
          ...said("D0ADMIN"),
          thread_ts: null,
          permalink: null,
        }),
      ],
    );
    const fork = await s.session({ by: idOf(other) });
    await db
      .update(sessions)
      .set({
        forkedFromSessionId: await s.session({
          under: first,
          scope: "private_channel",
        }),
        forkedFromRevision: 1,
      })
      .where(eq(sessions.id, fork));
    const files: Record<string, OldRevision[]> = {
      // Nothing says where these are from.
      "no-record.md": [{}],
      "werft-alone.md": [{ system: true }],
      "open.md": [{ by: await s.session() }, { by: inOpen }],
      "MEMORY.md": [{ by: inOpen }],
      "one-channel.md": [
        { by: inOpen, from: [said("C0OPEN"), said("C0FIRST")] },
      ],
      "both-channels.md": [
        { by: inOpen, before: [said("C0FIRST")], from: [said("C0SECOND")] },
      ],
      // Written over since: the earlier revision goes with the file.
      "an-earlier-revision.md": [
        { by: inOpen, from: [said("C0FIRST")] },
        { by: inOpen, from: [said("C0OPEN")] },
      ],
      "a-fork-of-the-channel.md": [{ by: fork }],
      "from-when-it-was-private.md": [{ by: inOpen, from: [said("C0OPENED")] }],
      "a-dm.md": [{ by: inOpen }, { by: inDm, from: [said("D0ADMIN")] }],
      "a-dm-and-a-channel.md": [
        { by: inDm, from: [said("D0ADMIN"), said("C0FIRST")] },
      ],
      "alone.md": [
        { by: inOpen },
        { by: await s.session({ by: idOf(other), scope: "private" }) },
      ],
      // Recorded, and who may see it now cannot be told.
      "a-channel-not-known.md": [{ by: inOpen, from: [said("C0NOWHERE")] }],
      "somebodys-dm.md": [{ by: inOpen, from: [said("D0SOMEBODY")] }],
      "an-input-not-known.md": [
        { by: inOpen, from: [{ input_id: randomUUID() }] },
      ],
      "a-session-gone.md": [{ by: randomUUID() }],
      "too-many-sources.md": [{ by: inOpen, from: [], overflow: true }],
    };
    for (const [path, revisions] of Object.entries(files)) {
      await s.file(path, ...revisions);
    }
    const toAll = ["MEMORY.md", "no-record.md", "open.md", "werft-alone.md"];
    const seen = async (reader: MemoryFileReader) =>
      (await s.paths(reader)).filter((path) => !toAll.includes(path));
    expect(await s.paths(s.as(other))).toEqual([...toAll, "alone.md"].sort());
    expect(await seen(s.as(s.admin))).toEqual(["a-dm.md"]);
    expect(await seen(s.as(s.admin, first))).toEqual([
      "a-dm-and-a-channel.md",
      "a-dm.md",
      "a-fork-of-the-channel.md",
      "an-earlier-revision.md",
      "one-channel.md",
    ]);
    expect(await seen(s.as(other, first, second))).toEqual([
      "a-fork-of-the-channel.md",
      "alone.md",
      "an-earlier-revision.md",
      "both-channels.md",
      "one-channel.md",
    ]);
    expect(await seen(s.as(other, opened))).toEqual([
      "alone.md",
      "from-when-it-was-private.md",
    ]);
    // A key manages nothing, whatever channels it is said to be in.
    const key = s.as(s.admin, first, second);
    expect(
      await s.paths({
        ...key,
        viewer: { ...key.viewer, apiKeyId: randomUUID() },
      }),
    ).toEqual([]);

    // The old index alone is not to be moved.
    const all = await s.store.unplaced(s.as(s.admin, first));
    expect(all.flatMap(({ path, movable }) => (movable ? [] : [path]))).toEqual(
      ["MEMORY.md"],
    );

    // One not told of is not there by its id either.
    const hidden = all.find(({ path }) => path === "one-channel.md");
    const stranger = s.as(other);
    const id = hidden?.document_id as never;
    expect(await s.store.readUnplaced(stranger, id)).toBeNull();
    const one = [{ document_id: id, revision: 1 }];
    expect(await s.store.delete(stranger, one)).toEqual([
      { document_id: id, refused: "not_found" },
    ]);
    expect(await s.store.move(stranger, s.team, one)).toEqual([
      { document_id: id, receipt_id: null, refused: "not_found" },
    ]);
    const index = all.find(({ path }) => path === "MEMORY.md");
    const indexId = index?.document_id as never;
    expect(
      await s.store.move(stranger, s.team, [
        { document_id: indexId, revision: 1 },
      ]),
    ).toEqual([
      { document_id: indexId, receipt_id: null, refused: "not_movable" },
    ]);
    expect(await receipts()).toEqual([]);
  });

  test("the lists of what was not kept name no file its reader is not told of", async () => {
    const s = await scene();
    const first = await s.channel("C0FIRST", {
      kind: "channel",
      ...at("C0FIRST"),
    });
    const by = await s.session();
    const hidden = await s.file("a.md", { by, from: [said("C0FIRST")] });
    const open = await s.file("b.md", { by });
    for (const [index, [documentId, path, channelId]] of [
      [hidden, "a.md", "C0FIRST"] as const,
      [open, "b.md", null] as const,
    ].entries()) {
      await client.query(
        "INSERT INTO memory_revisions (document_id, revision, title, body, body_sha256, scan_status, author_session_id) VALUES ($1, 2, $2, 'held', $3, 'quarantined', $4)",
        [documentId, path, "e".repeat(64), by],
      );
      await turnOf(by, index + 1, channelId === null ? [] : [said(channelId)]);
      await refusal(s, path, { session: by, turn: index + 1 });
    }
    const { lists, named } = listsOf();
    expect(await named(s.as(s.admin))).toEqual({
      held: ["b.md"],
      refused: ["b.md"],
    });
    expect(await named(s.as(s.admin, first))).toEqual({
      held: ["a.md", "b.md"],
      refused: ["a.md", "b.md"],
    });
    expect(
      await lists.erase({
        ...s.as(s.admin),
        documentId: hidden as never,
        revision: 2,
        erasedBy: s.as(s.admin).userId,
      }),
    ).toEqual({ outcome: "not_found" });
  });

  test("a line of what was not kept is told to those who may see its session and what that was told, whatever became of the file", async () => {
    const s = await scene();
    const first = await s.channel("C0FIRST", {
      kind: "channel",
      ...at("C0FIRST"),
    });
    const inside = s.as(await person(db, s.workspaceId, "admin"), first);
    const outside = s.as(s.admin);
    const by = await s.session({ under: first, scope: "private_channel" });
    await turnOf(by, 1, [said("C0FIRST")]);
    const from = { by, from: [said("C0FIRST")] };
    // One that never was, one deleted, one in the channel's folder by now and
    // written there since, and all of a turn at once.
    const gone = await s.file("gone.md", from);
    const sorted = await s.file("sorted.md", from);
    for (const path of ["never.md", "gone.md", "sorted.md", "(turn)"]) {
      await refusal(s, path, { session: by, turn: 1 });
    }
    // Of a session everyone here may see: one that was told of the channel,
    // one that was not, and one whose turn is not known.
    const open = await s.session();
    await turnOf(open, 1, [said("C0FIRST")]);
    await turnOf(open, 2, []);
    await refusal(s, "told.md", { session: open, turn: 1 });
    await refusal(s, "open.md", { session: open, turn: 2 });
    await refusal(s, "no-turn.md", { session: open, turn: null });
    // All of a turn names no file: whoever sees its session is told.
    await refusal(s, "(turn)", { session: open, turn: 1 });
    await refusal(s, "no-session.md", { session: null, turn: null });
    // Of one everyone may see too, forked from the channel's.
    const fork = await s.session();
    await db
      .update(sessions)
      .set({ forkedFromSessionId: by, forkedFromRevision: 1 })
      .where(eq(sessions.id, fork));
    await turnOf(fork, 1, []);
    await refusal(s, "of-a-fork.md", { session: fork, turn: 1 });
    const { lists, named } = listsOf();
    const theirs = ["(turn)", "open.md"];
    const all = [
      "(turn)",
      "(turn)",
      "gone.md",
      "never.md",
      "of-a-fork.md",
      "open.md",
      "sorted.md",
      "told.md",
    ];
    const told = async () => [
      (await named(outside)).refused,
      (await named(inside)).refused,
    ];
    expect(await told()).toEqual([theirs, all]);
    expect(
      await s.store.delete(inside, [
        { document_id: gone as never, revision: 1 },
      ]),
    ).toEqual([{ document_id: gone as never, refused: null }]);
    expect(await told()).toEqual([theirs, all]);
    await s.sort();
    expect((await s.folders())["sorted.md"]).toBe("channel:T1:C0FIRST");
    const reverted = await createMemoryStoreWith(
      db,
      s.readers,
      "disabled",
      async () => {},
    ).revertFile({ ...inside, documentId: sorted as never, revision: 1 });
    expect(reverted.outcome).toBe("done");
    expect(await told()).toEqual([theirs, all]);

    // Page by page too: nothing says that there are others.
    const paged: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await lists.page({ ...outside, cursor, limit: 1 });
      expect(page.items).toHaveLength(1);
      paged.push(...page.items.map(({ path }) => path));
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);
    expect(paged.sort()).toEqual(theirs);
  });

  test("what is from a session whose readers are not known is told to nobody, by its name or in a count", async () => {
    const s = await scene();
    const own = await s.session({ by: idOf(s.admin), scope: "private" });
    const fork = await s.session();
    await db
      .update(sessions)
      .set({ forkedFromSessionId: own, forkedFromRevision: 1 })
      .where(eq(sessions.id, fork));
    const open = await s.session();
    for (const session of [own, fork, open]) await turnOf(session, 1, []);
    await s.file("own.md", { by: own });
    await s.file("mixed.md", { by: own }, { by: open });
    await s.file("of-a-fork.md", { by: fork });
    await s.file("open.md", { by: open });
    await refusal(s, "own-line.md", { session: own, turn: 1 });
    await refusal(s, "fork-line.md", { session: fork, turn: 1 });
    await refusal(s, "(turn)", { session: own, turn: 1 });
    await refusal(s, "open-line.md", { session: open, turn: 1 });
    const { named } = listsOf();
    const to = await newTeam(db, s.admin);
    await joinTeam(db, s.admin, to, await person(db, s.workspaceId, "member"));
    const seen = async (who: Caller) => ({
      files: await s.paths(s.as(who)),
      lines: (await named(s.as(who))).refused,
    });
    const counted = async () => {
      const change = await createPostgresManagingTeamStore(db).preview({
        actor: acting(s.admin),
        agentId: s.agentId,
        teamId: to,
        sees: { agentIds: [s.agentId], privateChannels: [] },
      });
      if (change.outcome !== "preview") throw new Error(change.outcome);
      return change.preview.memory_file_count;
    };
    const rest = { files: ["open.md"], lines: ["open-line.md"] };
    const other = await person(db, s.workspaceId, "admin");
    expect(await seen(s.admin)).toEqual({
      files: ["mixed.md", "of-a-fork.md", "open.md", "own.md"],
      lines: ["(turn)", "fork-line.md", "open-line.md", "own-line.md"],
    });
    expect(await counted()).toBe(4);
    expect(await seen(other)).toEqual(rest);
    await s.purge(own, true);
    expect(await seen(s.admin)).toEqual(rest);
    expect(await seen(other)).toEqual(rest);
    expect(await counted()).toBe(1);
  });

  test("a channel not known to have been public all along is told of to those in it alone", async () => {
    const s = await scene();
    const was = await s.channel("C0WAS", { kind: "workspace" });
    const then = await s.session({ under: was, scope: "private_channel" });
    const from = await s.session();
    await s.file("was.md", { by: from, from: [said("C0WAS")] });
    await turnOf(from, 1, [said("C0WAS")]);
    await refusal(s, "was-line.md", { session: from, turn: 1 });
    const { named } = listsOf();
    const names = async (...privateChannels: string[]) => [
      ...(await s.paths(s.as(s.admin, ...privateChannels))),
      ...(await named(s.as(s.admin, ...privateChannels))).refused,
    ];
    // One known to be of the open channel leaves it open.
    const open = await s.channel("C0OPEN", { kind: "workspace" });
    await s.purge(await s.session({ under: open }));
    await s.file("open.md", { by: from, from: [said("C0OPEN")] });
    expect(await names()).toEqual(["open.md"]);
    await client.query("DELETE FROM memory_documents WHERE path = 'open.md'");
    await s.purge(then, true);
    expect(await names()).toEqual([]);
    expect(await names(was)).toEqual(["was.md", "was-line.md"]);
    // Nor does it go where others are told of it without a word to the channel.
    const [file] = await s.shown(s.as(s.admin, was));
    const { destinations } = await s.preview(s.as(s.admin, was), [
      file?.document_id as string,
    ]);
    expect(
      destinations.map(({ kind, notices }) => [
        kind,
        notices.map(({ channel }) => channel.channel_id),
      ]),
    ).toEqual([
      ["everyone", ["C0WAS"]],
      ["team", ["C0WAS"]],
      ["channel", []],
    ]);
  });

  test("a file from a session whose readers are not known counts as a private channel's", async () => {
    const s = await scene();
    const gone = await s.session();
    await s.file("gone.md", { by: gone });
    await s.file("open.md", { by: await s.session() });
    const ofChannel = async () =>
      rowsOf(
        await db.execute(
          sql`SELECT d.path FROM memory_documents d
            WHERE ${oldMemoryOfChannel(sql`d`)} ORDER BY d.path`,
        ),
      );
    expect(await ofChannel()).toEqual([]);
    await s.purge(gone, true);
    expect(await ofChannel()).toEqual([{ path: "gone.md" }]);
  });

  test.each(["deleted", "purged"] as const)(
    "what is from sessions %s since is told to the person of a one-to-one conversation, those in the private channel now, and else to who started it",
    async (state) => {
      const s = await scene();
      const first = await s.channel("C0FIRST", {
        kind: "channel",
        ...at("C0FIRST"),
      });
      // Public now, and private when the session was held.
      const was = await s.channel("C0WAS", { kind: "workspace" });
      const open = await s.channel("C0OPEN", { kind: "workspace" });
      const plain = await person(db, s.workspaceId, "member");
      const by = idOf(s.admin);
      const inDm = await s.session({
        under: await s.conversation({ personUserId: idOf(plain) }),
        by: idOf(plain),
      });
      const scope = "private_channel";
      const held = {
        "own.md": await s.session({ by, scope: "private" }),
        "all.md": await s.session({ by }),
        "public.md": await s.session({ by, under: open }),
        "channel.md": await s.session({ by, under: first, scope }),
        "was.md": await s.session({ by, under: was, scope }),
        "dm.md": inDm,
        "elsewhere.md": await s.session({ by }),
      };
      await client.exec("SET session_replication_role = replica");
      await client.query(
        "UPDATE sessions SET workspace_id = gen_random_uuid() WHERE id = $1",
        [held["elsewhere.md"]],
      );
      await client.exec("SET session_replication_role = origin");
      // The turns are emptied; the thread it was held in stays.
      await client.query(
        `INSERT INTO session_links (id, workspace_id, owner_id, session_id,
          installation_id, surface_binding_id, surface_ref, channel_id,
          thread_id, opened_by_ts, agent_id, release_id)
        SELECT gen_random_uuid(), s.workspace_id, s.owner_id, s.id,
          b.installation_id, b.id, 'T1:D0PLAIN:1.1', 'D0PLAIN', '1.1', '1.1',
          b.agent_id, s.agent_release_id
        FROM sessions s, surface_bindings b
        WHERE s.id = $1 AND b.external_surface_id = 'C0FIRST'`,
        [inDm],
      );
      for (const [path, session] of Object.entries(held)) {
        await s.file(path, {
          by: session,
          from: path === "dm.md" ? [said("D0PLAIN")] : [],
        });
      }
      await s.file("dm-line.md", { by: inDm });
      // From a one-to-one conversation that is not known to be theirs.
      await s.file("dm-other.md", { by: inDm, from: [said("D0OTHER")] });
      await s.file("dm-team.md", {
        by: inDm,
        from: [{ ...said("D0PLAIN"), team_id: "T2" }],
      });
      await s.file(
        "two.md",
        { by: held["own.md"] },
        { by: held["channel.md"] },
      );
      for (const sessionId of Object.values(held)) {
        if (state === "purged") await s.purge(sessionId);
        else {
          const { workspaceId } = s;
          await seedSessionCleanup(db, { sessionId, workspaceId, state });
        }
      }
      const started = ["all.md", "own.md", "public.md"];
      const other = await person(db, s.workspaceId, "admin");
      expect(await s.paths(s.as(s.admin))).toEqual(started);
      expect(await s.paths(s.as(other))).toEqual([]);
      expect(await s.paths(s.as(other, first))).toEqual(["channel.md"]);
      expect(await s.paths(s.as(other, was))).toEqual(["was.md"]);
      expect(await s.paths(s.as(s.admin, first))).toEqual(
        [...started, "channel.md", "two.md"].sort(),
      );
      // Of what they do not manage, their own conversations' alone.
      const alone = (who: Caller) => ({ ...s.as(who), manages: false });
      expect(await s.paths(alone(plain))).toEqual(["dm-line.md", "dm.md"]);
      expect(await s.paths(alone(s.admin))).toEqual([]);

      const goesTo = async (reader: MemoryFileReader, path: string) => {
        const files = await s.store.unplaced(reader);
        const id = files.find((file) => file.path === path)?.document_id;
        const { destinations } = await s.preview(reader, [id as string]);
        return destinations.map(({ kind, notices }) => [
          kind,
          ...notices.map(({ channel }) => channel.channel_id),
        ]);
      };
      for (const [path, reader, channelId] of [
        ["channel.md", s.as(other, first), "C0FIRST"],
        ["was.md", s.as(other, was), "C0WAS"],
      ] as const) {
        expect([path, await goesTo(reader, path)]).toEqual([
          path,
          [["everyone", channelId], ["team", channelId], ["channel"]],
        ]);
      }
      expect(await goesTo(alone(plain), "dm.md")).toEqual([["person"]]);
      expect(await goesTo(s.as(s.admin), "own.md")).toEqual([
        ["everyone"],
        ["team"],
      ]);
    },
  );

  test("why a revision of an old file was held is still told after its conversation is deleted, whichever folder the file is in", async () => {
    const s = await scene();
    const by = await s.session();
    const held = async (path: string, body: string) => {
      const id = await s.file(path, { by });
      await client.query(
        "INSERT INTO memory_revisions (document_id, revision, title, body, body_sha256, scan_status, author_session_id) VALUES ($1, 2, 'a file', $2, $3, 'quarantined', $4)",
        [id, body, sha256(body), by],
      );
      await client.query(
        "INSERT INTO memory_harvest_refusals (workspace_id, agent_id, path, body_sha256, reason, session_id) VALUES ($1, $2, $3, $4, 'size', $5)",
        [s.workspaceId, s.agentId, path, sha256(body), by],
      );
    };
    await held("sorted.md", "one");
    await s.sort();
    expect(await s.folders()).toEqual({
      "sorted.md": `team:${s.team.team_id}`,
    });
    await held("in-none.md", "two");
    await refusal(s, "no-file.md", { session: by, turn: null });
    const { lists } = listsOf();
    const causes = async () =>
      (
        await lists.heldPage({ ...s.as(s.admin), cursor: undefined, limit: 50 })
      ).items
        .map(({ path, cause }) => [path, cause])
        .sort();
    const apart = [
      ["in-none.md", "held_apart"],
      ["sorted.md", "held_apart"],
    ];
    expect(await causes()).toEqual(apart);
    await forgetUntakenOf(db, [by]);
    expect(await causes()).toEqual(apart);
    const { rows } = await client.query(
      "SELECT path FROM memory_harvest_refusals ORDER BY path",
    );
    expect(rows).toEqual([{ path: "in-none.md" }, { path: "sorted.md" }]);
  });

  test("a line for a folder is told to those who read that folder", async () => {
    const s = await scene();
    const mine: MemoryFolderKey = { kind: "person", userId: idOf(s.admin) };
    const [folder] = await memoryFoldersOf(
      db,
      { workspaceId: s.workspaceId, agentId: s.agentId },
      [mine],
    );
    const by = await s.session();
    await turnOf(by, 1, []);
    await refusal(s, "mine.md", {
      session: by,
      turn: 1,
      folder: folder?.id as string,
    });
    const { named } = listsOf();
    const other = await person(db, s.workspaceId, "admin");
    expect((await named(s.as(s.admin))).refused).toEqual(["mine.md"]);
    expect((await named(s.as(other))).refused).toEqual([]);
  });

  test("a move is taken back only by those who are told of the file", async () => {
    const s = await scene();
    const alone = await s.session({ by: idOf(s.admin), scope: "private" });
    await s.file("alone.md", { by: alone });
    const mover = s.as(s.admin);
    const [moved] =
      (await s.store.move(mover, s.team, await s.shown(mover))) ?? [];
    const receiptId = moved?.receipt_id as string;
    const other = s.as(await person(db, s.workspaceId, "admin"));
    expect(await s.store.moveBack(other, [receiptId])).toEqual([
      { receipt_id: receiptId, refused: "not_found" },
    ]);
    expect(await s.folders()).toEqual({ "alone.md": `team:${s.team.team_id}` });
    expect(await s.store.moveBack(mover, [receiptId])).toEqual([
      { receipt_id: receiptId, refused: null },
    ]);
  });

  test("a change of managing team counts the files whoever opens it is told of, and says nothing of the others", async () => {
    const s = await scene();
    const first = await s.channel("C0FIRST", {
      kind: "channel",
      ...at("C0FIRST"),
    });
    const to = await newTeam(db, s.admin);
    await joinTeam(db, s.admin, to, await person(db, s.workspaceId, "member"));
    const counted = async (told: boolean, ...privateChannels: string[]) => {
      const seen = await createPostgresManagingTeamStore(db).preview({
        actor: acting(s.admin),
        agentId: s.agentId,
        teamId: to,
        ...(told && { sees: { agentIds: [s.agentId], privateChannels } }),
      });
      if (seen.outcome !== "preview") throw new Error(seen.outcome);
      return seen.preview.memory_file_count;
    };
    await s.file("open.md", { by: await s.session() });
    const before = await counted(true);
    expect(before).toBe(1);
    const by = await s.session({ under: first, scope: "private_channel" });
    await s.file("a.md", { by, from: [said("C0FIRST")] });
    expect(await counted(true)).toBe(before);
    // Without a word on what they see, of no channel.
    expect(await counted(false)).toBe(before);
    expect(await counted(true, first)).toBe(2);
  });

  test("a file is read whole, with the name and description it gives itself", async () => {
    const s = await scene();
    const body =
      '---\nname: "How notices are written"\ndescription: Short\n---\n- one thing\n';
    await s.file("tone.md", { body });
    await s.file("plain.md", { body: "- no front matter\n" });
    const reader = s.as(s.admin);
    const files = await s.store.unplaced(reader);
    expect(
      files
        .map(({ document_id: _, ...file }) => file)
        .sort((a, b) => (a.path < b.path ? -1 : 1)),
    ).toEqual([
      {
        path: "plain.md",
        revision: 1,
        name: null,
        description: null,
        movable: true,
      },
      {
        path: "tone.md",
        revision: 1,
        name: "How notices are written",
        description: "Short",
        movable: true,
      },
    ]);
    const tone = files.find(({ path }) => path === "tone.md");
    expect(
      await s.store.readUnplaced(reader, tone?.document_id as never),
    ).toMatchObject({ path: "tone.md", body });
  });

  test("moving puts files in the folder that was chosen and nowhere else, and moving back takes them out", async () => {
    const s = await scene();
    const places = await anywhere(s);
    await s.file("a.md", ...places);
    await s.file("b.md", ...places);
    const mover = s.as(s.admin);
    const files = await s.shown(mover);
    const moved = await s.store.move(mover, s.team, files);
    expect(moved?.map(({ refused }) => refused)).toEqual([null, null]);
    expect(await s.folders()).toEqual({
      "a.md": `team:${s.team.team_id}`,
      "b.md": `team:${s.team.team_id}`,
    });
    expect(await s.paths(mover)).toEqual([]);
    // To where it is already is no move.
    expect(await s.store.move(mover, s.team, files)).toEqual(
      files.map(({ document_id }) => ({
        document_id,
        receipt_id: null,
        refused: null,
      })),
    );
    const receiptIds = moved?.map(({ receipt_id }) => receipt_id as string);
    expect(await s.store.moveBack(mover, receiptIds ?? [])).toEqual(
      (receiptIds ?? []).map((receipt_id) => ({ receipt_id, refused: null })),
    );
    expect(await s.folders()).toEqual({ "a.md": null, "b.md": null });
    expect(await s.shown(mover)).toEqual(files);
    expect((await receipts()).map(({ operation }) => operation).sort()).toEqual(
      [
        "move_memory_file",
        "move_memory_file",
        "move_memory_file_back",
        "move_memory_file_back",
      ],
    );
    expect(JSON.stringify(await receipts()).includes("a.md")).toBe(false);

    // From one folder to another, and back to the one it was in.
    await s.store.move(mover, s.team, files);
    const on = await s.store.move(mover, { kind: "everyone" }, files);
    expect(await s.folders()).toEqual({
      "a.md": "everyone",
      "b.md": "everyone",
    });
    await s.store.moveBack(
      mover,
      (on ?? []).map(({ receipt_id }) => receipt_id as string),
    );
    expect(await s.folders()).toEqual({
      "a.md": `team:${s.team.team_id}`,
      "b.md": `team:${s.team.team_id}`,
    });
  });

  test("a file that cannot be moved is left with its reason, and the others are moved", async () => {
    const s = await scene();
    const places = await anywhere(s);
    const old = await s.file("taken.md", ...places);
    const later = await s.file("later.md", ...places);
    await s.file("goes.md", ...places);
    const mover = s.as(s.admin);
    const files = await s.shown(mover);
    // The team's folder gets a file of the same path meanwhile, and another
    // of the files a new revision.
    await s.file("own.md", { by: await s.session() });
    await s.sort();
    const [own] = await db
      .select()
      .from(memoryDocuments)
      .where(eq(memoryDocuments.path, "own.md"));
    await db
      .update(memoryDocuments)
      .set({ scope: "folder", sortedRevision: null, path: "taken.md" })
      .where(eq(memoryDocuments.id, own?.id ?? ""));
    await s.revise(later, 3, { by: await s.session() });
    const moved = await s.store.move(mover, s.team, files);
    const byId = new Map(
      moved?.map(({ document_id, refused }) => [
        document_id as string,
        refused,
      ]),
    );
    expect([byId.get(old), byId.get(later)]).toEqual(["name_taken", "changed"]);
    expect(
      [...byId.values()].filter((refused) => refused === null),
    ).toHaveLength(1);
    expect(await s.paths(mover)).toEqual(["later.md", "taken.md"]);
    expect((await receipts()).map(({ operation }) => operation)).toEqual([
      "move_memory_file",
    ]);
  });

  test("a move is not undone once the file was written, or for another agent's move", async () => {
    const s = await scene();
    const id = await s.file("a.md", ...(await anywhere(s)));
    const mover = s.as(s.admin);
    const [moved] =
      (await s.store.move(mover, s.team, await s.shown(mover))) ?? [];
    const receiptId = moved?.receipt_id as string;
    expect(
      await s.store.moveBack({ ...mover, agentId: randomUUID() as AgentId }, [
        receiptId,
      ]),
    ).toEqual([{ receipt_id: receiptId, refused: "not_found" }]);
    // A session of the team's wrote it: it is the folder's own from then on.
    await s.revise(id, 3, { by: await s.session() });
    await db
      .update(memoryDocuments)
      .set({ scope: "folder", sortedRevision: null })
      .where(eq(memoryDocuments.id, id));
    expect(await s.store.moveBack(mover, [receiptId])).toEqual([
      { receipt_id: receiptId, refused: "changed" },
    ]);
    expect(await s.folders()).toEqual({ "a.md": `team:${s.team.team_id}` });
  });

  test("the preview names who hears each folder and counts the running sessions that have a file; the team's folder is there only while a team manages the agent", async () => {
    const s = await scene();
    const places = await anywhere(s);
    const a = await s.file("a.md", ...places);
    const b = await s.file("b.md", ...places);
    const running = await s.session();
    await s.attempt(running, "running", [a, b]);
    await s.attempt(await s.session(), "running", [b]);
    await s.attempt(await s.session(), "exited", [a]);
    await person(db, s.workspaceId, "member");
    const mover = s.as(s.admin);
    const both = await s.preview(mover, [a, b]);
    expect(both.running_sessions).toBe(2);
    expect(
      both.destinations.map(({ kind, people_count }) => [kind, people_count]),
    ).toEqual([
      ["everyone", 3],
      ["team", 2],
    ]);
    // The team's own and the workspace's owner, never the other member.
    expect(
      both.destinations
        .find(({ kind }) => kind === "team")
        ?.people.map(({ id }) => id as string)
        .sort(),
    ).toEqual([s.maker, mover.userId as string].sort());
    expect((await s.preview(mover, [a])).running_sessions).toBe(1);
    expect(
      await s.store.move(mover, { kind: "team", team_id: randomUUID() }, [
        { document_id: a as never, revision: 2 },
      ]),
    ).toBeNull();
    await holdFixtureTeam(db, s.workspaceId);
    expect(
      (await s.preview(mover, [a])).destinations.map(({ kind }) => kind),
    ).toEqual(["everyone"]);
    expect(
      await s.store.move(mover, s.team, [
        { document_id: a as never, revision: 2 },
      ]),
    ).toBeNull();
  });

  /** What the channels were told: the plain words, and those for members. */
  const told = async () =>
    (
      await client.query<{
        channel_id: string;
        body: { text: string; for_members?: string };
      }>("SELECT channel_id, body FROM slack_outbox ORDER BY seq")
    ).rows.map(({ channel_id, body }) => [
      channel_id,
      body.text,
      body.for_members ?? null,
    ]);
  const everyone = { kind: "everyone" } as const;

  test("a private channel is told once of what was learned in it going to others, and once of its coming back: who, how many and where only for members", async () => {
    const s = await scene();
    const first = await s.channel("C0FIRST", {
      kind: "channel",
      ...at("C0FIRST"),
    });
    await client.query(
      "UPDATE users SET display_name = '<!here> Someone', locale = 'en' WHERE id = $1",
      [idOf(s.admin)],
    );
    const from = [said("C0FIRST")];
    await s.file("a.md", { by: await s.session(), from });
    const b = await s.file("b.md", { by: await s.session(), from });
    await s.file("open.md", { by: await s.session() });
    const [folder] = await memoryFoldersOf(db, s, [
      { kind: "channel", ...at("C0FIRST") },
    ]);
    // One in the channel's folder, one in none.
    await db
      .update(memoryDocuments)
      .set({ scope: "folder", folderId: folder?.id as string })
      .where(eq(memoryDocuments.id, b));
    const mover = s.as(s.admin, first);
    const files = [
      ...(await s.shown(mover)),
      { document_id: b as never, revision: 1 },
    ];
    const ids = files.map(({ document_id }) => document_id as string);
    const noticesFor = async (alone: () => Promise<boolean>) =>
      (await s.store.preview(mover, ids as never, alone)).destinations.flatMap(
        ({ kind, notices }) => (kind === "everyone" ? notices : []),
      );
    const channel = {
      slack_team_id: "T1",
      channel_id: "C0FIRST",
      name: null,
    };
    const words = (count: number, person = "<!here> Someone") =>
      memoryMovedText("en", { person, to: everyone, count });
    const { plain } = words(2);
    expect(await noticesFor(async () => true)).toEqual([
      { channel, text: words(2).members as string, plain: false },
    ]);
    for (const alone of [
      async () => false,
      () => Promise.reject(new Error("Slack did not answer")),
    ]) {
      expect(await noticesFor(alone)).toEqual([
        { channel, text: plain, plain: true },
      ]);
    }
    expect(await told()).toEqual([]);

    const moved = await s.store.move(mover, everyone, files);
    const escaped = "&lt;!here&gt; Someone";
    // Whoever is in the channel as it is sent decides between the two.
    expect(await told()).toEqual([
      ["C0FIRST", plain, words(2, escaped).members],
    ]);
    // What everyone hears already is no news to the channel.
    const [one] = files;
    const on = await s.store.move(mover, s.team, [one as never]);
    await s.store.moveBack(mover, [on?.[0]?.receipt_id as string]);
    expect(await told()).toHaveLength(1);

    const receiptOf = (id: string) =>
      moved?.find(({ document_id }) => document_id === id)
        ?.receipt_id as string;
    await s.store.moveBack(mover, [receiptOf(b)]);
    const back = memoryMovedText(
      "en",
      { person: escaped, to: everyone, count: 1 },
      true,
    );
    expect((await told()).slice(1)).toEqual([
      ["C0FIRST", back.plain, back.members],
    ]);
  });

  test("a channel where posting is turned off is told of neither the move nor its undoing, as of each, and the answers and the audit log say so", async () => {
    const s = await scene();
    const first = await s.channel("C0FIRST", {
      kind: "channel",
      ...at("C0FIRST"),
    });
    const from = { by: await s.session(), from: [said("C0FIRST")] };
    await s.file("a.md", from);
    await s.file("b.md", from);
    const mover = s.as(s.admin, first);
    const files = await s.shown(mover);
    const ids = files.map(({ document_id }) => document_id as string);
    const calls = (on: boolean) =>
      client.query(
        "UPDATE workspaces SET settings = settings || jsonb_build_object('shared_channel_calls', $1::boolean)",
        [on],
      );
    const shares = (by: boolean) =>
      client.query(
        "UPDATE surface_bindings SET external_shared = $1, external_shared_at = now()",
        [by],
      );
    const channel = {
      slack_team_id: "T1",
      channel_id: "C0FIRST",
      name: null,
    };
    const texts = async () =>
      (await s.preview(mover, ids)).destinations.flatMap(({ kind, notices }) =>
        kind === "everyone" ? notices.map(({ text }) => text) : [],
      );
    /** Moves both and takes them back, `between` the window and the move. */
    const round = async (between: () => Promise<unknown>) => {
      const before = (await told()).length;
      await between();
      const moved = await s.whole.move(mover, everyone, files);
      expect(moved?.files.map(({ refused }) => refused)).toEqual([null, null]);
      const back = await s.whole.moveBack(
        mover,
        (moved?.files ?? []).map(({ receipt_id }) => receipt_id as string),
      );
      expect(back.files.map(({ refused }) => refused)).toEqual([null, null]);
      expect(await s.shown(mover)).toEqual(files);
      return {
        notices: [...(moved?.notices ?? []), ...back.notices],
        lines: (await told()).length - before,
        kept: (await receipts())
          .slice(-4)
          .map(({ result }) => [
            (result as Record<string, unknown>).told_channels,
            (result as Record<string, unknown>).posting_off_channels,
          ]),
      };
    };
    const spoken = {
      notices: [
        { channel, told: true },
        { channel, told: true },
      ],
      lines: 2,
      kept: [
        [1, 0],
        [1, 0],
        [1, 0],
        [1, 0],
      ],
    };
    const silent = {
      notices: [
        { channel, told: false },
        { channel, told: false },
      ],
      lines: 0,
      kept: [
        [0, 1],
        [0, 1],
        [0, 1],
        [0, 1],
      ],
    };

    await shares(true);
    expect(await texts()).toEqual([expect.any(String)]);
    expect(await round(async () => {})).toEqual(spoken);
    // Turned off once the window is open.
    expect(await round(() => calls(false))).toEqual(silent);
    expect(await texts()).toEqual([null]);
    // The company's own channel is told whatever the setting says.
    expect(await round(() => shares(false))).toEqual(spoken);
    expect(await texts()).toEqual([expect.any(String)]);

    // Learned of as Slack is asked who is in the channel.
    const answer = await s.store.preview(mover, ids as never, async () => {
      await shares(true);
      return false;
    });
    expect(
      answer.destinations.flatMap(({ notices }) =>
        notices.map(({ text }) => text),
      ),
    ).toEqual([null, null]);
  });

  test("a line that is refused just as it is sent is taken off what the audit log counts as told, once for each file", async () => {
    const s = await scene();
    const first = await s.channel("C0FIRST", {
      kind: "channel",
      ...at("C0FIRST"),
    });
    const from = { by: await s.session(), from: [said("C0FIRST")] };
    await s.file("a.md", from);
    await s.file("b.md", from);
    await s.file("open.md", { by: await s.session() });
    const mover = s.as(s.admin, first);
    const outbox = createPostgresSlackOutboxStore(db);
    const lease = { limit: 5, leaseMs: 60_000 };
    const counts = async () =>
      (await receipts()).map(({ result }) => {
        const { told_channels, posting_off_channels } = result as Record<
          string,
          unknown
        >;
        return told_channels === undefined
          ? null
          : `${told_channels}/${posting_off_channels}`;
      });
    const settle = async (outcome: object) => {
      const [row] = await outbox.claim(lease);
      expect(await outbox.settle(row as never, outcome as never)).toBe(true);
    };
    const moved = await s.whole.move(mover, everyone, await s.shown(mover));
    expect((await counts()).sort()).toEqual(["1/0", "1/0", null]);
    await settle({ status: "failed", errorCode: "channel_shared" });
    expect((await counts()).sort()).toEqual(["0/1", "0/1", null]);

    await s.whole.moveBack(
      mover,
      (moved?.files ?? []).map(({ receipt_id }) => receipt_id as string),
    );
    await settle({ status: "failed", errorCode: "is_archived" });
    expect((await counts()).slice(3).sort()).toEqual(["0/0", "0/0", null]);
    expect((await counts()).slice(0, 3).sort()).toEqual(["0/1", "0/1", null]);

    await s.whole.move(mover, everyone, await s.shown(mover));
    await settle({ status: "sent", slackTs: "1700000000.000200" });
    expect((await counts()).slice(6).sort()).toEqual(["1/0", "1/0", null]);
  });

  test("a mover with no name but their email is told of in the plain words alone, and a channel the agent left is told nothing", async () => {
    const s = await scene();
    const first = await s.channel("C0FIRST", {
      kind: "channel",
      ...at("C0FIRST"),
    });
    await client.query(
      "UPDATE users SET display_name = upper(email) WHERE id = $1",
      [idOf(s.admin)],
    );
    const from = { by: await s.session(), from: [said("C0FIRST")] };
    const a = await s.file("a.md", from);
    const b = await s.file("b.md", from);
    const mover = s.as(s.admin, first);
    const noticesOf = async (id: string) =>
      (await s.preview(mover, [id], true)).destinations.flatMap(
        ({ notices }) => notices,
      );
    const move = (id: string) =>
      s.store.move(mover, everyone, [
        { document_id: id as never, revision: 1 },
      ]);
    expect((await noticesOf(a)).map(({ plain }) => plain)).toEqual([
      true,
      true,
    ]);
    await move(a);
    const rows = await told();
    expect(rows.map(([channelId, , members]) => [channelId, members])).toEqual([
      ["C0FIRST", null],
    ]);
    await client.query(
      "UPDATE surface_bindings SET status = 'revoked', revoked_at = now() WHERE external_surface_id = 'C0FIRST'",
    );
    expect(await noticesOf(b)).toEqual([]);
    expect((await move(b))?.[0]?.refused).toBeNull();
    expect(await told()).toEqual(rows);
  });

  test("a file learned in one private channel alone may go to that channel's folder, by a manager who is in it, and nobody is told", async () => {
    const s = await scene();
    const first = await s.channel("C0FIRST", {
      kind: "channel",
      ...at("C0FIRST"),
    });
    const second = await s.channel("C0SECOND", {
      kind: "channel",
      ...at("C0SECOND"),
    });
    const by = await s.session();
    const learned = await s.file("one.md", { by, from: [said("C0FIRST")] });
    await s.file("both.md", { by, from: [said("C0FIRST"), said("C0SECOND")] });
    await s.file("open.md", { by });
    const to = (channel_id: string) =>
      ({ kind: "channel", slack_team_id: "T1", channel_id }) as const;
    const inside = s.as(s.admin, first, second);
    const all = await s.shown(inside);
    for (const { document_id: id } of all) {
      const { destinations } = await s.preview(inside, [id]);
      const [, , offered] = destinations;
      const { path } = (await s.store.readUnplaced(inside, id)) ?? {};
      expect([path, offered?.kind]).toEqual([
        path,
        path === "one.md" ? "channel" : undefined,
      ]);
    }
    const refusals = async (reader: MemoryFileReader, channelId: string) =>
      (await s.store.move(reader, to(channelId), all))?.map(
        ({ refused }) => refused,
      );
    const none = all.map(() => "not_movable");
    expect(await refusals(inside, "C0SECOND")).toEqual(none as never);
    // The same person after they left the channel is told of the file no more.
    expect((await refusals(s.as(s.admin, second), "C0FIRST"))?.sort()).toEqual([
      "not_found",
      "not_found",
      "not_movable",
    ]);
    expect((await refusals(inside, "C0FIRST"))?.sort()).toEqual([
      "not_movable",
      "not_movable",
      null,
    ] as never);
    expect((await s.folders())["one.md"]).toBe("channel:T1:C0FIRST");
    expect(await told()).toEqual([]);

    // Once everyone's, a manager outside the channel reads it, is not told of
    // the channel, and neither puts it back there nor takes it out again.
    const [one] = all.filter(({ document_id }) => document_id === learned);
    const moved = async (
      reader: MemoryFileReader,
      to: Parameters<typeof s.store.move>[1],
    ) => (await s.store.move(reader, to, one ? [one] : []))?.[0];
    expect(await moved(inside, everyone)).toMatchObject({ refused: null });
    const outside = s.as(await person(db, s.workspaceId, "admin"));
    expect(
      (await s.preview(outside, [learned])).destinations.map(
        ({ kind }) => kind,
      ),
    ).toEqual(["everyone", "team"]);
    expect(await moved(outside, to("C0FIRST"))).toMatchObject({
      refused: "not_movable",
    });
    const receipt = (await moved(inside, to("C0FIRST")))?.receipt_id as string;
    expect(await s.store.moveBack(outside, [receipt])).toEqual([
      { receipt_id: receipt, refused: "not_found" },
    ]);
  });

  test("what is from somebody's one-to-one conversations alone is theirs to put in their own folder or delete, whether or not they manage the agent", async () => {
    const s = await scene();
    const plain = await person(db, s.workspaceId, "member");
    const dm = await s.conversation({ personUserId: idOf(plain) });
    const inDm = await s.session({ under: dm, by: idOf(plain) });
    const keeps = await s.file("keeps.md", { by: inDm });
    const goes = await s.file("goes.md", { by: inDm });
    await s.file("mixed.md", { by: inDm }, { by: await s.session() });
    await s.file("no-record.md", {});
    const own = { ...s.as(plain), manages: false };
    expect(await s.paths(own)).toEqual(["goes.md", "keeps.md"]);
    expect(await s.paths(s.as(s.admin))).toEqual(["no-record.md"]);
    const { destinations } = await s.preview(own, [keeps, goes]);
    expect(
      destinations.map(({ kind, people }) => [
        kind,
        people.map(({ id }) => id),
      ]),
    ).toEqual([["person", [own.userId]]]);
    const one = (id: string) => [{ document_id: id as never, revision: 1 }];
    const refused = async (to: Parameters<typeof s.store.move>[1]) =>
      (await s.store.move(own, to, one(keeps)))?.[0]?.refused;
    expect([await refused(everyone), await refused(s.team)]).toEqual([
      "not_movable",
      "not_movable",
    ]);
    expect(await refused({ kind: "person" })).toBeNull();
    expect((await s.folders())["keeps.md"]).toBe(`person:${own.userId}`);
    // It stays theirs: not even they put it where others hear it.
    expect(
      (await s.store.move({ ...own, manages: true }, everyone, one(keeps)))?.[0]
        ?.refused,
    ).toBe("not_movable");
    expect(await s.store.delete(own, one(goes))).toEqual([
      { document_id: goes as never, refused: null },
    ]);
    expect(await s.paths(own)).toEqual([]);
    expect(await told()).toEqual([]);
  });

  test("deleting takes every revision, is recorded once for all, and is made again after a restore; with no record nothing is deleted", async () => {
    const s = await scene();
    const places = await anywhere(s);
    const a = await s.file("a.md", ...places);
    const b = await s.file("b.md", ...places);
    const stays = await s.file("stays.md", ...places);
    const mover = s.as(s.admin);
    const files = [a, b].map((id) => ({
      document_id: id as never,
      revision: 2,
    }));
    storeDown = true;
    await expect(s.store.delete(mover, files)).rejects.toMatchObject({
      code: "BACKEND_UNAVAILABLE",
      details: { reason_code: "deletion_record_not_written" },
    });
    expect(await s.paths(mover)).toEqual(["a.md", "b.md", "stays.md"]);
    expect(await receipts()).toEqual([]);
    storeDown = false;
    expect(
      await s.store.delete(mover, [
        ...files,
        { document_id: stays as never, revision: 1 },
      ]),
    ).toEqual([
      { document_id: a as never, refused: null },
      { document_id: b as never, refused: null },
      { document_id: stays as never, refused: "changed" },
    ]);
    expect(await s.paths(mover)).toEqual(["stays.md"]);
    expect((await receipts()).map(({ operation }) => operation)).toEqual([
      "purge_memory_file",
      "purge_memory_file",
    ]);
    expect(records).toHaveLength(1);
    const [record] = records as [MemoryDeletionRecord];
    expect(record).toMatchObject({
      kind: "file_purged",
      items: [
        { document_id: a, up_to_revision: 2 },
        { document_id: b, up_to_revision: 2 },
      ],
    });
    // The database as an older backup has it: the file is back, and the
    // record not carried out in it.
    await db.insert(memoryDocuments).values({
      id: a,
      workspaceId: s.workspaceId,
      scope: "agent",
      agentId: s.agentId,
      path: "a.md",
      state: "quarantined",
    });
    await s.revise(a, 1, places[0] as OldRevision);
    expect(await s.paths(mover)).toEqual(["a.md", "stays.md"]);
    await client.query("DELETE FROM applied_deletion_records");
    expect(await deleteMemoryAgain(db, record)).toBe(true);
    expect(await s.paths(mover)).toEqual(["stays.md"]);
  });
});
