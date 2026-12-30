import type { AccountNeedCall, AccountNeedStore } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  type AccountNeedOf,
  insertAccountNeed,
  serversWithoutAccount,
} from "../extensions/index.ts";
import type { Database } from "../queries.ts";
import {
  askedPost,
  holdAttemptFence,
  runningMcpTurn,
  runningTurnId,
  turnAskedByOutsider,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { accountsOfWork, mcpCallerSession } from "./account-use.ts";
import { askerPlace, tellAsker } from "./asker-notices.ts";
import { originThreadAskedIn, takesFrom } from "./code-channel-links.ts";
import { linkDetached } from "./detached-threads.ts";
import { slackSessionPlaceParticipation } from "./session-slack-place.ts";

// Link `l` is the channel thread its session answers in, still open.
const inChannelNow =
  () => sql`(l.role = 'primary' AND l.channel_id NOT LIKE 'D%'
  AND l.closed_at IS NULL AND NOT ${linkDetached()})`;

/**
 * Who asked the turn with a post of their own in its session's channel
 * thread, or the one its work left for a code channel, and where the turn is
 * answered; null when nobody can be asked about it there: a turn a wait woke,
 * a routine's, a key's, a guest's and one asked on the web.
 */
async function askedInThread(
  db: Database,
  turn: { sessionId: string; turn: number },
): Promise<AccountNeedOf | null> {
  const [found] = rowsOf<AccountNeedOf & { linkId: string }>(
    await db.execute(sql`
      SELECT l.id AS "linkId", l.workspace_id AS "workspaceId",
        l.agent_id AS "agentId",
        la.user_id AS "requesterUserId",
        la.external_user_id AS "requesterSlackUserId",
        i.team_id AS "teamId", l.channel_id AS "channelId",
        l.thread_id AS "threadTs"
      FROM turns
      JOIN sessions ON sessions.id = turns.session_id
      JOIN session_links l ON l.session_id = turns.session_id
        AND ${takesFrom(sql`l.id`, sql`l.channel_id`, sql`${askedPost(sql`turns`)}->>'channel_id'`)}
      JOIN slack_installations i ON i.id = l.installation_id
        AND i.team_id = ${askedPost(sql`turns`)}->>'team_id'
        AND i.status <> 'revoked'
      JOIN linked_accounts la ON la.workspace_id = l.workspace_id
        AND la.user_id::text = turns.requester_id
        AND la.provider = 'slack'
        AND la.external_tenant = i.team_id
        AND la.status = 'active'
      WHERE turns.session_id = ${turn.sessionId}::uuid
        AND turns.sequence = ${turn.turn}
        AND turns.requester_kind = 'user'
        AND NOT coalesce(${turnAskedByOutsider}, false)
        AND NOT sessions.preview
        AND ${inChannelNow()}
      LIMIT 1`),
  );
  if (found === undefined) return null;
  const { linkId, ...asked } = found;
  const origin = await originThreadAskedIn(db, linkId, {
    sessionId: turn.sessionId,
    sequence: turn.turn,
  });
  return { ...asked, ...origin };
}

/**
 * Keeps that the turn needs its requester's own account of the server, for
 * the pass that asks them once it ended; nothing for a turn nobody can be
 * asked about, and a server that takes no account of a person's, which is
 * told by `false`.
 */
export async function noteAccountNeed(
  tx: Database,
  need: {
    sessionId: string;
    turn: number;
    serverId: string;
    answeredRest?: boolean;
  },
): Promise<boolean> {
  const asked = await askedInThread(tx, need);
  return asked !== null && insertAccountNeed(tx, need, asked);
}

/** The attempt's running turn, when its requester can be asked about it. */
async function askableTurn(
  db: Database,
  call: AccountNeedCall,
): Promise<number | null> {
  const turnId = await runningTurnId(db, call);
  if (turnId === null) return null;
  const turn = Number(turnId);
  const asked = await askedInThread(db, { sessionId: call.sessionId, turn });
  return asked === null ? null : turn;
}

/** The servers the agent has on that the session has no account for now. */
async function serversFor(
  db: Database,
  call: AccountNeedCall,
): ReturnType<typeof serversWithoutAccount> {
  const session = await mcpCallerSession(db, call.sessionId);
  if (session === null) return [];
  return serversWithoutAccount(
    db,
    session.releaseId,
    session.allowed,
    runningMcpTurn(db, slackSessionPlaceParticipation, session, call.attemptId),
  );
}

/**
 * The attempt's running turn and the servers nobody connected that it may
 * wait for: in a channel's thread none that takes the asker's own, which is
 * asked about there (`servers`).
 */
async function unconnectedFor(db: Database, call: AccountNeedCall) {
  const turnId = await runningTurnId(db, call);
  if (turnId === null) return null;
  const turn = Number(turnId);
  const place = await askerPlace(db, { sessionId: call.sessionId, turn });
  // One attached to a thread for its person alone has no work to go back to.
  if (place === null || place.linkId === null) return null;
  const direct = place.channelId.startsWith("D");
  const used = await accountsOfWork(db, {
    sessionId: call.sessionId,
    asked: place.asked,
  });
  // One no account would be used of there has nothing to wait for.
  const servers = (await serversFor(db, call)).flatMap((server) => {
    const accounts = used.get(server.id) ?? [];
    const own = accounts.includes("own");
    return (direct || !server.takesOwn) &&
      (own || (accounts.length > 0 && !server.agentAccountOff))
      ? [{ ...server, own }]
      : [];
  });
  return { turn, servers };
}

export function createPostgresAccountNeedStore(db: Database): AccountNeedStore {
  return {
    async inChannelThread(sessionId) {
      const rows = rowsOf(
        await db.execute(sql`
          SELECT 1 FROM session_links l
          WHERE l.session_id = ${sessionId}::uuid AND ${inChannelNow()}
          LIMIT 1`),
      );
      return rows.length === 1;
    },

    async servers(call) {
      if ((await askableTurn(db, call)) === null) return [];
      return (await serversFor(db, call))
        .filter(({ takesOwn }) => takesOwn)
        .map(({ name }) => name);
    },

    note: ({ server, answeredRest, ...call }) =>
      db.transaction(async (tx) => {
        if (await holdAttemptFence(tx, call)) return false;
        const turn = await askableTurn(tx, call);
        if (turn === null) return false;
        const found = (await serversFor(tx, call)).find(
          ({ name, takesOwn }) => takesOwn && name === server,
        );
        if (found === undefined) return false;
        await noteAccountNeed(tx, {
          sessionId: call.sessionId,
          turn,
          serverId: found.id,
          answeredRest,
        });
        return true;
      }),

    async unconnected(call) {
      const found = await unconnectedFor(db, call);
      return found?.servers.map(({ name }) => name) ?? [];
    },

    waitFor: ({ server, ...call }) =>
      db.transaction(async (tx) => {
        if (await holdAttemptFence(tx, call)) return false;
        const waiting = await unconnectedFor(tx, call);
        const found = waiting?.servers.find(({ name }) => name === server);
        if (waiting === null || found === undefined) return false;
        const goesOn = await tellAsker(tx, {
          sessionId: call.sessionId,
          turn: waiting.turn,
          serverId: found.id,
          told: found.signInAgain
            ? { server, reason: "reconnect", account: "own" }
            : { server, reason: found.own ? "not_connected" : "no_account" },
        });
        return goesOn ? "goes_on" : "told";
      }),
  };
}
