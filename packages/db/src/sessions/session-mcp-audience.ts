import {
  type AgentAccountOff,
  permissionModeOf,
  specSourceSchema,
  type UserId,
} from "@werft-ai/contracts";
import {
  mcpAccountPlaceOf,
  ownAccountMode,
  type WorkspaceMcpAudience,
  type WorkspaceMcpAudienceChannel,
  workspaceMcpSubjectRef,
} from "@werft-ai/platform";
import { and, eq, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import {
  inPublicChannel,
  insideAgent,
  liveMember,
  openedToPresentTeam,
  sessionStarter,
} from "../access-control/index.ts";
import type { SessionMcpTurn } from "../extensions/index.ts";
import { causeOfTurn, type TurnCause } from "../github/index.ts";
import type { Database } from "../queries.ts";
import {
  agents,
  memberships,
  pendingRequests,
  permissionGrants,
  sessions,
  workspaceMcpConnections,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  type AttemptTurns,
  attemptAskedInside,
  attemptAskedOnlyBy,
  attemptTurnsOf,
  turnRequestersOf,
  turnsWithNext,
} from "./attempt-requesters.ts";
import { shareScopeOf } from "./session-projections.ts";
import { serversAllowedInThread } from "./thread-attachment.ts";
import type {
  SessionPlaceChannel,
  SessionPlaceParticipation,
} from "./workspace-mcp-egress.ts";

type Shown = {
  to: "personal" | "team_web" | "wide_web";
  /** Whether whoever started it, who always reads it, is inside the agent. */
  starterInside: boolean;
  /** Wide only for being opened to a team that managed the agent before. */
  earlierTeam: boolean;
};

type TurnOfSession = {
  sessionId: string;
  agentId: string;
  routine: boolean;
  /** Whose request the turn is (`causeOfTurn`). */
  cause: Pick<TurnCause, "kind" | "id"> | null;
  askedInside: () => Promise<boolean>;
};

/**
 * Who sees what a session's MCP calls bring back: the Slack channels it
 * answers in now, whatever its share says, else its share. A channel another
 * agent holds has no switch of this one's. A routine's turn is no person's,
 * so what only the session's owner sees is, for it, what the team sees.
 *
 * A web session is the team's, and a direct message or a session its owner
 * alone sees is inside the agent, only while whoever started it is, and
 * `askedInside`: its share says who reads it, not whose words its turns act
 * on.
 */
export async function sessionMcpAudience(
  db: Database,
  answered: readonly SessionPlaceChannel[],
  input: TurnOfSession,
): Promise<WorkspaceMcpAudience> {
  const channels = answered.filter((channel) => channel.surfaceKind !== "dm");
  if (channels.length > 0) {
    return {
      kind: "channels",
      routine: input.routine,
      channels: channels.map(
        (channel): WorkspaceMcpAudienceChannel => ({
          installationId: channel.installationId,
          channelId: channel.channelId,
          agentAccount:
            channel.agentId === input.agentId ? channel.agentAccount : "off",
        }),
      ),
    };
  }
  const shown = await shownTo(db, input);
  if (shown.to === "wide_web" && !shown.earlierTeam) {
    return { kind: "wide_web" };
  }
  const asked = await input.askedInside();
  const insideAgent = shown.to !== "wide_web" && shown.starterInside && asked;
  const personal = shown.to === "personal" && !input.routine;
  if (insideAgent) {
    return personal ? { kind: "personal", insideAgent } : { kind: "team_web" };
  }
  const todo = await agentAccountTodo(db, asked, input);
  return {
    ...(personal ? { kind: "personal", insideAgent } : { kind: "wide_web" }),
    ...(todo === null ? {} : { todo }),
  };
}

/**
 * What whoever asked can do to have the agent's account used, where that is
 * known: with all of them inside, any of them may start a session it is used
 * in; a key made by no one inside is used nowhere.
 */
async function agentAccountTodo(
  db: Database,
  asked: boolean,
  { cause, agentId }: Pick<TurnOfSession, "cause" | "agentId">,
): Promise<AgentAccountOff["todo"] | null> {
  if (asked) return "new_session";
  if (cause?.kind !== "api_key" || cause.id === null) return null;
  const [row] = rowsOf<{ inside: boolean | null }>(
    await db.execute(sql`
      SELECT k.created_by_user_id IS NOT NULL AND ${insideAgent(
        db,
        sql`ka.workspace_id`,
        sql`k.created_by_user_id`,
        sql`ka.id`,
      )} AS inside
      FROM agents ka JOIN api_keys k ON k.id::text = ${cause.id}
      WHERE ka.id = ${agentId}::uuid`),
  );
  return row?.inside === false ? "new_key" : null;
}

/**
 * Whom the session's share shows it to. What work handed on brings back goes
 * where it was handed on from, so that place's audience is this one's too:
 * the team's only when everyone it shows the results to is inside `readBy`,
 * the agent whose account it is.
 */
async function shownTo(
  db: Database,
  { sessionId, agentId }: { sessionId: string; agentId: string },
  readBy = agentId,
): Promise<Shown> {
  const wide: Shown = {
    to: "wide_web",
    starterInside: false,
    earlierTeam: false,
  };
  const [row] = await db
    .select({
      scope: sql<string>`${shareScopeOf("sessions")}`,
      inPublic: sql<boolean>`${inPublicChannel}`,
      openedToPresent: sql<boolean>`${openedToPresentTeam}`,
      handedBy: sessions.handedByAgentId,
      handedFrom: sessions.handedFromSessionId,
    })
    .from(agents)
    .innerJoin(sessions, eq(sessions.id, sessionId))
    .where(eq(agents.id, agentId))
    .limit(1);
  if (row === undefined) return wide;
  if (row.handedBy !== null && row.handedFrom !== null) {
    const giver = { sessionId: row.handedFrom, agentId: row.handedBy };
    const shown = await shownTo(db, giver, readBy);
    return shown.to === "team_web" &&
      !(await allInside(db, { of: row.handedBy, in: agentId }))
      ? wide
      : shown;
  }
  // One a public channel asked for is read by all who may use the agent,
  // though its answers no longer go there; a conversation that handed work
  // on is a channel's too.
  const teams =
    row.scope === "workspace" && !row.inPublic && row.handedBy === null;
  if (row.scope !== "private" && !teams) return wide;
  // A team that managed the agent before still reads what was opened to it.
  if (teams && !row.openedToPresent) return { ...wide, earlierTeam: true };
  return {
    to: teams ? "team_web" : "personal",
    starterInside: await starterInside(db, sessionId, readBy),
    earlierTeam: false,
  };
}

/**
 * Whether whoever holds the session (`ownedBy` in session-shares.ts), a key as
 * its maker, is inside the agent now. True of one nobody holds.
 */
async function starterInside(
  db: Database,
  sessionId: string,
  agentId: string,
): Promise<boolean> {
  const [row] = rowsOf<{ inside: boolean | null }>(
    await db.execute(sql`
      SELECT NOT holder.held OR (holder.id IS NOT NULL AND ${insideAgent(
        db,
        sql`ra.workspace_id`,
        sql`holder.id`,
        sql`ra.id`,
      )}) AS inside
      FROM agents ra CROSS JOIN LATERAL (
        SELECT coalesce(hs.created_by_user_id, hk.created_by_user_id) AS id,
          num_nonnulls(hs.created_by_user_id, hs.created_by_api_key_id) > 0
            AS held
        FROM sessions hs
        LEFT JOIN api_keys hk ON hk.id = hs.created_by_api_key_id
        WHERE hs.id = ${sessionId}::uuid) holder
      WHERE ra.id = ${agentId}::uuid`),
  );
  return row?.inside === true;
}

/** Whether everyone inside the one agent is inside the other. */
async function allInside(
  db: Database,
  agent: { of: string; in: string },
): Promise<boolean> {
  // Aliased: `insideAgent` reads the same table within.
  const at = sql`reader.workspace_id`;
  const who = sql`reader.user_id`;
  const [row] = rowsOf<{ all: boolean }>(
    await db.execute(sql`
      SELECT NOT EXISTS (SELECT 1 FROM ${memberships} reader
        WHERE ${at} = (SELECT a.workspace_id FROM agents a WHERE a.id = ${agent.of}::uuid)
          AND ${insideAgent(db, at, who, sql`${agent.of}::uuid`)}
          AND NOT ${insideAgent(db, at, who, sql`${agent.in}::uuid`)}) AS all`),
  );
  return row?.all === true;
}

/**
 * The person whose own MCP accounts the calls of a personal session's turns
 * (`ran`, an attempt's) may use: whoever started it and still holds it, a
 * member now, while every word its turns act on is theirs
 * (`attemptAskedOnlyBy`) and its engine has each call judged or asked of them
 * (`ownAccountMode`). Null for anyone else's, a preview, and when any of that
 * cannot be told. Whose the place is, the caller asks first
 * (`sessionMcpAudience`).
 */
export async function ownAccountHolder(
  db: Database,
  workspaceId: string,
  sessionId: string,
  ran: AttemptTurns,
): Promise<string | null> {
  const [session] = await db
    .select({ userId: sessions.createdByUserId, spec: sessions.specSource })
    .from(sessions)
    .where(
      and(
        eq(sessions.id, sessionId),
        eq(sessions.preview, false),
        isNull(sessions.takeoverRequiredAt),
        sql`${sessionStarter} = ${sessions.createdByUserId}`,
        liveMember(db, workspaceId, sessions.createdByUserId),
      ),
    );
  if (session === undefined || session.userId === null) return null;
  const { userId } = session;
  const spec = specSourceSchema.safeParse(session.spec);
  return spec.success &&
    ownAccountMode(permissionModeOf(spec.data)) &&
    (await attemptAskedOnlyBy(db, { workspaceId, userId }, sessionId, ran))
    ? userId
    : null;
}

/**
 * Whether an allow this attempt still acts on for one of the server's tools,
 * kept for the session or carried from a parked turn, was given before
 * `subject` connected the server as it is now: it was not for that account.
 */
export async function allowedBeforeConnecting(
  db: Database,
  of: {
    sessionId: string;
    attemptId: string;
    server: { id: string; name: string };
    subject: string;
  },
): Promise<boolean> {
  const [row] = await db
    .select({ requestId: pendingRequests.requestId })
    .from(pendingRequests)
    .innerJoin(
      workspaceMcpConnections,
      and(
        eq(workspaceMcpConnections.serverId, of.server.id),
        eq(workspaceMcpConnections.subject, of.subject),
      ),
    )
    .leftJoin(
      permissionGrants,
      eq(permissionGrants.requestId, pendingRequests.requestId),
    )
    .where(
      and(
        eq(pendingRequests.sessionId, of.sessionId),
        sql`starts_with(${pendingRequests.tool}, ${`mcp__${of.server.name}__`})`,
        sql`${pendingRequests.answer} ->> 'decision' = 'allow'`,
        lte(pendingRequests.answeredAt, workspaceMcpConnections.connectedAt),
        or(
          eq(permissionGrants.attemptId, of.attemptId),
          and(
            eq(pendingRequests.attemptId, of.attemptId),
            isNotNull(pendingRequests.sessionAllowSubject),
          ),
        ),
      ),
    )
    .limit(1);
  return row !== undefined;
}

export type SessionPlaceNow = Pick<
  SessionPlaceParticipation,
  "channelsAnsweredNow" | "readByMembersOnly"
>;

/**
 * Where the calls of the session's next turn are made and whether they may use
 * its holder's own account, for the tools it is listed: judged as a call in
 * that turn is (`sessionMcpAudience`, `ownAccountHolder`), with the turns the
 * attempt that takes it has run (`attemptId`, none for a new one). Of a
 * channel's guests it goes by what was last heard, asking Slack nothing; not
 * known is a guest, as for a call.
 */
export const nextMcpTurn = (
  db: Database,
  participation: SessionPlaceNow,
  session: McpTurnSession,
  attemptId?: string,
): SessionMcpTurn =>
  mcpTurn(db, participation, session, attemptId, async () =>
    turnsWithNext(
      db,
      session.id,
      attemptId === undefined
        ? { own: [], counted: [] }
        : await attemptTurnsOf(db, { sessionId: session.id, attemptId }),
    ),
  );

/** The same of the turn the attempt runs now. */
export const runningMcpTurn = (
  db: Database,
  participation: SessionPlaceNow,
  session: McpTurnSession,
  attemptId: string,
): SessionMcpTurn =>
  mcpTurn(db, participation, session, attemptId, () =>
    attemptTurnsOf(db, { sessionId: session.id, attemptId }),
  );

/**
 * The same of a turn that would ask anew for what turn `sequence` asked for,
 * on an attempt of its own: whose account that work may use once it goes on.
 */
export const askedAgainMcpTurn = (
  db: Database,
  participation: SessionPlaceNow,
  session: McpTurnSession,
  sequence: number,
): SessionMcpTurn =>
  mcpTurn(db, participation, session, undefined, async () => {
    const counted = await turnRequestersOf(db, {
      sessionId: session.id,
      sequence,
      prepended: null,
    });
    return {
      own: counted.filter((turn) => turn.sequence === sequence),
      counted,
    };
  });

type McpTurnSession = {
  id: string;
  parentConversationId: string | null;
  createdByUserId: string | null;
};

function mcpTurn(
  db: Database,
  participation: SessionPlaceNow,
  session: McpTurnSession,
  attemptId: string | undefined,
  next: () => Promise<AttemptTurns | null>,
): SessionMcpTurn {
  const sessionId = session.id;
  return {
    holderId: session.createdByUserId,
    async placeOf(agent) {
      const turns = await next();
      const sequence = turns?.own.at(-1)?.sequence;
      const cause =
        sequence === undefined
          ? null
          : await causeOfTurn(db, { sessionId, turn: { sequence } });
      const answered = await participation.channelsAnsweredNow(db, {
        sessionId,
        agentId: agent.agentId,
        parentConversationId: session.parentConversationId,
      });
      const audience = await sessionMcpAudience(db, answered, {
        sessionId,
        agentId: agent.agentId,
        routine: cause?.kind === "routine",
        cause,
        askedInside: async () =>
          turns !== null &&
          (await attemptAskedInside(db, agent, sessionId, turns)),
      });
      return mcpAccountPlaceOf(audience, async (channel) =>
        (await participation.readByMembersOnly(db, channel))
          ? "absent"
          : "unknown",
      );
    },
    async ownAccountOn(agent, servers) {
      const turns = await next();
      const holder =
        turns === null
          ? null
          : await ownAccountHolder(db, agent.workspaceId, sessionId, turns);
      if (holder === null) return [];
      const inThread = await serversAllowedInThread(db, sessionId);
      const allowed = servers.filter(({ id }) => inThread?.has(id) ?? true);
      if (attemptId === undefined) return allowed.map(({ id }) => id);
      const subject = userSubjectOf(holder);
      const fits: string[] = [];
      for (const server of allowed) {
        const at = { sessionId, attemptId, server, subject };
        if (!(await allowedBeforeConnecting(db, at))) fits.push(server.id);
      }
      return fits;
    },
  };
}

export const userSubjectOf = (userId: string) =>
  workspaceMcpSubjectRef({ kind: "user", userId: userId as UserId });
