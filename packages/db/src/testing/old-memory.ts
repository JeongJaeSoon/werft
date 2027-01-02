// Test fixtures only: an agent's memory files as the release before the
// folders left them, with the sessions and channels they are from.
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { MemoryFileStore } from "@werft-ai/platform";
import { eq } from "drizzle-orm";
import { createPostgresConversationStore } from "../conversations/index.ts";
import { sortMemory } from "../conversations/sort-memory.ts";
import { folderOfDocument, sha256 } from "../memory/folder.ts";
import type { MemoryReaders, SlackAudience } from "../memory/index.ts";
import type { Database } from "../queries.ts";
import {
  memoryDocuments,
  memoryFolders,
  memoryRevisions,
  sessionShares,
  slackApps,
} from "../schema.ts";
import { createPostgresSessionPurge } from "../sessions/cleanup-purge.ts";
import { slackSessionCloseParticipation } from "../surface/session-close-participation.ts";
import { slackSessionPurgeParticipation } from "../surface/session-purge-participation.ts";
import { fixtureTeam } from "./fixture-team.ts";
import { teamPerson } from "./people.ts";
import { seedSessionCleanup } from "./session-cleanups.ts";
import {
  makeFixtureRelease,
  SESSION_PIN_SQL_COLUMNS,
  sessionPinSqlValues,
} from "./spec-pins.ts";

const TS = "1700000000.000100";
export const said = (channelId: string, ts = TS) => ({
  team_id: "T1",
  channel_id: channelId,
  ts,
});

/** The store, its moves answering what became of the files alone. */
export const answeringFiles = (store: MemoryFileStore) => ({
  ...store,
  move: async (...asked: Parameters<MemoryFileStore["move"]>) =>
    (await store.move(...asked))?.files ?? null,
  moveBack: async (...asked: Parameters<MemoryFileStore["moveBack"]>) =>
    (await store.moveBack(...asked)).files,
});

export type OldRevision = {
  /** The session whose turn wrote it; none for Werft's own and a person's. */
  by?: string;
  system?: boolean;
  revertedTo?: number;
  from?: object[];
  before?: object[];
  overflow?: true;
  body?: string;
};

/** An agent of a workspace of its own, and what Slack says of its channels. */
export async function oldMemoryScene(client: PGlite, db: Database) {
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
  await db.insert(slackApps).values({
    id: randomUUID(),
    workspaceId,
    kind: "agent",
    agentId,
    state: "created",
    appId: "A0APP",
    clientId: "1.a0app",
    redirectUrl: "https://example.invalid/slack/callback",
    eventsState: "verified",
  });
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
  /**
   * Has the job that purges sessions take the content of `sessionId`; `before`
   * the release that writes down who could read it, with no word of that.
   */
  const purge = async (sessionId: string, before = false) => {
    await client.query(
      "UPDATE sessions SET admission_state = 'closed', status = 'stopped' WHERE id = $1",
      [sessionId],
    );
    await seedSessionCleanup(db, {
      sessionId,
      workspaceId,
      state: "deleted",
      purgeAfter: new Date(0),
    });
    // Who hears of it is not what these tests are of (unused-heard.test.ts).
    const job = createPostgresSessionPurge(
      db,
      "disabled",
      slackSessionCloseParticipation,
      { ...slackSessionPurgeParticipation, heard: async () => true },
    );
    const { claimed } = await job.claim();
    for (const claim of claimed) {
      await job.finish(claim, {
        rows: await job.rows(claim.sessionId),
        objects: { objects: 0, archiveObjects: 0, objectsLeft: 0 },
      });
    }
    const { rows } = await client.query<{ state: string }>(
      "SELECT state FROM session_cleanups WHERE session_id = $1",
      [sessionId],
    );
    if (rows[0]?.state !== "purged") throw new Error("not purged");
    if (before) {
      await client.query(
        "UPDATE session_cleanups SET share_scope = NULL WHERE session_id = $1",
        [sessionId],
      );
    }
  };
  /** An attempt of `sessionId` that was handed `files` of its memory. */
  const attempt = async (
    sessionId: string,
    state: "running" | "exited",
    files: readonly string[] = [],
  ) => {
    const id = `att_${randomUUID()}`;
    await client.query(
      "INSERT INTO attempts (id, session_id, execution_id, lease_epoch, execution_generation, auth_revision, state, lease_expires_at) VALUES ($1, $2, 'exe', 1, 1, 0, $3, now())",
      [id, sessionId, state],
    );
    for (const documentId of files) {
      await client.query(
        "INSERT INTO memory_mounts (attempt_id, document_id, revision, path) VALUES ($1, $2, 1, 'a.md')",
        [id, documentId],
      );
    }
    return id;
  };
  const revise = async (
    documentId: string,
    revision: number,
    {
      by,
      system,
      revertedTo,
      from = [],
      before = [],
      overflow,
      body = `revision ${revision} of ${documentId}\n`,
    }: OldRevision,
  ) => {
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
  const file = async (path: string, ...revisions: OldRevision[]) => {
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
      .select({ path: memoryDocuments.path, folder: folderOfDocument() })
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
    installationId,
    team: await fixtureTeam(db, workspaceId),
    readers,
    conversation,
    channel,
    session,
    purge,
    attempt,
    file,
    revise,
    folders,
    sort: () => sortMemory(db, readers),
  };
}
