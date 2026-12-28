import {
  type AskedAuthor,
  type AuthorStanding,
  type ReadBefore,
  type SourceKey,
  type SourcePlace,
  type StoredSourceSet,
  sourceSetOf,
  type TextAuthor,
  UNKNOWN_AUTHOR,
  UNRECORDED_AUTHOR,
  unnamedInsideAuthor,
  type WrittenPost,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  collectObjectsOfSessionsAgain,
  postAuthorsSince,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { collectAgain } from "./session-files.ts";

// Who wrote the Slack posts Werft read (`slack_post_authors`): written in the
// transaction that writes the source set naming the post, read when a turn
// takes the set, and gone when nothing names the post.

const columnsOf = (places: readonly SourcePlace[]) =>
  sql`${sql.param(places.map((place) => place.teamId))}::text[],
    ${sql.param(places.map((place) => place.channelId))}::text[],
    ${sql.param(places.map((place) => place.ts))}::text[]`;

/**
 * Keeps who wrote each post, again when it is read again. A Werft agent's post
 * is that agent's. One whose writer is not known now leaves a known one there,
 * and one read without its files leaves the files there.
 * A post with a delete mark gets no row.
 */
export async function recordSlackPostAuthors(
  tx: Database,
  workspaceId: string,
  posts: readonly WrittenPost[],
): Promise<void> {
  // One statement writes a row once.
  const once = [
    ...new Map(
      posts.map((post) => [JSON.stringify(Object.values(post.place)), post]),
    ).values(),
  ];
  if (once.length === 0) return;
  const ids = once.map(({ writer }) =>
    writer.kind === "unknown" ? null : writer.id,
  );
  const users = once.map(({ writer }) =>
    writer.kind === "slack_user"
      ? writer.id
      : writer.kind === "bot"
        ? (writer.userId ?? null)
        : null,
  );
  // What a session may read, apart from what it may only name.
  const readable = once.map(({ files = [] }) =>
    files.flatMap(({ held, ...file }) => (held === undefined ? [file] : [])),
  );
  const held = once.flatMap(({ place, files = [] }) =>
    files.flatMap((file, index) =>
      file.held === undefined
        ? []
        : [{ ...place, ...file, held: file.held, position: index + 1 }],
    ),
  );
  await tx.execute(sql`
    INSERT INTO slack_post_authors AS kept
      (workspace_id, team_id, channel_id, ts, author_kind, author_id, files)
    SELECT ${workspaceId}::uuid, post.team_id, post.channel_id, post.ts,
      CASE WHEN own.agent_id IS NULL THEN post.kind ELSE 'agent' END,
      COALESCE(own.agent_id::text, post.id), post.files
    FROM unnest(${columnsOf(once.map(({ place }) => place))},
      ${sql.param(once.map(({ writer }) => writer.kind))}::text[],
      ${sql.param(ids)}::text[], ${sql.param(users)}::text[],
      ${sql.param(readable.map((files) => (files.length ? JSON.stringify(files) : null)))}::jsonb[])
      AS post (team_id, channel_id, ts, kind, id, user_id, files)
    LEFT JOIN LATERAL (
      SELECT n.agent_id FROM agent_identities n
      JOIN slack_installations i ON i.id = n.installation_id
      WHERE n.workspace_id = ${workspaceId}::uuid AND n.provider = 'slack_bot'
        AND i.team_id = post.team_id
        AND n.external_principal_id = post.user_id
      ORDER BY n.agent_id LIMIT 1) own ON true
    WHERE NOT EXISTS (SELECT 1 FROM deleted_sources d
      WHERE (d.workspace_id, d.team_id, d.channel_id, d.ts) =
        (${workspaceId}::uuid, post.team_id, post.channel_id, post.ts))
    ORDER BY post.team_id, post.channel_id, post.ts
    ON CONFLICT (workspace_id, team_id, channel_id, ts) DO UPDATE SET
      author_kind = CASE WHEN excluded.author_kind = 'unknown'
        THEN kept.author_kind ELSE excluded.author_kind END,
      author_id = CASE WHEN excluded.author_kind = 'unknown'
        THEN kept.author_id ELSE excluded.author_id END,
      files = COALESCE(excluded.files, kept.files),
      checked_at = now()`);
  if (held.length === 0) return;
  await tx.execute(sql`
    INSERT INTO slack_held_files
      (workspace_id, team_id, channel_id, ts, file_id, position, name, held)
    SELECT p.workspace_id, p.team_id, p.channel_id, p.ts, file.id,
      file.position, file.name, file.held
    FROM jsonb_to_recordset(${JSON.stringify(held)}::jsonb) AS file (
      "teamId" text, "channelId" text, ts text, id text, position integer,
      name text, held text)
    -- None for a post with a delete mark, which has no row.
    JOIN slack_post_authors p ON p.workspace_id = ${workspaceId}::uuid
      AND p.team_id = file."teamId" AND p.channel_id = file."channelId"
      AND p.ts = file.ts
    ORDER BY p.team_id, p.channel_id, p.ts, file.id
    ON CONFLICT (workspace_id, team_id, channel_id, ts, file_id)
      DO UPDATE SET held = excluded.held`);
}

/** The rows of posts a source set names again, in use from now. */
export async function touchSlackPostAuthors(
  tx: Database,
  workspaceId: string,
  keys: readonly SourceKey[],
): Promise<void> {
  const places = keys.flatMap(({ place }) => (place === null ? [] : [place]));
  if (places.length === 0) return;
  await tx.execute(sql`
    UPDATE slack_post_authors SET checked_at = now()
    WHERE (workspace_id, team_id, channel_id, ts) IN (
      SELECT a.workspace_id, a.team_id, a.channel_id, a.ts
      FROM unnest(${columnsOf(places)}) AS post (team_id, channel_id, ts)
      JOIN slack_post_authors a ON a.workspace_id = ${workspaceId}::uuid
        AND a.team_id = post.team_id AND a.channel_id = post.channel_id
        AND a.ts = post.ts
      ORDER BY a.team_id, a.channel_id, a.ts FOR UPDATE OF a)`);
}

type Post = { team_id: string; channel_id: string } & (
  | { kind: "slack_user" | "agent" | "user"; id: string }
  | { kind: "bot"; id: string | null }
  | { kind: "unknown" }
  | { kind: null; older: boolean }
);

/**
 * Who wrote each source, each author once a channel. A web input is its
 * writer's, though an agent's app posted its copy in Slack.
 */
async function postsOf(
  db: Database,
  workspaceId: string,
  keys: readonly SourceKey[],
): Promise<Post[]> {
  if (keys.length === 0) return [];
  const column = (of: (key: SourceKey) => string | null | undefined) =>
    sql.param(keys.map((key) => of(key) ?? null));
  return rowsOf<Post>(
    await db.execute(sql`
      SELECT DISTINCT source.team_id, source.channel_id,
        CASE WHEN web.id IS NULL THEN post.author_kind ELSE 'user' END AS kind,
        COALESCE(web.id, post.author_id) AS id,
        source.ts IS NOT NULL AND COALESCE(
          source.ts::numeric < extract(epoch FROM ${postAuthorsSince}), true)
          AS older
      FROM unnest(${column(({ place }) => place?.teamId)}::text[],
        ${column(({ place }) => place?.channelId)}::text[],
        ${column(({ place }) => place?.ts)}::text[],
        ${column(({ inputId }) => inputId)}::uuid[])
        AS source (team_id, channel_id, ts, input_id)
      LEFT JOIN slack_post_authors post
        ON post.workspace_id = ${workspaceId}::uuid
        AND post.team_id = source.team_id
        AND post.channel_id = source.channel_id AND post.ts = source.ts
      LEFT JOIN LATERAL (
        SELECT i.requester_id AS id FROM conversation_inputs i
        WHERE i.workspace_id = ${workspaceId}::uuid
          AND i.client_message_id IS NOT NULL
          AND (i.id = source.input_id OR (i.slack_team_id = source.team_id
            AND i.slack_channel_id = source.channel_id
            AND i.slack_ts = source.ts))
        LIMIT 1) web ON true`),
  );
}

/** Whom to ask Slack about before a turn takes the set (`textAuthorsFor`). */
export async function authorsToAsk(
  db: Database,
  workspaceId: string,
  sources: unknown,
): Promise<AskedAuthor[]> {
  const set = sourceSetOf(sources);
  const asked = new Map<string, AskedAuthor>();
  for (const post of await postsOf(db, workspaceId, [
    ...set.direct,
    ...set.inherited,
  ])) {
    if (post.kind !== "slack_user" && post.kind !== "bot") continue;
    const author = { kind: post.kind, teamId: post.team_id, id: post.id };
    const key = authorKey(author);
    const kept = asked.get(key) ?? { ...author, channelIds: [] };
    if (!kept.channelIds.includes(post.channel_id)) {
      kept.channelIds.push(post.channel_id);
    }
    asked.set(key, kept);
  }
  return [...asked.values()];
}

const authorKey = (author: Omit<AuthorStanding, "standing">) =>
  JSON.stringify([author.kind, author.teamId, author.id]);

/**
 * Who wrote what a turn is given with the set `sources`, each once, with the
 * standing Slack gave just before. A post whose author nobody kept is
 * `unrecorded` when it is from before `postAuthorsSince`, and unknown
 * otherwise; an `unrecorded` one the set only inherited is left out. A source
 * whose turn searched counts the search's writers too.
 */
export async function textAuthorsFor(
  tx: Database,
  input: {
    workspaceId: string;
    sources: unknown;
    standings: readonly AuthorStanding[];
  },
): Promise<TextAuthor[]> {
  const set = sourceSetOf(input.sources);
  const said = new Map(
    input.standings.map((one) => [authorKey(one), one.standing]),
  );
  const authorOf = (post: Post): TextAuthor => {
    switch (post.kind) {
      case null:
        return post.older ? UNRECORDED_AUTHOR : UNKNOWN_AUTHOR;
      case "unknown":
        return UNKNOWN_AUTHOR;
      case "agent":
      case "user":
        return { kind: post.kind, id: post.id };
      default: {
        const { kind, team_id, id } = post;
        const standing =
          said.get(authorKey({ kind, teamId: team_id, id })) ?? "unknown";
        return kind === "bot"
          ? { kind, team_id, id, standing }
          : { kind, team_id, id, standing };
      }
    }
  };
  const authors = [
    ...(await postsOf(tx, input.workspaceId, set.direct)).map(authorOf),
    ...(await postsOf(tx, input.workspaceId, set.inherited))
      .map(authorOf)
      .filter((author) => author !== UNRECORDED_AUTHOR),
    ...(set.overflow ? [UNKNOWN_AUTHOR] : []),
    ...(await searchedAuthors(tx, input.workspaceId, [
      ...set.direct,
      ...set.inherited,
    ])),
  ];
  return onceEach(authors);
}

const onceEach = (authors: readonly TextAuthor[]): TextAuthor[] => [
  ...new Map(
    authors.map((author) => [JSON.stringify(author), author]),
  ).values(),
];

/**
 * The writers of the posts a search gave a conversation turn that answers one
 * of the sources. Nothing of a found post is kept but how many there were.
 */
async function searchedAuthors(
  tx: Database,
  workspaceId: string,
  keys: readonly SourceKey[],
): Promise<TextAuthor[]> {
  if (keys.length === 0) return [];
  const column = (of: (key: SourceKey) => string | null | undefined) =>
    sql.param(keys.map((key) => of(key) ?? null));
  return rowsOf<{ team_id: string }>(
    await tx.execute(sql`
      SELECT DISTINCT r.team_id
      FROM unnest(${column(({ place }) => place?.teamId)}::text[],
        ${column(({ place }) => place?.channelId)}::text[],
        ${column(({ place }) => place?.ts)}::text[],
        ${column(({ inputId }) => inputId)}::uuid[])
        AS source (team_id, channel_id, ts, input_id)
      CROSS JOIN LATERAL (
        SELECT e.conversation_turn_id AS turn_id FROM conversation_engagements e
        WHERE e.workspace_id = ${workspaceId}::uuid
          AND e.team_id = source.team_id AND e.channel_id = source.channel_id
          AND e.ts = source.ts
        UNION ALL
        SELECT q.turn_id FROM conversation_turn_queue q
        WHERE q.input_id = source.input_id) answering
      JOIN conversation_turn_channel_reads r ON r.turn_id = answering.turn_id
        AND r.method = 'search' AND r.posts > 0`),
  ).map(({ team_id }) => unnamedInsideAuthor(team_id));
}

/**
 * The same of what other turns read before an input made from it. An input
 * that carries a deleted post is refused; this one does not carry it, and its
 * writer's row went with it.
 */
export async function authorsReadBefore(
  tx: Database,
  workspaceId: string,
  { sources, standings }: ReadBefore,
): Promise<TextAuthor[]> {
  const set = sourceSetOf(sources);
  const deleted = rowsOf<{ team_id: string; channel_id: string; ts: string }>(
    await tx.execute(sql`
      SELECT d.team_id, d.channel_id, d.ts
      FROM unnest(${columnsOf(
        [...set.direct, ...set.inherited].flatMap(({ place }) => place ?? []),
      )}) AS post (team_id, channel_id, ts)
      JOIN deleted_sources d ON d.workspace_id = ${workspaceId}::uuid
        AND d.team_id = post.team_id AND d.channel_id = post.channel_id
        AND d.ts = post.ts`),
  );
  const gone = new Set(
    deleted.map((one) => `${one.team_id}/${one.channel_id}/${one.ts}`),
  );
  const left = (keys: readonly StoredSourceSet["direct"][number][]) =>
    keys.filter(
      (key) => !gone.has(`${key.team_id}/${key.channel_id}/${key.ts}`),
    );
  return onceEach([
    ...(await textAuthorsFor(tx, {
      workspaceId,
      sources: {
        ...sources,
        direct: left(sources.direct),
        inherited: left(sources.inherited),
      },
      standings,
    })),
    ...deleted.map(({ team_id }) => unnamedInsideAuthor(team_id)),
  ]);
}

/** The row of a deleted post goes with the mark, and its files' copies after. */
export async function dropSlackPostAuthors(
  tx: Database,
  channel: { workspaceId: string; teamId: string; channelId: string },
  tss: readonly string[],
): Promise<void> {
  if (tss.length === 0) return;
  const theirs = sql`(workspace_id, team_id, channel_id) =
      (${channel.workspaceId}::uuid, ${channel.teamId}, ${channel.channelId})
    AND ts = ANY(${sql.param(tss)}::text[])`;
  // Read first: the rows go with their post's.
  const opened = rowsOf<{ session_id: string }>(
    await tx.execute(
      sql`SELECT DISTINCT session_id FROM session_opened_files WHERE ${theirs}`,
    ),
  );
  const dropped = rowsOf<{ ts: string; had_files: boolean }>(
    await tx.execute(sql`
      DELETE FROM slack_post_authors WHERE ${theirs}
      RETURNING ts, files IS NOT NULL AS had_files`),
  );
  await collectObjectsOfSessionsAgain(
    tx,
    opened.map((row) => row.session_id),
  );
  for (const { ts, had_files } of dropped) {
    if (had_files) await collectAgain(tx, { ...channel, ts });
  }
}
