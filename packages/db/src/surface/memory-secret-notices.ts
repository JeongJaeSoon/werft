import { randomUUID } from "node:crypto";
import {
  frontMatterLines,
  type MemberNotice,
  type MemorySecretFile,
  memorySecretLines,
  type SessionViewer,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  hasAgentRelation,
  uuidIn,
  workspaceAdmin,
} from "../access-control/index.ts";
import {
  channelOf,
  type FileRow,
  FOLDER_COLUMNS,
  type FolderOf,
  type FoundSecretLines,
  filesReadBy,
  putOffSecretFiles,
  summaryOf,
  teamOf,
  untoldSecretFiles,
} from "../memory/index.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

/** How long until files whose people could not be told are looked at again. */
const NEXT_DAY_MS = 24 * 60 * 60_000;
/** The same where who is in the channel is being asked of Slack. */
const CHANNEL_READ_MS = 10 * 60_000;
/** Files named in one notice; the rest are counted. */
const NAMED = 20;

export type MemorySecretNoticeDeps = {
  /** `secretRulesVersion`: what the files are to be looked through by. */
  rules: string;
  /** What the person sees now, as in the console; null for no live member. */
  viewerOf(workspaceId: string, userId: string): Promise<SessionViewer | null>;
};

/** What a queued notice keeps until it is sent: no name and no text. */
export type QueuedSecretFiles = { files: FoundSecretLines[] };

type SecretFilesNotice = {
  workspaceId: string;
  userId: string;
  sourceKey: string;
  facts: QueuedSecretFiles;
};

/** What a person is to the agent, which says what of its memory they read. */
const standing = (db: Database, of: { workspaceId: string; agentId: string }) =>
  sql`${hasAgentRelation(db, of.workspaceId, sql`m.user_id`, of.agentId, "manager")} AS manager,
    ${workspaceAdmin(db, of.workspaceId, sql`m.user_id`)} AS owner`;

/** A file with those of its lines that are being told of. */
type FileToTell = { row: FileRow; lines: number[] };

/** Those of the files that the person may change now, as they stand. */
async function theirFiles(
  db: Database,
  { viewerOf }: Pick<MemorySecretNoticeDeps, "viewerOf">,
  of: { workspaceId: string; agentId: string; userId: string },
  manages: boolean,
  files: readonly FoundSecretLines[],
): Promise<FileToTell[]> {
  const viewer = await viewerOf(of.workspaceId, of.userId);
  if (viewer === null || !(manages || viewer.agentIds.includes(of.agentId))) {
    return [];
  }
  const rows = await filesReadBy(
    db,
    {
      ...of,
      agentId: of.agentId as never,
      workspaceId: of.workspaceId as never,
      viewer,
      manages,
    },
    {
      where: sql`AND ${uuidIn(
        sql`d.id`,
        files.map(({ document_id }) => document_id),
      )}`,
    },
  );
  const queued = new Map(files.map((file) => [file.document_id, file]));
  return rows.flatMap((row) => {
    const file = queued.get(row.id);
    const lines = row.secret_lines.filter((line) => file?.lines.includes(line));
    return file?.revision === row.revision && lines.length > 0
      ? [{ row, lines }]
      : [];
  });
}

/**
 * Queues what `MemberNoticeStore.collectMemorySecrets` says. Of a private
 * channel's folder the agent's managers and the owners who are in the channel
 * now are told, of a person's the person alone, and of any other the agent's
 * managers, or where none of them can be told, whoever else may change it:
 * the owners, or the person whose one-to-one conversation alone it is from.
 * Who Slack does not reach is told by the console's list alone, which takes
 * nobody's message away: whom Slack tells is decided without them.
 */
export async function queueMemorySecretNotices(
  db: Database,
  deps: MemorySecretNoticeDeps,
  {
    reaches,
    queue,
    list,
  }: {
    /** Whether Slack does. */
    reaches(workspaceId: string, userId: string): Promise<boolean>;
    queue(tx: Database, notice: SecretFilesNotice): Promise<unknown>;
    /** Lists them in the console, but those it lists for the person already. */
    list(tx: Database, notice: SecretFilesNotice): Promise<unknown>;
  },
): Promise<void> {
  const untold = await untoldSecretFiles(db, deps.rules);
  for (const workspaceId of new Set(untold.map((file) => file.workspace_id))) {
    const ofWorkspace = untold.filter(
      (file) => file.workspace_id === workspaceId,
    );
    const told = new Map<
      string,
      { bySlack: boolean; files: FoundSecretLines[] }
    >();
    const waiting = new Set<string>();
    for (const agentId of new Set(ofWorkspace.map((file) => file.agent_id))) {
      const files = ofWorkspace.filter((file) => file.agent_id === agentId);
      const people = rowsOf<{
        user_id: string;
        manager: boolean;
        owner: boolean;
      }>(
        await db.execute(sql`
          SELECT * FROM (
            SELECT m.user_id, ${standing(db, { workspaceId, agentId })}
            FROM memberships m WHERE m.workspace_id = ${workspaceId}::uuid) p
          WHERE p.manager OR p.owner OR ${uuidIn(
            sql`p.user_id`,
            files.flatMap(({ user_id }) => user_id ?? []),
          )} OR p.user_id IN (SELECT c.person_user_id FROM memory_revisions v
            JOIN sessions s ON s.id = v.author_session_id
            JOIN conversations c ON c.id = s.parent_conversation_id
              AND c.kind = 'dm'
            WHERE ${uuidIn(
              sql`v.document_id`,
              files.flatMap(({ kind, document_id }) =>
                kind === null ? document_id : [],
              ),
            )})`),
      );
      const readers: {
        userId: string;
        manager: boolean;
        bySlack: boolean;
        files: Set<string>;
      }[] = [];
      for (const { user_id: userId, manager, owner } of people) {
        const of = { workspaceId, agentId, userId };
        const theirs = await theirFiles(db, deps, of, manager || owner, files);
        if (theirs.length === 0) continue;
        readers.push({
          userId,
          manager,
          bySlack: await reaches(workspaceId, userId),
          files: new Set(theirs.map(({ row }) => row.id as string)),
        });
      }
      for (const file of files) {
        const reading = readers.filter((one) =>
          one.files.has(file.document_id),
        );
        const managersOr = (all: typeof readers) => {
          const managers = all.filter(({ manager }) => manager);
          const everyone =
            file.kind === "channel" ||
            file.kind === "shared_channel" ||
            managers.length === 0;
          return everyone ? all : managers;
        };
        const slack = reading.filter(({ bySlack }) => bySlack);
        if (slack.length === 0 && !file.known) waiting.add(file.document_id);
        const { document_id, revision, lines } = file;
        for (const { userId, bySlack } of [
          ...managersOr(slack),
          ...managersOr(reading).filter((one) => !one.bySlack),
        ]) {
          const theirs = told.get(userId)?.files ?? [];
          told.set(userId, {
            bySlack,
            files: [...theirs, { document_id, revision, lines }],
          });
        }
      }
    }
    await db.transaction(async (tx) => {
      const ids = ofWorkspace.map(({ document_id }) => document_id);
      const settled = ids.filter((id) => !waiting.has(id));
      const mine = new Set([
        ...(await putOffSecretFiles(tx, [...waiting], CHANNEL_READ_MS)),
        ...(await putOffSecretFiles(tx, settled, NEXT_DAY_MS)),
      ]);
      // Once for each time the files were put off, in the same transaction.
      const sourceKey = `memory_secrets:${randomUUID()}`;
      for (const [userId, theirs] of told) {
        const files = theirs.files.filter(({ document_id }) =>
          mine.has(document_id),
        );
        if (files.length === 0) continue;
        await (theirs.bySlack ? queue : list)(tx, {
          workspaceId,
          userId,
          sourceKey,
          facts: { files },
        });
      }
    });
  }
}

/**
 * What the queued notice says to its person now, and the files that are in it;
 * null when none of it holds any more.
 */
export async function memorySecretsToTell(
  db: Database,
  deps: Pick<MemorySecretNoticeDeps, "viewerOf">,
  to: { workspaceId: string; userId: string },
  { files }: QueuedSecretFiles,
): Promise<{
  facts: Extract<MemberNotice, { kind: "memory_secrets_found" }>["facts"];
  kept: QueuedSecretFiles;
} | null> {
  const agents = rowsOf<{
    id: string;
    name: string;
    manager: boolean;
    owner: boolean;
  }>(
    await db.execute(sql`
      SELECT a.id, a.name, p.* FROM agents a CROSS JOIN LATERAL (
        SELECT ${hasAgentRelation(db, to.workspaceId, to.userId, sql`a.id`, "manager")} AS manager,
          ${workspaceAdmin(db, to.workspaceId, to.userId)} AS owner) p
      WHERE a.deleted_at IS NULL AND a.workspace_id = ${to.workspaceId}::uuid
        AND EXISTS (SELECT 1 FROM memory_documents d WHERE d.agent_id = a.id
          AND ${uuidIn(
            sql`d.id`,
            files.map(({ document_id }) => document_id),
          )})
      ORDER BY a.name, a.id`),
  );
  const named: MemorySecretFile[] = [];
  const kept: FoundSecretLines[] = [];
  for (const agent of agents) {
    const rows = await theirFiles(
      db,
      deps,
      { ...to, agentId: agent.id },
      agent.manager || agent.owner,
      files,
    );
    const folders = new Map(
      rowsOf<FolderOf>(
        await db.execute(sql`SELECT ${FOLDER_COLUMNS} FROM memory_folders f
          WHERE ${uuidIn(
            sql`f.id`,
            rows.flatMap(({ row }) => row.folder_id ?? []),
          )}`),
      ).map((folder) => [folder.id, folder]),
    );
    for (const { row, lines } of rows) {
      const folder = folders.get(row.folder_id ?? "");
      kept.push({
        document_id: row.id,
        revision: row.revision,
        lines,
      });
      named.push({
        agent_id: agent.id,
        agent_name: agent.name,
        document_id: row.id,
        name: nameToTell(row),
        folder: {
          kind: folder?.kind ?? null,
          name:
            folder === undefined
              ? null
              : (teamOf(folder)?.name ?? channelOf(folder)?.name ?? null),
        },
        lines,
      });
    }
  }
  if (named.length === 0) return null;
  return {
    facts: {
      files: named.slice(0, NAMED),
      more: Math.max(0, named.length - NAMED),
    },
    kept: { files: kept },
  };
}

/**
 * The file's name; null where it, or what stands by it, may be the secret,
 * told of before or not.
 */
function nameToTell(row: FileRow): string | null {
  const head = frontMatterLines(row.body);
  if (row.secret_lines.some((line) => line <= head)) return null;
  try {
    const { name } = summaryOf(row);
    return [name ?? "", row.path].some(
      (said) => memorySecretLines(said).length > 0,
    )
      ? null
      : (name ?? row.path);
  } catch {
    return null;
  }
}
