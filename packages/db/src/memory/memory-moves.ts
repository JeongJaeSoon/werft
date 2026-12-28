import { randomUUID } from "node:crypto";
import {
  MEMORY_DESTINATION_NAMES,
  MEMORY_INDEX_FILE,
  type MemoryChannel,
  type MemoryDestination,
  type MemoryMoveRefusal,
  type MoveMemoryFilesRequest,
  type MoveMemoryFilesResponse,
  memoryMovedText,
  type UserLocale,
} from "@werft-ai/contracts";
import {
  type DeletionRecords,
  type MemoryFileReader,
  type MemoryFileStore,
  type MemoryFolderKey,
  memoryFolderFull,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import {
  folderOfFile,
  hearsMemoryFolder,
  memoryFolderReadBy,
  memoryHearersKnown,
  oldMemoryChannels,
  oldMemoryOfChannel,
  oldMemoryOfOwnDm,
  oldMemoryToldTo,
  uuidIn,
} from "../access-control/index.ts";
import { recordDeletion } from "../deletion-records.ts";
import type { Database } from "../queries.ts";
import { memoryMoves } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";
import { type FileRow, fileShown, filesReadBy } from "./file-rows.ts";
import { folderForWriting, lockFolder, nameTaken } from "./folder.ts";
import { memoryFoldersOf } from "./folder-rows.ts";
import { purgeDocument, receiptTarget } from "./memory-store.ts";
import type { MemoryChannels, SlackChannelAt } from "./readers.ts";

type Destination = MoveMemoryFilesRequest["to"];
type ChannelKind = "channel" | "shared_channel";
type LearnedIn = SlackChannelAt & { kind: ChannelKind };

/** Where a file is and where it was learned, to judge where it may go. */
type Whereabouts = {
  /** The folder it is in now; null for none. */
  folder: { id: string; kind: string; key: string } | null;
  /** The private channels whose people alone are told of it now. */
  tells: SlackChannelAt[];
  /** The one private channel it was learned in, whose folder it may go to. */
  channel: LearnedIn | null;
  /** From a private channel that is not known, so nobody could be told. */
  lost: boolean;
  ownDm: boolean;
};

const sameChannel = (a: SlackChannelAt, b: SlackChannelAt) =>
  a.slackTeamId === b.slackTeamId && a.channelId === b.channelId;

/** The live team that manages the agent; one that only holds it is none. */
export async function managingTeam(db: Database, agentId: string) {
  const [team] = rowsOf<{ id: string; name: string }>(
    await db.execute(sql`
      SELECT t.id, t.name FROM agents a
      JOIN member_teams t ON t.id = a.managing_team_id
        AND t.archived_at IS NULL AND NOT t.holds_unassigned
      WHERE a.id = ${agentId}::uuid`),
  );
  return team ?? null;
}

/** The same of each file, by its id. */
async function whereaboutsOf(
  db: Database,
  reader: MemoryFileReader,
  documentIds: readonly string[],
): Promise<Map<string, Whereabouts>> {
  if (documentIds.length === 0) return new Map();
  const file = sql`d`;
  type Row = {
    id: string;
    now_id: string | null;
    now_kind: string | null;
    now_key: string | null;
    now_team: string | null;
    now_channel: string | null;
    first_kind: string | null;
    first_team: string | null;
    first_channel: string | null;
    from_none: boolean;
    old: { team_id: string | null; channel_id: string | null }[] | null;
    of_channel: boolean;
    own_dm: boolean;
  };
  const rows = rowsOf<Row>(
    await db.execute(sql`
      SELECT at.*,
        now.kind AS now_kind, now.key AS now_key,
        now.slack_team_id AS now_team, now.channel_id AS now_channel,
        began.kind AS first_kind, began.slack_team_id AS first_team,
        began.channel_id AS first_channel
      FROM (
        SELECT d.id, w.now_id, w.first_id, w.first_id IS NULL AS from_none,
          CASE WHEN w.first_id IS NULL THEN (SELECT jsonb_agg(o)
            FROM ${oldMemoryChannels(file)} o) END AS old,
          w.first_id IS NULL AND ${oldMemoryOfChannel(file)} AS of_channel,
          w.first_id IS NULL AND ${oldMemoryOfOwnDm(reader.viewer, file)} AS own_dm
        FROM memory_documents d
        CROSS JOIN LATERAL (SELECT ${folderOfFile(file)} AS now_id) n
        CROSS JOIN LATERAL (SELECT n.now_id, CASE WHEN n.now_id IS NULL THEN NULL
          WHEN EXISTS (SELECT 1 FROM memory_moves h WHERE h.document_id = d.id)
          THEN (SELECT h.from_folder_id FROM memory_moves h
            WHERE h.document_id = d.id ORDER BY h.created_at, h.id LIMIT 1)
          ELSE n.now_id END AS first_id) w
        WHERE ${uuidIn(sql`d.id`, documentIds)}
      ) at
      LEFT JOIN memory_folders now ON now.id = at.now_id
      LEFT JOIN memory_folders began ON began.id = at.first_id`),
  );
  const isChannel = (kind: string | null): kind is ChannelKind =>
    kind === "channel" || kind === "shared_channel";
  return new Map(
    rows.map((row) => {
      const old = (row.old ?? []).flatMap(({ team_id, channel_id }) =>
        team_id === null || channel_id === null
          ? []
          : [{ slackTeamId: team_id, channelId: channel_id }],
      );
      const [only, ...others] = old;
      return [
        row.id,
        {
          folder:
            row.now_id === null
              ? null
              : {
                  id: row.now_id,
                  kind: row.now_kind as string,
                  key: row.now_key as string,
                },
          tells: isChannel(row.now_kind)
            ? [
                {
                  slackTeamId: row.now_team as string,
                  channelId: row.now_channel as string,
                },
              ]
            : row.now_id === null
              ? old
              : [],
          channel: isChannel(row.first_kind)
            ? {
                kind: row.first_kind,
                slackTeamId: row.first_team as string,
                channelId: row.first_channel as string,
              }
            : row.from_none && only !== undefined && others.length === 0
              ? { kind: "channel", ...only }
              : null,
          lost:
            row.of_channel === true && old.length < (row.old ?? [{}]).length,
          ownDm: row.own_dm === true,
        },
      ];
    }),
  );
}

/** The channel's folder is offered, and named, to those in it alone. */
async function inChannelNow(
  db: Database,
  { viewer, workspaceId }: MemoryFileReader,
  at: SlackChannelAt,
): Promise<{ name: string | null } | null> {
  const [there] = rowsOf<{ channel_name: string | null }>(
    await db.execute(sql`
      SELECT c.channel_name FROM conversations c
      WHERE ${uuidIn(sql`c.id`, viewer.privateChannels ?? [])}
        AND c.workspace_id = ${workspaceId}::uuid
        AND c.team_id = ${at.slackTeamId} AND c.channel_id = ${at.channelId}
      LIMIT 1`),
  );
  return there === undefined ? null : { name: there.channel_name };
}

const channelTold = async (
  db: Database,
  reader: MemoryFileReader,
  at: SlackChannelAt,
): Promise<MemoryChannel> => ({
  slack_team_id: at.slackTeamId,
  channel_id: at.channelId,
  name: (await inChannelNow(db, reader, at))?.name ?? null,
});

/** Whether the person may put the file where `to` says, wherever it is from. */
function mayGo(
  reader: MemoryFileReader,
  row: FileRow,
  where: Whereabouts,
  to: MemoryFolderKey,
): boolean {
  // The index an agent wrote names files of every place, so it goes to none.
  if (where.folder === null && row.path === MEMORY_INDEX_FILE) return false;
  if (where.folder?.kind === "person" || where.lost) return false;
  switch (to.kind) {
    case "person":
      return where.folder === null && where.ownDm;
    case "channel":
    case "shared_channel":
      return (
        reader.manages &&
        where.channel?.kind === to.kind &&
        sameChannel(where.channel, to)
      );
    default:
      return reader.manages;
  }
}

/** What a channel is told, for each it is told of at once. */
type Telling = SlackChannelAt & {
  to: Parameters<typeof memoryMovedText>[1]["to"];
  count: number;
  receiptIds: string[];
};

/** A channel the agent is in, and whether its posting there is turned off. */
type Heard = SlackChannelAt & { postingOff: boolean };

const addTelling = (
  tellings: Telling[],
  at: SlackChannelAt,
  to: Telling["to"],
  receiptIds: string[] = [],
) => {
  const same = tellings.find(
    (one) =>
      sameChannel(one, at) && JSON.stringify(one.to) === JSON.stringify(to),
  );
  if (same === undefined) tellings.push({ ...at, to, count: 1, receiptIds });
  else {
    same.count += 1;
    same.receiptIds.push(...receiptIds);
  }
};

/** The channels a move of the file to `key` is told to. */
const toldOf = ({ tells }: Whereabouts, key: MemoryFolderKey) =>
  tells.filter(
    (at) =>
      (key.kind !== "channel" && key.kind !== "shared_channel") ||
      !sameChannel(key, at),
  );

/** What a receipt says of who was told; nothing where there was nobody to. */
const toldIn = (heard: readonly Heard[]) => {
  const off = heard.filter(({ postingOff }) => postingOff).length;
  return heard.length === 0
    ? {}
    : { told_channels: heard.length - off, posting_off_channels: off };
};

const wordsOf = (
  mover: { name: string | null; locale: UserLocale },
  { to, count }: Telling,
  back = false,
) =>
  memoryMovedText(
    mover.locale,
    {
      person: mover.name ?? "",
      to: mover.name === null ? { kind: "other" } : to,
      count,
    },
    back,
  );

export function createMemoryMoves(
  db: Database,
  channels: MemoryChannels,
  deletions: DeletionRecords,
) {
  const keyOf = (
    reader: MemoryFileReader,
    to: Destination,
  ): MemoryFolderKey => {
    switch (to.kind) {
      case "everyone":
        return to;
      case "team":
        return { kind: "team", teamId: to.team_id.toLowerCase() };
      case "person":
        return { kind: "person", userId: reader.userId };
      default:
        return {
          kind: to.kind,
          slackTeamId: to.slack_team_id,
          channelId: to.channel_id,
        };
    }
  };

  /** Collects what one move or its undoing says, and to which channels. */
  const newsOf = (tx: Database, reader: MemoryFileReader, back: boolean) => {
    const { agentId, userId } = reader;
    const tellings: Telling[] = [];
    const all: Heard[] = [];
    return {
      async heardBy(ats: readonly SlackChannelAt[]): Promise<Heard[]> {
        const heard: Heard[] = [];
        for (const at of ats) {
          const place = await channels.placeOf(tx, agentId, at);
          if (place !== null) {
            heard.push({ ...at, postingOff: place.postingOff });
          }
        }
        return heard;
      },
      add(heard: readonly Heard[], to: Telling["to"], receiptId: string) {
        for (const { postingOff, ...at } of heard) {
          if (!all.some((one) => sameChannel(one, at))) {
            all.push({ ...at, postingOff });
          }
          if (!postingOff) addTelling(tellings, at, to, [receiptId]);
        }
      },
      async tell(): Promise<MoveMemoryFilesResponse["notices"]> {
        if (tellings.length > 0) {
          const mover = await channels.mover(tx, { agentId, userId });
          for (const telling of tellings) {
            await channels.tell(tx, {
              id: randomUUID(),
              agentId,
              slackTeamId: telling.slackTeamId,
              channelId: telling.channelId,
              locale: mover.locale,
              words: wordsOf(mover, telling, back),
              receiptIds: telling.receiptIds,
            });
          }
        }
        const notices = [];
        for (const { postingOff, ...at } of all) {
          notices.push({
            channel: await channelTold(tx, reader, at),
            told: !postingOff,
          });
        }
        return notices;
      },
    };
  };

  /** Puts the file in the folder, or says why it has no place there. */
  async function put(
    tx: Database,
    reader: MemoryFileReader,
    row: FileRow,
    folderId: string,
  ): Promise<"name_taken" | "no_room" | null> {
    const there = await folderForWriting(
      tx,
      reader.workspaceId,
      reader.agentId,
      folderId,
    );
    if (nameTaken(there, row)) return "name_taken";
    const [size] = rowsOf<{ bytes: number }>(
      await tx.execute(sql`
        SELECT octet_length(body) AS bytes FROM memory_revisions
        WHERE document_id = ${row.id}::uuid AND revision = ${row.revision}::int`),
    );
    if (memoryFolderFull(there, undefined, Number(size?.bytes ?? 0)) !== null) {
      return "no_room";
    }
    await tx.execute(sql`
      UPDATE memory_documents SET folder_id = ${folderId}::uuid,
        sorted_revision = CASE scope WHEN 'agent' THEN ${row.last_revision}::int END
      WHERE id = ${row.id}::uuid`);
    return null;
  }

  async function deleteIn(
    tx: Database,
    reader: MemoryFileReader,
    rows: readonly FileRow[],
  ): Promise<void> {
    for (const row of rows) {
      await purgeDocument(tx, reader, {
        id: row.id,
        bodySha256: row.body_sha256,
      });
    }
    if (rows.length === 0) return;
    await recordDeletion(tx, deletions, {
      workspace_id: reader.workspaceId,
      kind: "file_purged",
      at: new Date(),
      items: rows.map((row) => ({
        document_id: row.id,
        up_to_revision: row.last_revision,
      })),
    });
  }

  const preview: MemoryFileStore["preview"] = async (
    reader,
    documentIds,
    membersAlone,
  ) => {
    const { workspaceId, agentId, userId } = reader;
    const files = await filesReadBy(db, reader, {
      where: sql`AND ${uuidIn(sql`d.id`, documentIds)}`,
    });
    const found = await whereaboutsOf(
      db,
      reader,
      files.map(({ id }) => id),
    );
    const placed = files.flatMap((row) => {
      const where = found.get(row.id);
      return where === undefined ? [] : [{ row, where }];
    });
    const folderIds = [
      ...new Set(
        placed.flatMap(({ where }) =>
          where.folder === null ? [] : [where.folder.id],
        ),
      ),
    ];
    const inNone = placed.some(({ where }) => where.folder === null);
    const now = (test: SQL) =>
      sql`EXISTS (SELECT 1 FROM memory_folders f WHERE ${uuidIn(sql`f.id`, folderIds)} AND ${test})`;
    const hearsNow = hearsMemoryFolder(db, sql`m.user_id`, sql`f`);

    /** Who hears what is in the folder of `key`, whether it is there yet. */
    const hearersIn = async (key: MemoryFolderKey) => {
      const at = {
        teamId: null,
        userId: null,
        slackTeamId: null,
        channelId: null,
        ...key,
      } as Record<string, string | null>;
      const folder = sql`(SELECT ${workspaceId}::uuid AS workspace_id,
        ${agentId}::uuid AS agent_id, ${key.kind}::text AS kind,
        ${at.teamId}::uuid AS team_id, ${at.userId}::uuid AS user_id,
        ${at.slackTeamId}::text AS slack_team_id,
        ${at.channelId}::text AS channel_id)`;
      const who = async (test: SQL) => {
        const rows = rowsOf<{
          id: string;
          name: string;
          total: number | string;
        }>(
          await db.execute(sql`
            SELECT u.id, u.display_name AS name, count(*) OVER () AS total
            FROM ${folder} t CROSS JOIN memberships m
            JOIN users u ON u.id = m.user_id
            WHERE m.workspace_id = ${workspaceId}::uuid AND ${test}
            ORDER BY u.display_name, u.id
            LIMIT ${MEMORY_DESTINATION_NAMES}`),
        );
        return {
          count: Number(rows[0]?.total ?? 0),
          people: rows.map(({ id, name }) => ({ id, name })),
        };
      };
      const hears = hearsMemoryFolder(db, sql`m.user_id`, sql`t`);
      const all = await who(hears);
      // Who is in a channel that is not known now is nobody's loss for certain.
      const gained = await who(
        sql`${hears} AND (${inNone} OR ${now(sql`NOT ${hearsNow}`)})`,
      );
      const lost = await who(
        sql`NOT ${hears} AND ${memoryHearersKnown(sql`t`)} AND ${now(hearsNow)}`,
      );
      return {
        people_count: all.count,
        people: all.people,
        gained_count: gained.count,
        gained: gained.people,
        lost_count: lost.count,
        lost: lost.people,
      };
    };

    const goes = (key: MemoryFolderKey) =>
      placed.length > 0 &&
      placed.some(({ row, where }) => mayGo(reader, row, where, key));
    const goesAll = (key: MemoryFolderKey) =>
      placed.length > 0 &&
      placed.every(({ row, where }) => mayGo(reader, row, where, key));

    const mover = await channels.mover(db, { agentId, userId });
    const alone = new Map<string, Promise<boolean>>();
    const noticesOf = async (key: MemoryFolderKey, to: Telling["to"]) => {
      const tellings: Telling[] = [];
      for (const { row, where } of placed) {
        if (!mayGo(reader, row, where, key)) continue;
        for (const at of toldOf(where, key)) addTelling(tellings, at, to);
      }
      const notices = await Promise.all(
        tellings.map(async (telling) => {
          const { slackTeamId, channelId } = telling;
          const place = await channels.placeOf(db, agentId, telling);
          if (place === null) return [];
          const at = `${slackTeamId}/${channelId}`;
          const asked =
            alone.get(at) ??
            membersAlone({
              workspaceId,
              agentId,
              installationId: place.installationId,
              teamId: slackTeamId,
              channelId,
            }).catch(() => false);
          alone.set(at, asked);
          const words = wordsOf(mover, telling);
          const members = (await asked) ? words.members : null;
          const channel = await channelTold(db, reader, telling);
          // Read after Slack was asked, whose answer may be the first word
          // that another organization shares the channel.
          const now = await channels.placeOf(db, agentId, telling);
          if (now?.postingOff === true) {
            return [{ channel, text: null, plain: false }];
          }
          return [
            {
              channel,
              text: members ?? words.plain,
              plain: members === null,
            },
          ];
        }),
      );
      return notices.flat();
    };

    const destinations: MemoryDestination[] = [];
    const everyone = { kind: "everyone" } as const;
    if (goes(everyone)) {
      destinations.push({
        kind: "everyone",
        ...(await hearersIn(everyone)),
        notices: await noticesOf(everyone, everyone),
      });
    }
    const team = reader.manages ? await managingTeam(db, agentId) : null;
    if (team !== null) {
      const key = { kind: "team", teamId: team.id } as const;
      if (goes(key)) {
        destinations.push({
          kind: "team",
          team_id: team.id,
          team_name: team.name,
          ...(await hearersIn(key)),
          notices: await noticesOf(key, { kind: "team", name: team.name }),
        });
      }
    }
    const learned = placed[0]?.where.channel ?? null;
    if (learned !== null && goesAll(learned)) {
      const there = await inChannelNow(db, reader, learned);
      if (there !== null) {
        const channel: MemoryChannel = {
          slack_team_id: learned.slackTeamId,
          channel_id: learned.channelId,
          name: there.name,
        };
        destinations.push({
          kind: learned.kind,
          channel,
          ...(await hearersIn(learned)),
          notices: await noticesOf(learned, { kind: "other" }),
        });
      }
    }
    const own = { kind: "person", userId } as const;
    if (goesAll(own)) {
      destinations.push({
        kind: "person",
        ...(await hearersIn(own)),
        notices: [],
      });
    }

    const [running] = rowsOf<{ count: number | string }>(
      await db.execute(sql`
        SELECT count(DISTINCT a.session_id) AS count
        FROM memory_mounts h JOIN attempts a ON a.id = h.attempt_id
        WHERE a.state NOT IN ('exited', 'lost')
          AND ${uuidIn(
            sql`h.document_id`,
            files.map(({ id }) => id),
          )}`),
    );
    return { destinations, running_sessions: Number(running?.count ?? 0) };
  };

  const move: MemoryFileStore["move"] = (reader, to, files) =>
    db.transaction(async (tx) => {
      const { agentId } = reader;
      await lockFolder(tx, agentId);
      const team = to.kind === "team" ? await managingTeam(tx, agentId) : null;
      if (to.kind === "team" && team?.id !== to.team_id.toLowerCase()) {
        return null;
      }
      const key = keyOf(reader, to);
      const reaches =
        (key.kind !== "channel" && key.kind !== "shared_channel") ||
        (await inChannelNow(tx, reader, key)) !== null;
      const told: Telling["to"] =
        key.kind === "everyone"
          ? { kind: "everyone" }
          : team !== null
            ? { kind: "team", name: team.name }
            : { kind: "other" };
      const news = newsOf(tx, reader, false);
      const moveOne = async (
        file: (typeof files)[number],
      ): Promise<{ receiptId: string | null } | MemoryMoveRefusal> => {
        const row = await fileShown(tx, reader, file);
        if (typeof row === "string") return row;
        const where = (await whereaboutsOf(tx, reader, [row.id])).get(row.id);
        if (
          where === undefined ||
          !reaches ||
          !mayGo(reader, row, where, key)
        ) {
          return "not_movable";
        }
        const [folder] = await memoryFoldersOf(tx, reader, [key]);
        if (folder === undefined) return "no_room";
        if (folder.id === where.folder?.id) return { receiptId: null };
        const refused = await put(tx, reader, row, folder.id);
        if (refused !== null) return refused;
        const heard = await news.heardBy(toldOf(where, key));
        const receiptId = await writeSucceededReceipt(tx, reader.principal, {
          operation: "move_memory_file",
          ...receiptTarget(reader),
          result: {
            document_id: row.id,
            revision: row.last_revision,
            from_folder_id: where.folder?.id ?? null,
            folder_id: folder.id,
            folder: key.kind,
            ...toldIn(heard),
          },
        });
        news.add(heard, told, receiptId);
        await tx.insert(memoryMoves).values({
          id: receiptId,
          documentId: row.id,
          fromFolderId: where.folder?.id ?? null,
          toFolderId: folder.id,
          revision: row.last_revision,
          movedBy: reader.userId,
        });
        return { receiptId };
      };
      const answers = [];
      for (const file of files) {
        const done = await moveOne(file);
        answers.push({
          document_id: file.document_id,
          receipt_id: typeof done === "string" ? null : done.receiptId,
          refused: typeof done === "string" ? done : null,
        });
      }
      return { files: answers, notices: await news.tell() };
    });

  const moveBack: MemoryFileStore["moveBack"] = (reader, receiptIds) =>
    db.transaction(async (tx) => {
      await lockFolder(tx, reader.agentId);
      const news = newsOf(tx, reader, true);
      const backOne = async (receiptId: string) => {
        const file = sql`d`;
        const fromNone = reader.manages
          ? oldMemoryToldTo(tx, reader.viewer, file)
          : sql`(${oldMemoryOfOwnDm(reader.viewer, file)} AND ${oldMemoryToldTo(tx, reader.viewer, file)})`;
        const [done] = rowsOf<{
          document_id: string;
          from_folder_id: string | null;
          to_folder_id: string;
          to_kind: string;
          to_team: string | null;
          there: boolean;
        }>(
          await tx.execute(sql`
            SELECT h.document_id, h.from_folder_id, h.to_folder_id,
              f.kind AS to_kind,
              (SELECT t.name FROM member_teams t WHERE t.id = f.team_id) AS to_team,
              (${folderOfFile(file)} = h.to_folder_id
                AND NOT EXISTS (SELECT 1 FROM memory_revisions r
                  WHERE r.document_id = d.id AND r.revision > h.revision)
                AND NOT EXISTS (SELECT 1 FROM memory_moves later
                  WHERE later.document_id = d.id AND (later.created_at, later.id) > (h.created_at, h.id)
                    AND later.id <> h.id)) AS there
            FROM memory_moves h
            JOIN memory_documents d ON d.id = h.document_id
            JOIN memory_folders f ON f.id = h.to_folder_id
            WHERE h.id = ${receiptId}::uuid AND h.undoes IS NULL
              AND d.workspace_id = ${reader.workspaceId}::uuid
              AND d.agent_id = ${reader.agentId}::uuid
              AND ${memoryFolderReadBy(tx, reader, sql`h.to_folder_id`)}
              AND CASE WHEN h.from_folder_id IS NULL THEN ${fromNone}
                ELSE ${memoryFolderReadBy(tx, reader, sql`h.from_folder_id`)} END`),
        );
        if (done === undefined) return "not_found";
        if (done.there !== true) return "changed";
        const [row] = await filesReadBy(tx, reader, {
          where: sql`AND d.id = ${done.document_id}::uuid`,
        });
        if (row === undefined) return "changed";
        if (done.from_folder_id === null) {
          await tx.execute(sql`
            UPDATE memory_documents SET folder_id = NULL, sorted_revision = NULL
            WHERE id = ${row.id}::uuid AND scope = 'agent'`);
        } else {
          const refused = await put(tx, reader, row, done.from_folder_id);
          if (refused !== null) return refused;
        }
        const back = (await whereaboutsOf(tx, reader, [row.id])).get(row.id);
        // A move within one channel's two folders was told to nobody.
        const heard = await news.heardBy(
          done.to_kind === "everyone" || done.to_kind === "team"
            ? (back?.tells ?? [])
            : [],
        );
        const receipt = await writeSucceededReceipt(tx, reader.principal, {
          operation: "move_memory_file_back",
          ...receiptTarget(reader),
          result: {
            document_id: row.id,
            revision: row.last_revision,
            from_folder_id: done.to_folder_id,
            folder_id: done.from_folder_id,
            folder: back?.folder?.kind ?? null,
            ...toldIn(heard),
          },
        });
        await tx.insert(memoryMoves).values({
          id: receipt,
          documentId: row.id,
          fromFolderId: done.to_folder_id,
          toFolderId: done.from_folder_id,
          revision: row.last_revision,
          movedBy: reader.userId,
          undoes: receiptId,
        });
        const to: Telling["to"] =
          done.to_kind === "everyone"
            ? { kind: "everyone" }
            : done.to_kind === "team"
              ? { kind: "team", name: done.to_team ?? "" }
              : { kind: "other" };
        news.add(heard, to, receipt);
        return null;
      };
      const answers = [];
      for (const receipt_id of receiptIds) {
        answers.push({
          receipt_id,
          refused: await backOne(receipt_id),
        } as const);
      }
      return { files: answers, notices: await news.tell() };
    });

  const deleteFiles: MemoryFileStore["delete"] = (reader, files) =>
    db.transaction(async (tx) => {
      await lockFolder(tx, reader.agentId);
      const gone: FileRow[] = [];
      const answers = [];
      for (const file of files) {
        const row = gone.some(({ id }) => id === file.document_id)
          ? "not_found"
          : await fileShown(tx, reader, file);
        if (typeof row !== "string") gone.push(row);
        answers.push({
          document_id: file.document_id,
          refused: typeof row === "string" ? row : null,
        });
      }
      await deleteIn(tx, reader, gone);
      return answers;
    });

  return { preview, move, moveBack, delete: deleteFiles, deleteIn };
}
