import type {
  ConversationToolTurn,
  ConversationTurnAskers,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { heldRequesterKind } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { personUsesAgent } from "./turn-asker.ts";
import { wokenTurns } from "./turn-asks.ts";

const OTHERS: ConversationTurnAskers = { kind: "others" };

/** Who wrote the posts in the turn's text; null when one is no known person's. */
async function writersOf(
  db: Database,
  { workspaceId, thread }: ConversationToolTurn,
  posts: readonly string[],
): Promise<string[] | null> {
  if (thread === null) return null;
  const writers = rowsOf<{ kind: string | null; id: string | null }>(
    await db.execute(sql`
      SELECT DISTINCT a.author_kind AS kind, a.author_id AS id
      FROM unnest(${sql.param(posts)}::text[]) AS post (ts)
      LEFT JOIN slack_post_authors a ON a.workspace_id = ${workspaceId}::uuid
        AND a.team_id = ${thread.teamId}
        AND a.channel_id = ${thread.channelId} AND a.ts = post.ts`),
  );
  const ids: string[] = [];
  for (const { kind, id } of writers) {
    if (kind !== "slack_user" || id === null) return null;
    ids.push(id);
  }
  return ids;
}

/** The Werft users of Slack accounts; null when one is linked to none. */
async function linkedUsers(
  db: Database,
  { workspaceId, thread }: ConversationToolTurn,
  slackUserIds: readonly string[],
): Promise<string[] | null> {
  if (slackUserIds.length === 0) return [];
  const rows = rowsOf<{ user_id: string | null }>(
    await db.execute(sql`
      SELECT la.user_id::text AS user_id
      FROM unnest(${sql.param(slackUserIds)}::text[]) AS who (id)
      LEFT JOIN linked_accounts la ON la.workspace_id = ${workspaceId}::uuid
        AND la.provider = 'slack' AND la.status = 'active'
        AND la.external_tenant = ${thread?.teamId ?? null}
        AND la.external_user_id = who.id`),
  );
  const ids = rows.flatMap((row) => row.user_id ?? []);
  return ids.length === rows.length ? ids : null;
}

/** `ConversationReadToolStore.askersOf`, judged anew at each call. */
export async function progressAskers(
  db: Database,
  turn: ConversationToolTurn,
): Promise<ConversationTurnAskers> {
  const { turnId, workspaceId, agentId, requester } = turn;
  const [asked] = rowsOf<{
    judged: boolean;
    posts: string[] | null;
    woken_for: { kind: string; id: string }[] | null;
  }>(
    await db.execute(sql`
      SELECT t.input_posts AS posts,
        EXISTS (SELECT 1 FROM conversation_judgments j
          WHERE j.turn_id = t.id) AS judged,
        (SELECT jsonb_agg(DISTINCT jsonb_build_object(
            'kind', woke.asked_by_kind, 'id', woke.asked_by_id))
          FROM ${wokenTurns} woke WHERE woke.turn_id = t.id) AS woken_for
      FROM conversation_turns t WHERE t.id = ${turnId}::uuid`),
  );
  if (asked === undefined) return OTHERS;
  const posts = asked.posts ?? [];
  const wokenFor = asked.woken_for ?? [];
  // A judgment's turn answers some post: one that names none was written
  // before they were kept.
  if (posts.length === 0 && asked.judged) return OTHERS;
  const writers = posts.length === 0 ? [] : await writersOf(db, turn, posts);
  if (writers === null) return OTHERS;
  const ids = (kind: string) =>
    wokenFor.flatMap((asker) => (asker.kind === kind ? [asker.id] : []));
  const users = ids("user");
  const slackUsers = ids("slack_user");
  if (users.length + slackUsers.length < wokenFor.length) return OTHERS;
  if (requester.kind === "user") users.push(requester.id);
  if (requester.kind === "slack_user") slackUsers.push(requester.id);
  const linked = await linkedUsers(db, turn, [
    ...new Set([...writers, ...slackUsers]),
  ]);
  if (linked === null) return OTHERS;
  const userIds = [...new Set([...linked, ...users])];
  for (const userId of userIds) {
    // A guest, one of another organization, or one not known to be a member.
    const held = await heldRequesterKind(db, workspaceId, {
      kind: "user",
      id: userId,
    });
    if (held !== null) return OTHERS;
    if (!(await personUsesAgent(db, { workspaceId, agentId, userId }))) {
      return OTHERS;
    }
  }
  // The turn's requester is seen for already.
  const others = userIds.filter(
    (id) => requester.kind !== "user" || id !== requester.id,
  );
  return others.length === 0
    ? { kind: "none" }
    : { kind: "members", userIds: others };
}
