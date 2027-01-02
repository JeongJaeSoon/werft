import {
  isGoogleDriveMcp,
  MCP_TOOL_PREFIX,
  WERFT_MCP_SERVER,
} from "@werft-ai/contracts";
import {
  type AbsentDrive,
  type AbsentDriveReader,
  type AccountNeedCall,
  type AccountNeedStore,
  type AgentAccountSaid,
  CONNECTION_TOOL,
  type Connects,
  OWN_ACCOUNT_TOOL,
  outsidersRead,
} from "@werft-ai/platform";
import { eq, getTableColumns, sql } from "drizzle-orm";
import {
  type AccountNeedOf,
  insertAccountNeed,
  serversWithoutAccount,
  serverUrlsOn,
} from "../extensions/index.ts";
import type { Database } from "../queries.ts";
import { agentReleases, agents, sessions } from "../schema.ts";
import {
  askedPost,
  holdAttemptFence,
  nextMcpTurn,
  runningMcpTurn,
  runningTurnId,
  sessionAudiences,
  turnAskedByOutsider,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { accountsOfWork, mcpCallerSession } from "./account-use.ts";
import { askerPlace, tellAsker } from "./asker-notices.ts";
import { originThreadAskedIn, takesFrom } from "./code-channel-links.ts";
import { linkDetached } from "./detached-threads.ts";
import { slackSessionPlaceParticipation } from "./session-slack-place.ts";
import {
  askedOnWeb,
  askedOnWebUnlinked,
  readersOf,
  takesWebAsks,
} from "./web-own-account.ts";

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
  const [found] = rowsOf<
    Omit<AccountNeedOf, "slack"> &
      NonNullable<AccountNeedOf["slack"]> & { linkId: string }
  >(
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
  const { linkId, workspaceId, agentId, requesterUserId, ...slack } = found;
  const origin = await originThreadAskedIn(db, linkId, {
    sessionId: turn.sessionId,
    sequence: turn.turn,
  });
  return {
    workspaceId,
    agentId,
    requesterUserId,
    slack: { ...slack, ...origin },
  };
}

/** The same of a turn typed on the web, in a session others read too. */
async function askedInSession(
  db: Database,
  turn: { sessionId: string; turn: number },
  asked = askedOnWeb(),
): Promise<AccountNeedOf | null> {
  const [found] = rowsOf<Omit<AccountNeedOf, "slack">>(
    await db.execute(sql`
      SELECT a.workspace_id AS "workspaceId", a.id AS "agentId",
        t.requester_id AS "requesterUserId"
      FROM turns t JOIN sessions s ON s.id = t.session_id
      JOIN agent_releases r ON r.id = s.agent_release_id
      JOIN agents a ON a.id = r.agent_id
      WHERE t.session_id = ${turn.sessionId}::uuid
        AND t.sequence = ${turn.turn} AND ${asked}`),
  );
  if (found === undefined) return null;
  const readers = await readersOf(db, turn.sessionId);
  return readers?.others ? { ...found, slack: null } : null;
}

const askedOf = async (
  db: Database,
  turn: { sessionId: string; turn: number },
) => (await askedInThread(db, turn)) ?? (await askedInSession(db, turn));

/** Nobody is asked, for want of the requester's Slack account alone. */
const slackUnlinked = async (
  db: Database,
  turn: { sessionId: string; turn: number },
) => (await askedInSession(db, turn, askedOnWebUnlinked())) !== null;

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
  const asked = await askedOf(tx, need);
  return asked !== null && insertAccountNeed(tx, need, asked);
}

type NeedTurn = { sessionId: string; turn: number; attemptId: string };

/** The attempt's running turn; null between turns. */
async function runningTurn(
  db: Database,
  call: AccountNeedCall,
): Promise<NeedTurn | null> {
  const turnId = await runningTurnId(db, call);
  return turnId === null ? null : { ...call, turn: Number(turnId) };
}

/**
 * The servers the agent has on that the session has no account for, in the
 * turn the attempt runs, or in the one it takes `next`.
 */
async function serversFor(
  db: Database,
  { sessionId, attemptId }: AccountNeedCall,
  next = false,
): ReturnType<typeof serversWithoutAccount> {
  const session = await mcpCallerSession(db, sessionId);
  if (session === null) return [];
  return serversWithoutAccount(
    db,
    session.releaseId,
    (next ? nextMcpTurn : runningMcpTurn)(
      db,
      slackSessionPlaceParticipation,
      session,
      attemptId,
    ),
  );
}

/**
 * Whether all who may read what the session answers, or the one that handed it
 * its work, are known to be of the company: as `get_status` judges it.
 */
async function readInsideOnly(
  db: Database,
  sessionId: string,
): Promise<boolean> {
  const read = await db
    .select({
      session: getTableColumns(sessions),
      workspaceId: agents.workspaceId,
      agentId: agents.id,
    })
    .from(sessions)
    .innerJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
    .innerJoin(agents, eq(agents.id, agentReleases.agentId))
    .where(
      sql`${sessions.id} IN (${sessionId}::uuid, (SELECT handed.handed_from_session_id
        FROM sessions handed WHERE handed.id = ${sessionId}::uuid))`,
    );
  for (const { session, ...agent } of read) {
    const { audiences } = await sessionAudiences(
      db,
      session,
      agent,
      slackSessionPlaceParticipation,
    );
    if (outsidersRead(audiences)) return false;
  }
  return read.length > 0;
}

type Servers = () => ReturnType<typeof serversFor>;

/**
 * Those that take one of the asker's own, where they can be asked for it or
 * are told what keeps them from it.
 */
async function ownServersFor(
  db: Database,
  turn: NeedTurn,
  servers: Servers = () => serversFor(db, turn),
) {
  return (await allOwnServersFor(db, turn, servers)).filter(
    ({ prepared }) => prepared,
  );
}

/** `ownServersFor`, with those nobody can connect yet. */
async function allOwnServersFor(
  db: Database,
  turn: NeedTurn,
  servers: Servers,
) {
  if ((await askedOf(db, turn)) === null && !(await slackUnlinked(db, turn)))
    return [];
  return (await servers()).filter(({ takesOwn }) => takesOwn);
}

/**
 * The servers nobody connected that the turn may wait for: in a channel's
 * thread none that takes the asker's own, which is asked about there
 * (`ownServersFor`). Those nobody can connect yet (`prepared`) are among them.
 */
async function unconnectedFor(
  db: Database,
  turn: NeedTurn,
  servers: Servers = () => serversFor(db, turn),
) {
  const place = await askerPlace(db, turn);
  // One attached to a thread for its person alone has no work to go back to.
  if (place === null || place.linkId === null) return [];
  const direct = place.channelId.startsWith("D");
  const used = await accountsOfWork(db, {
    sessionId: turn.sessionId,
    asked: place.asked,
  });
  // One no account would be used of there has nothing to wait for.
  return (await servers()).flatMap((server) => {
    const accounts = used.get(server.id) ?? [];
    const own = accounts.includes("own");
    return (direct || !server.takesOwn) &&
      (own || (accounts.length > 0 && server.agentAccount === null))
      ? [{ ...server, own }]
      : [];
  });
}

/**
 * `unconnectedFor` where they may be named: none where someone from outside
 * may read the answer, or who reads it is not known.
 */
async function namedUnconnected(db: Database, turn: NeedTurn) {
  const servers = (await unconnectedFor(db, turn)).filter(
    ({ prepared }) => prepared,
  );
  return servers.length > 0 && (await readInsideOnly(db, turn.sessionId))
    ? servers
    : [];
}

const connectsIt = (server: {
  own: boolean;
  signInAgain: boolean;
}): Connects => (server.own || server.signInAgain ? "asker" : "manager");

const NAMES_SHOWN = 20;
const listed = (servers: readonly { name: string }[]) =>
  [
    ...servers.slice(0, NAMES_SHOWN).map(({ name }) => name),
    ...(servers.length > NAMES_SHOWN
      ? [`${servers.length - NAMES_SHOWN} more`]
      : []),
  ].join(", ");
const engineTool = (tool: string) =>
  `${MCP_TOOL_PREFIX}${WERFT_MCP_SERVER}__${tool}`;

const NOT_USED: Record<NonNullable<AgentAccountSaid>["say"], string> = {
  new_session:
    "say it cannot be used in this session, and that they can start a new session themselves and ask for it there",
  new_key:
    "say it cannot be used with the API key this was asked with, and that someone on the agent's team or an agent manager has to make a new key and ask again with it",
  ask_manager:
    "say only that it needs a connection, and that they can ask an agent manager about it, and name no service",
  not_for_comment:
    "say once, in your reply on the pull request, that the connection it needs cannot be used for this comment",
  not_here: "say only that it cannot be used in this session",
};

/** Of servers connected for the agent that the turn may not use. */
function notUsedLine(servers: Awaited<ReturnType<Servers>>): string | null {
  const said = servers[0]?.agentAccount;
  if (!said) return null;
  return said.named
    ? `Your own account at these MCP servers is not used in this turn, so none of their tools can be called: ${listed(servers)}. If the work needs one of them, ${NOT_USED[said.say]}. Give no other reason.`
    : `Some services set up for you cannot be used in this turn. If the work needs one whose tools you do not have, ${NOT_USED[said.say]}. Give no other reason, name no account, and ask nobody to add or connect one.`;
}

/**
 * What goes ahead of an input whose work has no account of some MCP servers,
 * or may not use the agent's. Said each turn, for the turn's asker and place;
 * null where there is nothing to say.
 */
export async function absentConnectionsLine(
  db: Database,
  { sessionId, sequence }: { sessionId: string; sequence: number },
  attemptId: string,
): Promise<string | null> {
  const turn = { sessionId, turn: sequence, attemptId };
  const without = await serversFor(db, turn, true);
  if (without.length === 0) return null;
  const servers = async () => without;
  const unconnected = await unconnectedFor(db, turn, servers);
  const asked = await allOwnServersFor(db, turn, servers);
  const toConnect = new Set([...unconnected, ...asked].map(({ id }) => id));
  const ready = <Of extends { prepared: boolean }>(of: readonly Of[]) =>
    of.filter(({ prepared }) => prepared);
  const lines = [
    toConnect.size > 0 && (await readInsideOnly(db, sessionId))
      ? toConnectLine(
          without.filter(({ id, prepared }) => !prepared && toConnect.has(id)),
          ready(unconnected),
          ready(asked),
        )
      : null,
    notUsedLine(
      without.filter(
        ({ id, agentAccount }) => agentAccount !== null && !toConnect.has(id),
      ),
    ),
  ].filter((line) => line !== null);
  return lines.length === 0 ? null : lines.join("\n\n");
}

/**
 * The names of the servers, whose account each needs, and the tool to say so
 * with: only where all who read the answer are known to be members. Of those
 * used in a channel with the asker's own account (`asked`) it says the same
 * whether or not they have one. Nobody can connect the `unprepared` yet.
 */
function toConnectLine(
  unprepared: readonly { name: string }[],
  unconnected: readonly { name: string; own: boolean }[],
  asked: readonly { name: string }[],
): string {
  const theirs = unconnected.filter(({ own }) => own);
  const shared = unconnected.filter(({ own }) => !own);
  const lines = [
    ...(unprepared.length === 0
      ? []
      : [
          `- ${listed(unprepared)}: not ready in this workspace yet. A workspace owner has to finish setting it up first, in the workspace's MCP servers in Werft. Until then nobody can connect an account of it, so ask no one to: when the work needs it, say who has to do what, and do the rest without it.`,
        ]),
    ...(theirs.length === 0
      ? []
      : [
          `- ${listed(theirs)}: not connected to the account of the person asking. They connect it themselves, under My account.`,
        ]),
    ...(shared.length === 0
      ? []
      : [
          `- ${listed(shared)}: no account is connected for you. An agent manager connects one, on this agent's MCP servers tab.`,
        ]),
    ...(unconnected.length === 0
      ? []
      : [
          `When the work needs one of these, call ${engineTool(CONNECTION_TOOL)} with its name before you answer.`,
        ]),
    ...(asked.length === 0
      ? []
      : [
          `- ${listed(asked)}: used here only with the account of the person asking. When the work needs one, call ${engineTool(OWN_ACCOUNT_TOOL)} with its name before you answer.`,
        ]),
  ];
  return [
    "These MCP servers are set up for you, and you have none of their tools in this turn. They are services, not Slack channels:",
    ...lines,
  ].join("\n");
}

export function createPostgresAccountNeedStore(
  db: Database,
): AccountNeedStore & AbsentDriveReader {
  return {
    async driveOn(sessionId) {
      const session = await mcpCallerSession(db, sessionId);
      if (session === null) return false;
      return (await serverUrlsOn(db, session.releaseId)).some(isGoogleDriveMcp);
    },

    async absentDrive(call) {
      const turn = await runningTurn(db, call);
      if (turn === null) return null;
      const servers = await serversFor(db, turn);
      const drive = servers.find(({ url }) => isGoogleDriveMcp(url));
      if (drive === undefined) return null;
      const told = (account: AbsentDrive["account"]): AbsentDrive => ({
        server: drive.name,
        ofAssistant: drive.ofAssistant,
        account,
      });
      if (!(await readInsideOnly(db, turn.sessionId))) {
        return told({ state: "none" });
      }
      if (!drive.prepared) return told({ state: "not_prepared" });
      if (drive.signInAgain) {
        return told({ state: "sign_in_again", owner: "person" });
      }
      const asked = await ownServersFor(db, turn, async () => servers);
      if (asked.includes(drive)) return told({ state: "asked_apart" });
      if (drive.agentAccount !== null) return told({ state: "none" });
      const used = await accountsOfWork(db, {
        sessionId: turn.sessionId,
        asked: turn.turn,
      });
      const [first] = used.get(drive.id) ?? [];
      return told(
        first === undefined
          ? { state: "none" }
          : {
              state: "not_connected",
              owner: first === "own" ? "person" : first,
            },
      );
    },

    async inSlack(sessionId) {
      const rows = rowsOf(
        await db.execute(sql`
          SELECT 1 FROM session_links l
          WHERE l.session_id = ${sessionId}::uuid AND l.role = 'primary'
            AND l.closed_at IS NULL AND NOT ${linkDetached()}
          LIMIT 1`),
      );
      return rows.length === 1;
    },

    async inChannelThread(sessionId) {
      const rows = rowsOf(
        await db.execute(sql`
          SELECT 1 FROM session_links l
          WHERE l.session_id = ${sessionId}::uuid AND ${inChannelNow()}
          LIMIT 1`),
      );
      return rows.length === 1 || (await takesWebAsks(db, sessionId));
    },

    async servers(call) {
      const turn = await runningTurn(db, call);
      return turn === null
        ? []
        : (await ownServersFor(db, turn)).map(({ name }) => name);
    },

    note: ({ server, answeredRest, ...call }) =>
      db.transaction(async (tx) => {
        if (await holdAttemptFence(tx, call)) return false;
        const turn = await runningTurn(tx, call);
        if (turn === null) return false;
        const found = (await ownServersFor(tx, turn)).find(
          ({ name }) => name === server,
        );
        if (found === undefined) return false;
        if (await slackUnlinked(tx, turn)) return "slack_unlinked";
        await noteAccountNeed(tx, {
          ...turn,
          serverId: found.id,
          answeredRest,
        });
        return { insideOnly: await readInsideOnly(tx, call.sessionId) };
      }),

    async unconnected(call) {
      const turn = await runningTurn(db, call);
      return turn === null
        ? []
        : (await namedUnconnected(db, turn)).map((server) => ({
            name: server.name,
            connects: connectsIt(server),
          }));
    },

    waitFor: ({ server, ...call }) =>
      db.transaction(async (tx) => {
        if (await holdAttemptFence(tx, call)) return false;
        const turn = await runningTurn(tx, call);
        if (turn === null) return false;
        const found = (await namedUnconnected(tx, turn)).find(
          ({ name }) => name === server,
        );
        if (found === undefined) return false;
        const goesOn = await tellAsker(tx, {
          sessionId: call.sessionId,
          turn: turn.turn,
          serverId: found.id,
          told: found.signInAgain
            ? { server, reason: "reconnect", account: "own" }
            : { server, reason: found.own ? "not_connected" : "no_account" },
        });
        return { goesOn, connects: connectsIt(found) };
      }),
  };
}
