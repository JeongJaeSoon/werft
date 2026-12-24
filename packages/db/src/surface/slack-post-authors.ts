import {
  type AskedAuthor,
  type AuthorStanding,
  type SourceKey,
  type SourcePlace,
  sourceSetOf,
  type TextAuthor,
  UNKNOWN_AUTHOR,
  UNRECORDED_AUTHOR,
  type WrittenPost,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { postAuthorsSince } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";

// Who wrote the Slack posts Werft read (`slack_post_authors`): written in the
// transaction that writes the source set naming the post, read when a turn
// takes the set, and gone when nothing names the post.

const columnsOf = (places: readonly SourcePlace[]) =>
  sql`${sql.param(places.map((place) => place.teamId))}::text[],
    ${sql.param(places.map((place) => place.channelId))}::text[],
    ${sql.param(places.map((place) => place.ts))}::text[]`;

/**
 * Keeps who wrote each post, again when it is read again. A Werft agent's post
 * is that agent's. One whose writer is not known now leaves a known one there.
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
  await tx.execute(sql`
    INSERT INTO slack_post_authors AS kept
      (workspace_id, team_id, channel_id, ts, author_kind, author_id)
    SELECT ${workspaceId}::uuid, post.team_id, post.channel_id, post.ts,
      CASE WHEN own.agent_id IS NULL THEN post.kind ELSE 'agent' END,
      COALESCE(own.agent_id::text, post.id)
    FROM unnest(${columnsOf(once.map(({ place }) => place))},
      ${sql.param(once.map(({ writer }) => writer.kind))}::text[],
      ${sql.param(ids)}::text[], ${sql.param(users)}::text[])
      AS post (team_id, channel_id, ts, kind, id, user_id)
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
      checked_at = now()`);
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
 * `unrecorded` when an older release read it, and unknown otherwise; one the
 * set only inherited from there is left out, as nothing judged it before.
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
  ];
  return [
    ...new Map(
      authors.map((author) => [JSON.stringify(author), author]),
    ).values(),
  ];
}

/** The row of a deleted post goes with the mark. */
export async function dropSlackPostAuthors(
  tx: Database,
  channel: { workspaceId: string; teamId: string; channelId: string },
  tss: readonly string[],
): Promise<void> {
  if (tss.length === 0) return;
  await tx.execute(sql`
    DELETE FROM slack_post_authors
    WHERE (workspace_id, team_id, channel_id) =
        (${channel.workspaceId}::uuid, ${channel.teamId}, ${channel.channelId})
      AND ts = ANY(${sql.param(tss)}::text[])`);
}
