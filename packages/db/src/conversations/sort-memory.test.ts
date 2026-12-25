import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { folderOfDocument, sha256 } from "../memory/folder.ts";
import type { MemoryReaders, SlackAudience } from "../memory/index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  memoryDocuments,
  memoryFolders,
  memoryRevisions,
  sessionShares,
  sessions,
} from "../schema.ts";
import { fixtureTeam, holdFixtureTeam } from "../testing/fixture-team.ts";
import { idOf, person, teamPerson } from "../testing/people.ts";
import {
  makeFixtureRelease,
  SESSION_PIN_SQL_COLUMNS,
  sessionPinSqlValues,
} from "../testing/spec-pins.ts";
import { createPostgresConversationStore } from "./index.ts";
import { sortMemory } from "./sort-memory.ts";

const TS = "1700000000.000100";
const at = (channelId: string) => ({ slackTeamId: "T1", channelId });
const said = (channelId: string, ts = TS) => ({
  team_id: "T1",
  channel_id: channelId,
  ts,
});

type Revision = {
  /** The session whose turn wrote it; none for Werft's own and a person's. */
  by?: string;
  system?: boolean;
  revertedTo?: number;
  from?: object[];
  before?: object[];
  overflow?: true;
};

describe("the files from before an agent's memory had folders", () => {
  let client: PGlite;
  let db: Database;

  beforeEach(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
  });
  afterEach(() => client.close());

  /** An agent of a workspace of its own, and what Slack says of its channels. */
  async function scene() {
    const workspaceId = randomUUID();
    await client.query(
      "INSERT INTO workspaces (id, slug, name) VALUES ($1, $2, 'ws')",
      [workspaceId, `ws-${workspaceId}`],
    );
    const releaseId = await makeFixtureRelease(db, { workspaceId });
    const { rows } = await client.query<{ agent_id: string }>(
      "SELECT agent_id FROM agent_releases WHERE id = $1",
      [releaseId],
    );
    const agentId = rows[0]?.agent_id as string;
    const maker = await teamPerson(db, workspaceId);
    const installationId = randomUUID();
    await client.query(
      "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, 'A0APP', 'T1')",
      [installationId, workspaceId],
    );
    const channels = new Map<string, SlackAudience>();
    const readers: MemoryReaders = {
      audiences: async (_db, { parentConversationId }) => {
        const audience = channels.get(parentConversationId ?? "");
        return audience === undefined ? [] : [audience];
      },
    };
    const conversation = async (
      where: { channelId: string } | { personUserId: string },
    ) => {
      const { id } = await createPostgresConversationStore(
        db,
      ).findOrCreateConversation({
        workspaceId,
        agentId,
        ...("channelId" in where
          ? { kind: "channel", teamId: "T1", ...where }
          : { kind: "dm", ...where }),
      });
      return id;
    };
    /** The channel the agent is in, read by `audience`. */
    const channel = async (channelId: string, audience: SlackAudience) => {
      const id = await conversation({ channelId });
      channels.set(id, audience);
      await client.query(
        "INSERT INTO surface_bindings (id, workspace_id, agent_id, surface, installation_id, external_surface_id, surface_kind, mode, ceiling_actions, ceiling_disclosure, status) VALUES ($1, $2, $3, 'slack', $4, $5, $6, 'on', '{}', 'full', 'ready')",
        [
          randomUUID(),
          workspaceId,
          agentId,
          installationId,
          channelId,
          audience.kind === "workspace" ? "public_channel" : "private_channel",
        ],
      );
      return id;
    };
    const session = async (
      of: {
        under?: string;
        by?: string;
        scope?: typeof sessionShares.$inferInsert.scope;
      } = {},
    ) => {
      const id = randomUUID();
      const by = of.by ?? maker;
      await client.query(
        `INSERT INTO sessions (id, owner_id, workspace_id, agent_release_id, created_by_user_id, parent_conversation_id, repository_mode, ${SESSION_PIN_SQL_COLUMNS}) VALUES ($1, $2::text, $2::uuid, $3, $4, $5, 'none', ${sessionPinSqlValues()})`,
        [id, workspaceId, releaseId, by, of.under ?? null],
      );
      if (of.scope !== undefined) {
        await db.insert(sessionShares).values({
          sessionId: id,
          ownerId: workspaceId,
          workspaceId,
          scope: of.scope,
        });
      }
      return id;
    };
    const revise = async (
      documentId: string,
      revision: number,
      { by, system, revertedTo, from = [], before = [], overflow }: Revision,
    ) => {
      const body = `revision ${revision} of ${documentId}\n`;
      await db.insert(memoryRevisions).values({
        documentId,
        revision,
        title: "a file",
        body,
        bodySha256: sha256(body),
        scanStatus: "clean",
        authorSessionId: by ?? null,
        authorUserId: by === undefined && !system ? maker : null,
        authorSystem: system ?? false,
        revertedTo: revertedTo ?? null,
        sources:
          from.length + before.length === 0 && !overflow
            ? null
            : {
                direct: from,
                inherited: before,
                ...(overflow ? { overflow } : {}),
              },
        adoptedAt: new Date(),
      } as typeof memoryRevisions.$inferInsert);
      await db
        .update(memoryDocuments)
        .set({ state: "active", currentRevision: revision })
        .where(eq(memoryDocuments.id, documentId));
    };
    /** A file as the release before the folders left it. */
    const file = async (path: string, ...revisions: Revision[]) => {
      const id = randomUUID();
      await db.insert(memoryDocuments).values({
        id,
        workspaceId,
        scope: "agent",
        agentId,
        path,
        state: "quarantined",
      });
      for (const [index, revision] of revisions.entries()) {
        await revise(id, index + 1, revision);
      }
      return id;
    };
    /** The key of the folder each of the agent's files is in, by its path. */
    const folders = async () => {
      const files = await db
        .select({ path: memoryDocuments.path, folder: folderOfDocument })
        .from(memoryDocuments)
        .where(eq(memoryDocuments.agentId, agentId));
      const keys = await db
        .select({ id: memoryFolders.id, key: memoryFolders.key })
        .from(memoryFolders)
        .where(eq(memoryFolders.agentId, agentId));
      return Object.fromEntries(
        files.map(({ path, folder }) => [
          path,
          keys.find(({ id }) => id === folder)?.key ?? null,
        ]),
      );
    };
    return {
      workspaceId,
      agentId,
      maker,
      team: await fixtureTeam(db, workspaceId),
      conversation,
      channel,
      session,
      file,
      revise,
      folders,
      sort: () => sortMemory(db, readers),
    };
  }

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

  test("a session the whole workspace sees teaches everyone's folder", async () => {
    const s = await scene();
    await holdFixtureTeam(db, s.workspaceId);
    await s.file("a.md", { by: await s.session() });
    await s.sort();
    expect(await s.folders()).toEqual({ "a.md": "everyone" });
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
    const left: Record<string, Revision[]> = {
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
    // 200 files are as many as a folder holds.
    for (let more = 0; more < 199; more += 1) {
      await s.file(`full-${more}.md`, { by: session });
    }
    await s.file("elsewhere.md", { by: alone });
    expect(await s.sort()).toEqual({ sorted: 199, left: 2 });
    const inFolder = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(memoryDocuments)
      .where(eq(memoryDocuments.folderId, folder?.id ?? ""));
    expect(inFolder).toEqual([{ count: 200 }]);
    expect((await s.folders())["elsewhere.md"]).toBe(`person:${s.maker}`);
  });
});
