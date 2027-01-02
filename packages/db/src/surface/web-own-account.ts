import { requesterAuthSchema } from "@werft-ai/contracts";
import {
  type AccountAskStanding,
  type OwnWorkStand,
  type SessionOwnWork,
  type SessionPost,
  soleReaderOf,
  THREAD_POST_REQUEST_TOOL,
  type WebAccountAskChosen,
  type WebAccountAskDue,
  type WebOwnAccountStore,
} from "@werft-ai/platform";
import { and, eq, getTableColumns, type SQL, sql } from "drizzle-orm";
import {
  behindPrivateChannel,
  createPostgresSessionShareStore,
  sessionShownToPerson,
  sessionsOnlyViewedBy,
} from "../access-control/index.ts";
import {
  conversationChannelOf,
  turnSourcesStand,
} from "../conversations/index.ts";
import {
  accountAskCarriedOut,
  askLapsed,
  askToUse,
  askWaitsForAccount,
  chooseAsBefore,
  closeAccountAsk,
  dropAccountNeed,
  openAccountAsk,
  takesOwnAccount,
  workspaceMcpTurnedOff,
} from "../extensions/index.ts";
import type { Database } from "../queries.ts";
import {
  agentReleases,
  agents,
  sessionOwnWork,
  sessionPosts,
  sessions,
  slackOutbox,
  threadPersonalSessions,
  workspaceMcpConnections,
  workspaceMcpServers,
} from "../schema.ts";
import {
  answerableRequest,
  expression,
  sessionAudiences,
  userSubjectOf,
  workGoing,
  workStopped,
} from "../sessions/index.ts";
import { notDeleted } from "../soft-delete.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";
import { closedAs } from "./attached-outbox-rows.ts";
import { linkDetached } from "./detached-threads.ts";
import { emergencyStopHolds } from "./emergency-stop-hold.ts";
import {
  askStand,
  begunOnWeb,
  lastTurnOfWork,
  ownWorkStand,
} from "./own-work-stand.ts";
import {
  type SessionSlackPlace,
  sessionSlackChannels,
  sessionSlackPlace,
  slackSessionPlaceParticipation,
} from "./session-slack-place.ts";
import { released } from "./slack-shared.ts";

// The fragments that read another module's are functions: this one may load
// while that is still loading.

/** Link `l` is an open thread of a channel, where the session answers too. */
const inChannel = () => sql`(l.role = 'primary' AND l.channel_id NOT LIKE 'D%'
  AND l.closed_at IS NULL AND NOT ${linkDetached()})`;

/** The person's Slack account in the team of install `i`. */
const slackAccountOf = (userId: SQL) => sql`(SELECT la.external_user_id
  FROM linked_accounts la
  WHERE la.workspace_id = i.workspace_id AND la.user_id = ${userId}
    AND la.provider = 'slack' AND la.external_tenant = i.team_id
    AND la.status = 'active' LIMIT 1)`;

/** Session `s` is no preview, nor itself one person's work for another. */
const ownNobodys = sql`(NOT s.preview AND s.handed_from_session_id IS NULL
  AND NOT EXISTS (SELECT 1 FROM session_own_work w WHERE w.session_id = s.id)
  AND NOT EXISTS (SELECT 1 FROM thread_personal_sessions p
    WHERE p.session_id = s.id))`;

/** Turn `t` of session `s` was typed on the web by a signed-in person. */
const typedOnWeb = () => sql`(t.requester_kind = 'user'
  AND t.requester_auth ->> 'method' = 'web_session'
  AND NOT t.requester_auth ? 'via' AND ${ownNobodys})`;

/** Session `s` answers in a Slack channel too, where the person is not known. */
const unknownInSlack = () => sql`EXISTS (SELECT 1 FROM session_links l
  JOIN slack_installations i ON i.id = l.installation_id
  WHERE l.session_id = s.id AND ${inChannel()}
    AND ${slackAccountOf(sql`t.requester_id::uuid`)} IS NULL)`;

/**
 * One who can be asked about it: where the session answers in a Slack channel
 * as well, what they post goes to both under their name.
 */
export const askedOnWeb = () =>
  sql`(${typedOnWeb()} AND NOT ${unknownInSlack()})`;

/** One who could be, had they linked their Slack account. */
export const askedOnWebUnlinked = () =>
  sql`(${typedOnWeb()} AND ${unknownInSlack()})`;

/**
 * Whether a turn of the session may come to be one of `askedOnWeb` that others
 * read: a session is shared long after its engine read its tools.
 */
export async function takesWebAsks(
  db: Database,
  sessionId: string,
): Promise<boolean> {
  const rows = rowsOf(
    await db.execute(sql`
      SELECT 1 FROM sessions s
      LEFT JOIN conversations c ON c.id = s.parent_conversation_id
      WHERE s.id = ${sessionId}::uuid AND s.created_by_user_id IS NOT NULL
        AND c.kind IS DISTINCT FROM 'dm' AND ${ownNobodys}`),
  );
  return rows.length === 1;
}

/**
 * Who reads the session: whether anyone but one person does, and whether
 * everyone is of the company, as its Slack channels last heard.
 */
export async function readersOf(
  db: Database,
  sessionId: string,
): Promise<{ others: boolean; place: SessionSlackPlace } | null> {
  const [row] = await db
    .select({
      session: getTableColumns(sessions),
      workspaceId: agents.workspaceId,
      agentId: agents.id,
    })
    .from(sessions)
    .innerJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
    .innerJoin(agents, eq(agents.id, agentReleases.agentId))
    .where(eq(sessions.id, sessionId));
  if (row === undefined) return null;
  const { session, ...agent } = row;
  const { audiences } = await sessionAudiences(
    db,
    session,
    agent,
    slackSessionPlaceParticipation,
  );
  const parent = session.parentConversationId;
  const place = await sessionSlackPlace(db, {
    sessionId,
    agentId: agent.agentId,
    channelId: parent === null ? null : await conversationChannelOf(db, parent),
  });
  return {
    others: audiences.some((audience) => soleReaderOf(audience) === null),
    // A guest's channel is the company's by its binding alone.
    place: audiences.some(({ kind }) => kind === "shared_channel")
      ? "external"
      : place,
  };
}

/**
 * The private channels whose people read the session, whether or not it still
 * answers there; one not known to be public counts. Null when it is such
 * people's and no channel of theirs can be asked about.
 */
export async function privateChannelsReading(
  db: Database,
  sessionId: string,
): Promise<{ agentId: string; channelId: string }[] | null> {
  const [session] = await db
    .select({
      ownerId: sessions.ownerId,
      parent: sessions.parentConversationId,
      agentId: agentReleases.agentId,
      behind: sql<boolean>`${behindPrivateChannel}`,
    })
    .from(sessions)
    .innerJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
    .where(eq(sessions.id, sessionId));
  if (session === undefined) return null;
  const { ownerId, parent, agentId } = session;
  const shares = createPostgresSessionShareStore(db);
  const behind = await shares.privateChannels(ownerId, sessionId);
  const linked = await sessionSlackChannels(db, {
    sessionId,
    agentId,
    channelId: parent === null ? null : await conversationChannelOf(db, parent),
  });
  const asked = new Map<string, { agentId: string; channelId: string }>();
  const ask = (of: string, channelId: string) =>
    asked.set(`${of}:${channelId}`, { agentId: of, channelId });
  for (const { agentId: of, channelId, openedFromChannelId } of behind) {
    ask(of, channelId);
    if (openedFromChannelId !== undefined) ask(of, openedFromChannelId);
  }
  for (const channel of linked) {
    if (channel === undefined) continue;
    const { surfaceKind, channelId } = channel;
    if (surfaceKind === "dm" || surfaceKind === "public_channel") continue;
    if (channelId === null) return null;
    ask(channel.agentId, channelId);
  }
  return session.behind && asked.size === 0 ? null : [...asked.values()];
}

/** Whether the person may still open the session: none that is put away. */
export const stillReads = (db: Database, sessionId: SQL, userId: SQL) =>
  sessionShownToPerson(db, {
    sessionId,
    userId,
    // Slack is asked of each as a post goes (`privateChannelsReading`).
    presentIn: () => sql`true`,
  });

/** Whether the session is one the person reads and writes nothing in. */
const onlyViews = async (db: Database, sessionId: string, userId: string) =>
  (await sessionsOnlyViewedBy(db, [sessionId], { userId, apiKeyId: null }))
    .size > 0;

const askSession = expression(sql`a.session_id`);
const askWork = expression(sql`coalesce(t.asked_sequence, t.sequence)`);

// Question `a` of the web, its turn, session and server.
const fromAsks = sql`
  FROM mcp_account_asks a
  JOIN workspace_mcp_servers sv ON sv.id = a.server_id
  JOIN turns t ON t.session_id = a.session_id AND t.sequence = a.turn_sequence
  JOIN sessions s ON s.id = a.session_id`;
const ofWeb = sql`a.slack_channel_id IS NULL`;

/** What the person's own words of turn `w` were. */
const wordsOf = sql`coalesce(CASE WHEN w.sequence = 1
  THEN ws.task_request ->> 'text' END, w.message)`;

/** Their own session for the one question `a` came up in: of either way. */
const ownSession = () => sql`coalesce(
  (SELECT w.session_id FROM session_own_work w
    WHERE w.of_session_id = a.session_id
      AND w.requester_user_id = a.requester_user_id),
  (SELECT p.session_id FROM session_links l
    JOIN thread_personal_sessions p ON p.installation_id = l.installation_id
      AND p.channel_id = l.channel_id AND p.thread_ts = l.thread_id
      AND p.requester_user_id = a.requester_user_id
    WHERE l.session_id = a.session_id AND ${inChannel()} LIMIT 1))`;

const ownId = sql`own.id`;
const ownTurn = () => lastTurnOfWork(ownId, begunOnWeb(ownId));

const standOf = (db: Database) =>
  askStand(
    sql`(SELECT ${ownWorkStand(db, {
      session: ownId,
      first: begunOnWeb(ownId),
      serverId: sql`a.server_id`,
      posted: sql`EXISTS (SELECT 1 FROM session_posts sp
        WHERE sp.ask_id = a.id AND sp.awaits_slack_post IS NULL)`,
    })} WHERE own.id IS NOT NULL)`,
    sql`false`,
  );

/** Whether the post of that work waits for its person to read. */
const inReview = (db: Database) => sql`EXISTS (
  SELECT 1 FROM pending_requests pr JOIN turns prt ON prt.id = pr.turn_id
  WHERE prt.session_id = own.id AND prt.sequence = own.turn
    AND pr.payload ->> 'tool' = ${THREAD_POST_REQUEST_TOOL}
    AND EXISTS (${answerableRequest(
      db,
      sql`pr.request_id`,
      sql`pr.session_id`,
    )}))`;

const stepOf = (db: Database) => sql`CASE
  WHEN a.state = 'needed' THEN 'asking'
  WHEN a.state = 'open' THEN CASE
    WHEN ${askLapsed} THEN 'connect_lapsed'
    WHEN ${askToUse} THEN 'ask' ELSE 'connect' END
  WHEN a.chosen = 'decline' THEN 'declined'
  WHEN a.not_started = 'refused' THEN 'start_refused'
  WHEN a.not_started = 'failed' THEN 'start_failed'
  WHEN at.stand = 'asked' AND ${inReview(db)} THEN 'review'
  ELSE at.stand END`;

/** The stands whose work came to an answer, which its person reads alone. */
const UNSHARED = [
  "unconfirmed",
  "kept_private",
  "post_failed",
  "unshown",
  "outsiders",
  "not_in_channel",
  "not_checked",
  "place_gone",
] as const satisfies readonly OwnWorkStand[];

/** That answer: what was to be posted, else what the work ended saying. */
const unsharedAnswer = (db: Database) => sql`CASE
  WHEN at.stand IN (${sqlLiterals(UNSHARED)})
    AND ${stillReads(db, ownId, sql`a.requester_user_id`)} THEN coalesce(
    (SELECT pr.payload #>> '{input,text}' FROM pending_requests pr
      JOIN turns prt ON prt.id = pr.turn_id
      WHERE prt.session_id = own.id AND prt.sequence <= own.turn
        AND prt.sequence >= ${begunOnWeb(ownId)}
        AND pr.payload ->> 'tool' = ${THREAD_POST_REQUEST_TOOL}
      ORDER BY pr.created_at DESC LIMIT 1),
    (SELECT last.result_json ->> 'result' FROM turns last
      WHERE last.session_id = own.id AND last.sequence = own.turn)) END`;

/** The questions about people's own accounts that come up on the web. */
export function createPostgresWebOwnAccountStore(
  db: Database,
): WebOwnAccountStore {
  const asksWhere = async (which: SQL): Promise<WebAccountAskDue[]> =>
    rowsOf<WebAccountAskDue>(
      await db.execute(sql`
          SELECT a.id, a.workspace_id AS "workspaceId",
            a.agent_id AS "agentId", a.server_id AS "serverId",
            a.requester_user_id AS "requesterUserId",
            a.session_id AS "sessionId", a.turn_sequence AS turn,
            (extract(epoch FROM clock_timestamp() - a.opened_at) * 1000)::float8 AS "waitedMs",
            a.state = 'open' AS "connectedSince",
            ARRAY(SELECT l.channel_id FROM session_links l
              WHERE l.session_id = a.session_id AND ${inChannel()}) AS "channelIds"
          ${fromAsks} WHERE ${ofWeb} AND ${which}`),
    );
  return {
    due: (limit) =>
      asksWhere(sql`((a.state = 'needed'
              AND NOT ${workGoing(askSession, askWork)})
            OR (${askWaitsForAccount} AND EXISTS (
              SELECT 1 FROM workspace_mcp_connections c
              WHERE c.server_id = a.server_id AND c.state = 'active'
                AND c.subject = 'user:' || a.requester_user_id)))
          ORDER BY a.opened_at, a.id LIMIT ${limit}`),
    open: (limit) =>
      asksWhere(sql`a.state = 'open' AND NOT ${askLapsed}
          ORDER BY random() LIMIT ${limit}`),

    async standing(due): Promise<AccountAskStanding> {
      const [turn] = rowsOf<{ asks: boolean; chosen: string | null }>(
        await db.execute(sql`
          SELECT ${askedOnWeb()} AND NOT ${workStopped(askSession, askWork)}
            -- Of the turns one piece of work ran in, the last that needs it
            -- asks. What was asked to use it stays asked.
            AND (${askToUse} OR NOT EXISTS (SELECT 1 FROM mcp_account_asks la
              JOIN turns lt ON lt.session_id = la.session_id
                AND lt.sequence = la.turn_sequence
              WHERE la.session_id = a.session_id AND la.server_id = a.server_id
                AND la.turn_sequence > a.turn_sequence AND la.state = 'needed'
                AND coalesce(lt.asked_sequence, lt.sequence) = ${askWork}))
            AND ${stillReads(db, sql`a.session_id`, sql`a.requester_user_id`)}
            AS asks,
            (SELECT b.chosen FROM mcp_account_asks b
              WHERE b.session_id = a.session_id AND b.server_id = a.server_id
                AND b.requester_user_id = a.requester_user_id
                AND b.state = 'chosen'
              ORDER BY b.chosen_at DESC LIMIT 1) AS chosen
          ${fromAsks} WHERE a.id = ${due.id}::uuid`),
      );
      const [server] = await db
        .select()
        .from(workspaceMcpServers)
        .where(
          and(
            eq(workspaceMcpServers.id, due.serverId),
            notDeleted(workspaceMcpServers),
          ),
        );
      const [account] = await db
        .select({ state: workspaceMcpConnections.state })
        .from(workspaceMcpConnections)
        .where(
          and(
            eq(workspaceMcpConnections.serverId, due.serverId),
            eq(
              workspaceMcpConnections.subject,
              userSubjectOf(due.requesterUserId),
            ),
          ),
        );
      const readers = await readersOf(db, due.sessionId);
      return {
        place: readers?.place ?? "unconfirmed",
        askable:
          turn?.asks === true &&
          readers?.others === true &&
          server !== undefined &&
          takesOwnAccount(server) &&
          !(await onlyViews(db, due.sessionId, due.requesterUserId)) &&
          !(await workspaceMcpTurnedOff(db, due)),
        connected: account?.state === "active",
        chosen: (turn?.chosen ?? null) as AccountAskStanding["chosen"],
      };
    },

    async opened(id, offered) {
      await openAccountAsk(db, id, offered);
    },
    asBefore: (id, choice) =>
      db.transaction(async (tx) => {
        const kept = await chooseAsBefore(tx, id, choice);
        if (kept && choice === "decline") await accountAskCarriedOut(tx, id);
      }),
    drop: (id) => dropAccountNeed(db, id),
    close: (id) => closeAccountAsk(db, id),
    privateChannels: (sessionId) => privateChannelsReading(db, sessionId),

    async undone(limit) {
      return rowsOf<{ id: string }>(
        await db.execute(sql`
          SELECT a.id ${fromAsks}
          WHERE ${ofWeb} AND a.state = 'chosen' AND a.carried_out_at IS NULL
          ORDER BY a.opened_at, a.id LIMIT ${limit}`),
      ).map(({ id }) => id);
    },

    async chosen(id) {
      const [row] = rowsOf<
        Omit<WebAccountAskChosen, "words" | "webSessionId"> & {
          sessionId: string;
          choice: string;
          auth: unknown;
          text: string | null;
          earlier: string[];
        }
      >(
        await db.execute(sql`
          SELECT a.id, a.workspace_id AS "workspaceId",
            a.agent_id AS "agentId", a.session_id AS "sessionId",
            a.chosen AS choice,
            a.requester_user_id AS "requesterUserId",
            (SELECT ag.active_release_id FROM agents ag
              WHERE ag.id = a.agent_id) AS "releaseId",
            t.requester_auth AS auth,
            (SELECT ${wordsOf}
              FROM turns w JOIN sessions ws ON ws.id = w.session_id
              WHERE w.session_id = a.session_id AND w.sequence = ${askWork}
                AND ${turnSourcesStand(sql`w`, sql`a.workspace_id`)}) AS text,
            ARRAY(SELECT ${wordsOf}
              FROM turns w JOIN sessions ws ON ws.id = w.session_id
              WHERE w.session_id = a.session_id AND w.sequence < ${askWork}
                AND w.requester_kind = 'user'
                AND w.requester_id = t.requester_id
                AND w.requester_auth ->> 'method' = 'web_session'
                AND NOT w.requester_auth ? 'via'
                AND w.message IS NOT NULL
                AND ${turnSourcesStand(sql`w`, sql`a.workspace_id`)}
              ORDER BY w.sequence) AS earlier,
            ${stillReads(db, sql`a.session_id`, sql`a.requester_user_id`)} AS stands,
            (extract(epoch FROM clock_timestamp() - a.chosen_at) * 1000)::float8 AS "waitedMs",
            ${ownSession()} AS "attachedSessionId"
          ${fromAsks}
          WHERE ${ofWeb} AND a.id = ${id}::uuid AND a.state = 'chosen'
            AND a.carried_out_at IS NULL`),
      );
      if (row === undefined) return null;
      const { sessionId, choice, auth, text, earlier, ...ask } = row;
      const from = requesterAuthSchema.safeParse(auth).data;
      return {
        ...ask,
        stands:
          ask.stands &&
          choice !== "decline" &&
          !(await onlyViews(db, sessionId, ask.requesterUserId)),
        webSessionId:
          from?.method === "web_session" ? from.web_session_id : null,
        words: text === null ? null : { text, earlier },
      };
    },

    attach: (id, ownSessionId) =>
      db.transaction((tx) => attachOwnWork(tx, { askId: id, ownSessionId })),
    done: (id, notStarted) => accountAskCarriedOut(db, id, notStarted),

    async settlePosts() {
      await db.execute(sql`
        UPDATE session_posts sp SET awaits_slack_post = NULL
        FROM slack_outbox o
        WHERE o.id = sp.awaits_slack_post AND o.status = 'sent'`);
      await db.execute(sql`
        DELETE FROM session_posts sp
        WHERE sp.awaits_slack_post IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM slack_outbox o WHERE o.id = sp.awaits_slack_post
            -- Slack may say later that it took one it never answered for.
            AND o.status IN ('pending', 'sending', 'sent', 'uncertain'))`);
    },

    async list(workspaceId, sessionId) {
      const named = (userId: SQL) =>
        sql`(SELECT u.display_name FROM users u WHERE u.id = ${userId})`;
      const asks = rowsOf<
        Omit<SessionOwnWork, "requester" | "postsToSlack"> & {
          userId: string;
          name: string | null;
        }
      >(
        await db.execute(sql`
          SELECT a.id AS "askId", a.turn_sequence AS turn,
            a.requester_user_id AS "userId",
            ${named(sql`a.requester_user_id`)} AS name,
            sv.name AS "serverName", a.answered_rest AS rest,
            at.stand, ${stepOf(db)} AS step,
            own.id AS "ownSessionId", own.turn AS "ownTurn",
            ${unsharedAnswer(db)} AS answer
          ${fromAsks}
          CROSS JOIN LATERAL (SELECT own.id, ${ownTurn()} AS turn
            FROM (SELECT ${ownSession()} AS id) own) own
          CROSS JOIN LATERAL (SELECT ${standOf(db)} AS stand) at
          WHERE ${ofWeb} AND a.session_id = ${sessionId}::uuid
            AND a.workspace_id = ${workspaceId}::uuid
            -- Carried on in a later turn, that turn's tells of it.
            AND NOT (a.state = 'dropped' AND EXISTS (
              SELECT 1 FROM mcp_account_asks la
              JOIN turns lt ON lt.session_id = la.session_id
                AND lt.sequence = la.turn_sequence
              WHERE la.session_id = a.session_id AND la.server_id = a.server_id
                AND la.turn_sequence > a.turn_sequence
                AND coalesce(lt.asked_sequence, lt.sequence) = ${askWork}))
          ORDER BY a.turn_sequence, a.opened_at, a.id`),
      );
      const work: SessionOwnWork[] = [];
      for (const { userId, name, ...one } of asks) {
        // Waiting to be read, or ended with nothing it could have posted.
        const unposted = one.step === "review" || one.step === "silent";
        const reaches =
          unposted && one.ownSessionId !== null
            ? await ownPostReaches(db, {
                ownSessionId: one.ownSessionId,
                ofSessionId: sessionId,
                requesterUserId: userId,
                askId: one.askId,
              })
            : null;
        work.push({
          ...one,
          // Its question is closed in a pass to come (`withdrawLostPosts`).
          ...(unposted &&
            reaches === null && { stand: "place_gone", step: "place_gone" }),
          postsToSlack:
            one.step === "review" ? (reaches?.thread ?? null) : null,
          requester: { userId, name },
        });
      }
      const posts = rowsOf<
        Omit<SessionPost, "requester" | "at"> & {
          userId: string;
          name: string | null;
          at: Date | string;
        }
      >(
        await db.execute(sql`
          SELECT sp.id, sp.turn_sequence AS turn,
            sp.requester_user_id AS "userId",
            ${named(sql`sp.requester_user_id`)} AS name,
            sp.text, sp.servers, sp.posted_at AS at
          FROM session_posts sp JOIN sessions s ON s.id = sp.session_id
          WHERE sp.session_id = ${sessionId}::uuid
            AND s.workspace_id = ${workspaceId}::uuid
            AND sp.awaits_slack_post IS NULL
          ORDER BY sp.posted_at, sp.id`),
      ).map(({ userId, name, at, ...post }) => ({
        ...post,
        requester: { userId, name },
        at: new Date(at),
      }));
      return { work, posts };
    },
  };
}

/**
 * Where a post of what the person allowed under question `askId` may go now:
 * the session it came up in, and with it the thread their own session is
 * attached to, while that is the session's. Nowhere, null, once they may not
 * write in the session, or it lost the thread since they chose.
 */
async function ownPostReaches(
  db: Database,
  of: {
    ownSessionId: string;
    ofSessionId: string;
    requesterUserId: string;
    askId: string;
  },
): Promise<{ thread: boolean } | null> {
  const ofSession = sql`${of.ofSessionId}::uuid`;
  const links = sql`FROM session_links l
    JOIN thread_personal_sessions p ON p.installation_id = l.installation_id
      AND p.channel_id = l.channel_id AND p.thread_ts = l.thread_id
    WHERE p.session_id = ${of.ownSessionId}::uuid
      AND l.session_id = ${ofSession}`;
  const [now] = rowsOf<{ reads: boolean; stands: boolean; left: boolean }>(
    await db.execute(sql`
      SELECT ${stillReads(db, ofSession, sql`${of.requesterUserId}::uuid`)} AS reads,
        EXISTS (SELECT 1 ${links} AND NOT ${linkDetached()}) AS stands,
        EXISTS (SELECT 1 ${links} AND ${linkDetached()}
          AND (l.closed_at IS NULL OR l.closed_at >= a.chosen_at)) AS left
      FROM mcp_account_asks a WHERE a.id = ${of.askId}::uuid`),
  );
  if (
    !now?.reads ||
    (now.left && !now.stands) ||
    (await onlyViews(db, of.ofSessionId, of.requesterUserId))
  ) {
    return null;
  }
  return { thread: now.stands };
}

/**
 * Ends outbox row `outboxId` unsent when it is a post of the web's that may go
 * to its thread no more (`ownPostReaches`), and says whether it did. Nobody
 * reads it on the web then either (`settlePosts`).
 */
export async function endLostPost(
  tx: Database,
  outboxId: string,
): Promise<boolean> {
  const [post] = await tx
    .select({
      ownSessionId: sessionPosts.fromSessionId,
      ofSessionId: sessionPosts.sessionId,
      requesterUserId: sessionPosts.requesterUserId,
      askId: sessionPosts.askId,
    })
    .from(sessionPosts)
    .where(eq(sessionPosts.awaitsSlackPost, outboxId));
  if (post === undefined || (await ownPostReaches(tx, post))?.thread) {
    return false;
  }
  await tx
    .update(slackOutbox)
    .set({
      status: "failed",
      errorCode: closedAs(sql.raw('"slack_outbox"')),
      ...released,
    })
    .where(eq(slackOutbox.id, outboxId));
  return true;
}

/**
 * The session `sessionId` posts to on the web: the one it does its person's
 * own work for, under the question it was last given, and where a post of it
 * may go now. None when its last question came up in Slack, whose answer goes
 * to the thread alone.
 */
export async function ownWorkOf(db: Database, sessionId: string) {
  const [row] = rowsOf<{
    ownerId: string;
    ofSessionId: string;
    workspaceId: string;
    agentId: string;
    requesterUserId: string;
    attachedAt: Date | string;
    askId: string;
    turn: number;
  }>(
    await db.execute(sql`
      SELECT s.owner_id AS "ownerId", w.of_session_id AS "ofSessionId",
        w.workspace_id AS "workspaceId", w.agent_id AS "agentId",
        w.requester_user_id AS "requesterUserId",
        w.created_at AS "attachedAt", a.id AS "askId",
        a.turn_sequence AS turn
      FROM session_own_work w
      JOIN sessions s ON s.id = w.session_id
      JOIN LATERAL (SELECT a.* FROM mcp_account_asks a
        WHERE a.session_id = w.of_session_id
          AND a.requester_user_id = w.requester_user_id
          AND a.carried_out_at IS NOT NULL AND a.chosen <> 'decline'
        ORDER BY a.carried_out_at DESC, a.id LIMIT 1) a ON ${ofWeb}
      WHERE w.session_id = ${sessionId}::uuid`),
  );
  if (row === undefined) return null;
  return {
    ...row,
    attachedAt: new Date(row.attachedAt),
    reaches: await ownPostReaches(db, { ...row, ownSessionId: sessionId }),
  };
}

/**
 * Keeps that the person's own session does the work question `askId` allowed,
 * for the session it was asked in; and attaches it to the channel thread that
 * session answers in, so the post goes there as well. Throws for a question
 * that is not theirs to carry out any more.
 */
export async function attachOwnWork(
  tx: Database,
  { askId, ownSessionId }: { askId: string; ownSessionId: string },
): Promise<void> {
  const [ask] = rowsOf<{
    sessionId: string;
    workspaceId: string;
    agentId: string;
    requesterUserId: string;
  }>(
    await tx.execute(sql`
      SELECT a.session_id AS "sessionId", a.workspace_id AS "workspaceId",
        a.agent_id AS "agentId", a.requester_user_id AS "requesterUserId"
      FROM mcp_account_asks a
      WHERE ${ofWeb} AND a.id = ${askId}::uuid AND a.state = 'chosen'
        AND a.chosen <> 'decline' AND a.carried_out_at IS NULL
        AND ${stillReads(tx, sql`a.session_id`, sql`a.requester_user_id`)}
      FOR UPDATE OF a`),
  );
  if (
    ask === undefined ||
    (await onlyViews(tx, ask.sessionId, ask.requesterUserId))
  ) {
    throw new Error(`Account question ${askId} opens no session`);
  }
  const { sessionId, ...own } = ask;
  const kept = await tx
    .insert(sessionOwnWork)
    .values({ ...own, sessionId: ownSessionId, ofSessionId: sessionId })
    .onConflictDoNothing()
    .returning({ sessionId: sessionOwnWork.sessionId });
  if (kept.length === 0) {
    const [held] = await tx
      .select({ sessionId: sessionOwnWork.sessionId })
      .from(sessionOwnWork)
      .where(
        and(
          eq(sessionOwnWork.ofSessionId, sessionId),
          eq(sessionOwnWork.requesterUserId, own.requesterUserId),
        ),
      );
    if (held?.sessionId !== ownSessionId) {
      throw new Error(`Account question ${askId} has another session already`);
    }
  }
  const [thread] = rowsOf<{
    installationId: string;
    channelId: string;
    threadTs: string;
  }>(
    await tx.execute(sql`
      SELECT l.installation_id AS "installationId",
        l.channel_id AS "channelId", l.thread_id AS "threadTs"
      FROM session_links l
      WHERE l.session_id = ${sessionId}::uuid AND ${inChannel()} LIMIT 1`),
  );
  if (thread !== undefined) {
    await tx
      .insert(threadPersonalSessions)
      .values({
        ...own,
        ...thread,
        sessionId: ownSessionId,
        postMode: "review",
      })
      .onConflictDoNothing();
  }
  if (await emergencyStopHolds(tx, ownSessionId)) {
    throw new Error(`The work of account question ${askId} is stopped`);
  }
}
