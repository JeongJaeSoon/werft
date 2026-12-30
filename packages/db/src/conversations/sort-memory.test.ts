import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { recordUpdateSession } from "../package-security/index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { memoryDocuments, memoryFolders, sessions } from "../schema.ts";
import {
  type OldRevision,
  oldMemoryScene,
  said,
} from "../testing/old-memory.ts";
import { packagesRepository } from "../testing/package-sessions.ts";
import { idOf, person } from "../testing/people.ts";

const at = (channelId: string) => ({ slackTeamId: "T1", channelId });

describe("the files from before an agent's memory had folders", () => {
  let client: PGlite;
  let db: Database;

  beforeEach(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
  });
  afterEach(() => client.close());

  const scene = () => oldMemoryScene(client, db);

  /** Every file and revision there is, but for which folder a file is in. */
  const everything = async () => ({
    files: (
      await client.query(
        "SELECT to_jsonb(d) - 'folder_id' - 'sorted_revision' AS file FROM memory_documents d ORDER BY id",
      )
    ).rows,
    revisions: (
      await client.query(
        "SELECT to_jsonb(r) AS revision FROM memory_revisions r ORDER BY document_id, revision",
      )
    ).rows,
  });

  test("a file learned in one place is put in that place's folder", async () => {
    const s = await scene();
    const open = await s.channel("C0OPEN", { kind: "workspace" });
    const inside = await s.channel("C0PRIVATE", {
      kind: "channel",
      ...at("C0PRIVATE"),
    });
    const dm = await s.conversation({ personUserId: s.maker });
    const beside = idOf(await person(db, s.workspaceId, "member"));
    await s.file("team.md", { by: await s.session() });
    await s.file("alone.md", { by: await s.session({ scope: "private" }) });
    await s.file("beside.md", {
      by: await s.session({ by: beside, scope: "private" }),
    });
    await s.file("dm.md", {
      by: await s.session({ under: dm }),
      from: [said("D0MAKER")],
    });
    await s.file("open.md", {
      by: await s.session({ under: open }),
      from: [said("C0OPEN")],
    });
    await s.file(
      "private.md",
      {
        by: await s.session({ under: inside, scope: "private_channel" }),
        from: [said("C0PRIVATE")],
      },
      // Another session of the channel's, and what is of nobody's own.
      {
        by: await s.session({ under: inside, scope: "private_channel" }),
        from: [said("C0PRIVATE", "1700000001.000100")],
        before: [said("C0PRIVATE")],
      },
      { revertedTo: 1, before: [said("C0PRIVATE")] },
      { system: true },
    );
    const before = await everything();
    const counts = await s.sort();
    expect(await s.folders()).toEqual({
      "team.md": `team:${s.team}`,
      "alone.md": `person:${s.maker}`,
      "beside.md": `person:${beside}`,
      "dm.md": `person:${s.maker}`,
      "open.md": "everyone",
      "private.md": "channel:T1:C0PRIVATE",
    });
    expect(counts).toEqual({ sorted: 6, left: 0 });
    // Not a file or a letter fewer, and each as a release before reads it.
    expect(await everything()).toEqual(before);
    expect(await s.sort()).toEqual({ sorted: 0, left: 0 });
  });

  test("a file of more places than one, or of one not known for certain, stays in none", async () => {
    const s = await scene();
    const open = await s.channel("C0OPEN", { kind: "workspace" });
    const inside = await s.channel("C0PRIVATE", {
      kind: "channel",
      ...at("C0PRIVATE"),
    });
    const outside = await s.channel("C0SHARED", {
      kind: "shared_channel",
      ...at("C0SHARED"),
    });
    const unsure = await s.channel("C0UNSURE", { kind: "unknown" });
    // Public now, and a session of it still its members' alone.
    const opened = await s.channel("C0OPENED", { kind: "workspace" });
    await s.session({ under: opened, scope: "private_channel" });
    const inOpen = await s.session({ under: open });
    const inPrivate = await s.session({
      under: inside,
      scope: "private_channel",
    });
    const fork = await s.session();
    await db
      .update(sessions)
      .set({
        forkedFromSessionId: await s.session(),
        forkedFromRevision: 1,
      })
      .where(eq(sessions.id, fork));
    const heard = await s.session();
    await client.query(
      "INSERT INTO attempts (id, session_id, execution_id, lease_epoch, execution_generation, auth_revision, state, lease_expires_at) VALUES ($1, $2, 'exe', 1, 1, 0, 'lost', now())",
      [`att_${heard}`, heard],
    );
    await client.query(
      "INSERT INTO turns (session_id, sequence, message, status, attempt_id, requester_kind, requester_id) VALUES ($1, 1, 'hi', 'completed', $2, 'slack_user', 'U0SOMEBODY')",
      [heard, `att_${heard}`],
    );
    const left: Record<string, OldRevision[]> = {
      "two-sessions.md": [{ by: inPrivate }, { by: inOpen }],
      "a-source-elsewhere.md": [
        { by: inOpen, from: [said("C0OPEN"), said("C0PRIVATE")] },
      ],
      "an-earlier-source-elsewhere.md": [
        { by: inOpen, from: [said("C0OPEN")], before: [said("C0PRIVATE")] },
      ],
      "a-dm-read-for-others.md": [{ by: inOpen, from: [said("D0MAKER")] }],
      "a-channel-not-known.md": [{ by: inOpen, from: [said("C0NOWHERE")] }],
      "an-input-not-known.md": [
        { by: inOpen, from: [{ input_id: randomUUID() }] },
      ],
      "too-many-sources.md": [
        { by: inOpen, from: [said("C0OPEN")], overflow: true },
      ],
      "shared-outside.md": [{ by: await s.session({ under: outside }) }],
      "readers-not-known.md": [{ by: await s.session({ under: unsure }) }],
      "from-when-it-was-private.md": [{ by: inOpen, from: [said("C0OPENED")] }],
      "shared-with-some.md": [{ by: await s.session({ scope: "people" }) }],
      "a-session-gone.md": [{ by: randomUUID() }],
      "a-fork.md": [{ by: fork }],
      "heard-somebody-not-known.md": [{ by: heard }],
      "a-person-alone.md": [{}],
      "werft-alone.md": [{ system: true }],
      "MEMORY.md": [{ by: inOpen, from: [said("C0OPEN")] }],
    };
    for (const [path, revisions] of Object.entries(left)) {
      await s.file(path, ...revisions);
    }
    // Of the same sessions, and nothing else against them.
    await s.file("open.md", { by: inOpen, from: [said("C0OPEN")] });
    await s.file("private.md", { by: inPrivate });
    const before = await everything();
    const counts = await s.sort();
    expect(await s.folders()).toEqual({
      ...Object.fromEntries(Object.keys(left).map((path) => [path, null])),
      "open.md": "everyone",
      "private.md": "channel:T1:C0PRIVATE",
    });
    // The index is never looked at.
    expect(counts).toEqual({ sorted: 2, left: Object.keys(left).length - 1 });
    expect(await everything()).toEqual(before);
  });

  test("[보안] a file of a session that updates a repository's packages is put in no folder a guest may read", async () => {
    const s = await scene();
    const repository = await packagesRepository(db, `app-${randomUUID()}`);
    const [shown, alone] = [
      await s.session(),
      await s.session({ scope: "private" }),
    ];
    for (const id of [shown, alone]) {
      await recordUpdateSession(db, id, repository);
    }
    await s.file("shown.md", { by: shown });
    await s.file("alone.md", { by: alone });
    await s.file("other.md", { by: await s.session() });
    expect(await s.sort()).toEqual({ sorted: 2, left: 1 });
    expect(await s.folders()).toEqual({
      "shown.md": null,
      "alone.md": `person:${s.maker}`,
      "other.md": `team:${s.team}`,
    });
  });

  test("a file is put in a folder only while who reads each session it is from is known, whichever start it is sorted at", async () => {
    const s = await scene();
    const alone = await s.session({ scope: "private" });
    const inside = await s.channel("C0PRIVATE", {
      kind: "channel",
      ...at("C0PRIVATE"),
    });
    const theirs = await s.session({ under: inside, scope: "private_channel" });
    const dm = await s.conversation({ personUserId: s.maker });
    const inDm = await s.session({ under: dm });
    await s.file("mixed.md", { by: alone }, { by: await s.session() });
    expect(await s.sort()).toEqual({ sorted: 0, left: 1 });
    await s.file("alone.md", { by: alone });
    await s.file("theirs.md", { by: theirs });
    await s.file("dm.md", { by: inDm });
    for (const session of [alone, theirs, inDm]) await s.purge(session);
    expect(await s.sort()).toEqual({ sorted: 0, left: 4 });
    expect(await s.folders()).toEqual({
      "mixed.md": null,
      "alone.md": null,
      "theirs.md": null,
      "dm.md": null,
    });
  });

  test("what was said in a channel goes to everyone's folder only when it is known to have been public all along", async () => {
    const s = await scene();
    const was = await s.channel("C0WAS", { kind: "workspace" });
    const open = await s.channel("C0OPEN", { kind: "workspace" });
    const inside = await s.channel("C0PRIVATE", {
      kind: "channel",
      ...at("C0PRIVATE"),
    });
    const then = await s.session({ under: was, scope: "private_channel" });
    const earlier = await s.session({
      under: inside,
      scope: "private_channel",
    });
    for (const session of [then, earlier]) await s.purge(session);
    // Of one session that everyone sees, so the channel alone tells them apart.
    const by = await s.session({ under: open });
    await s.file("was.md", { by, from: [said("C0WAS")] });
    await s.file("open.md", { by, from: [said("C0OPEN")] });
    await s.file("private.md", {
      by: await s.session({ under: inside, scope: "private_channel" }),
      from: [said("C0PRIVATE")],
    });
    expect(await s.sort()).toEqual({ sorted: 2, left: 1 });
    expect(await s.folders()).toEqual({
      "was.md": null,
      "open.md": "everyone",
      "private.md": "channel:T1:C0PRIVATE",
    });
  });

  test("a file an earlier release writes again is in no folder until it is sorted by its new revision too", async () => {
    const s = await scene();
    const id = await s.file("a.md", { by: await s.session() });
    const other = await s.file("b.md", { by: await s.session() });
    await s.sort();
    await s.revise(id, 2, { by: await s.session({ scope: "private" }) });
    await s.revise(other, 2, { by: await s.session() });
    expect(await s.folders()).toEqual({ "a.md": null, "b.md": null });
    expect(await s.sort()).toEqual({ sorted: 1, left: 1 });
    expect(await s.folders()).toEqual({
      "a.md": null,
      "b.md": `team:${s.team}`,
    });
  });

  test("a folder that has a file of its path, or no room, takes none", async () => {
    const s = await scene();
    const session = await s.session();
    const alone = await s.session({ scope: "private" });
    await s.file("a.md", { by: session });
    await s.sort();
    const [folder] = await db
      .select({ id: memoryFolders.id })
      .from(memoryFolders)
      .where(eq(memoryFolders.key, `team:${s.team}`));
    // The new release's own file of a path an old one has too.
    const own = await s.file("own.md", { by: session });
    await db
      .update(memoryDocuments)
      .set({ scope: "folder", folderId: folder?.id ?? "", path: "b.md" })
      .where(eq(memoryDocuments.id, own));
    await s.file("b.md", { by: session });
    expect(await s.sort()).toEqual({ sorted: 0, left: 1 });
    // One a session deleted keeps no name there.
    await db
      .update(memoryDocuments)
      .set({ state: "deleted", currentRevision: null })
      .where(eq(memoryDocuments.id, own));
    expect(await s.sort()).toEqual({ sorted: 1, left: 0 });
    // 200 files are as many as a folder holds.
    for (let more = 0; more < 199; more += 1) {
      await s.file(`full-${more}.md`, { by: session });
    }
    await s.file("elsewhere.md", { by: alone });
    expect(await s.sort()).toEqual({ sorted: 199, left: 1 });
    const inFolder = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(memoryDocuments)
      .where(
        and(
          eq(memoryDocuments.folderId, folder?.id ?? ""),
          eq(memoryDocuments.state, "active"),
        ),
      );
    expect(inFolder).toEqual([{ count: 200 }]);
    expect((await s.folders())["elsewhere.md"]).toBe(`person:${s.maker}`);
  });
});
