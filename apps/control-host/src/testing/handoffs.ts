// Test fixtures only: two agents of one workspace, a person who may use both,
// and the pass that carries work from one to the other as the api runs it.
import { randomUUID } from "node:crypto";
import type {
  HandoffId,
  RequesterAuth,
  SessionId,
  TurnStatus,
  WebSessionId,
} from "@werft-ai/contracts";
import {
  agentHandoffs,
  agentReleases,
  agents,
  agentUsage,
  attempts,
  conversations,
  createPostgresAgentStore,
  createPostgresConversationHiding,
  createPostgresHandoffStore,
  createPostgresSessionControl,
  createPostgresSessionReader,
  createPostgresSessionThreadStore,
  createPostgresSessionUnitOfWork,
  type Database,
  events,
  handoffMessages,
  hiddenSessions,
  memberTeamMembers,
  memberTeams,
  reconcileExpiredLeases,
  sessionEndings,
  threadPersonalSessions,
  turns,
} from "@werft-ai/db";
import { joinFixtureTeam } from "@werft-ai/db/testing/fixture-team";
import { testWorkerGateway } from "@werft-ai/db/testing/gateway";
import { idOf, person } from "@werft-ai/db/testing/people";
import { databasePolicy } from "@werft-ai/db/testing/policy";
import { claimLaunch } from "@werft-ai/db/testing/sessions";
import {
  type Caller,
  createAgentService,
  createSessionService,
  createWerftMcpServer,
  type NewHandoff,
  type SessionPlaceObserver,
  type SessionService,
} from "@werft-ai/platform";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { wireHandoffs } from "../wiring/handoffs.ts";
import { TEST_RUNTIMES, testCatalog } from "./catalog.ts";
import { sessionReleases, workspaceRelease } from "./releases.ts";

const catalog = testCatalog();

export type HandoffWorld = {
  workspaceId: string;
  giver: { agentId: string; releaseId: string };
  receiver: { agentId: string; releaseId: string };
  asker: Caller;
  /** The asker's session with the giver, its first turn running. */
  giverSessionId: SessionId;
  sessions: SessionService;
};

async function agentIn(db: Database, workspaceId: string) {
  const { releaseId } = await workspaceRelease(db, { workspaceId });
  const [release] = await db
    .select({ agentId: agentReleases.agentId })
    .from(agentReleases)
    .where(eq(agentReleases.id, releaseId));
  if (release === undefined) throw new Error("the release is not there");
  return { agentId: release.agentId, releaseId };
}

export function handoffSessions(
  db: Database,
  {
    storageLimitBytes = 1e15,
    authorization = databasePolicy(db),
    catalog: on = catalog,
  } = {},
): SessionService {
  return createSessionService({
    place: { observe: async () => {} },
    limits: {
      storageLimitBytes,
      sessionCostLimitUsd: 1_000,
      sessionTokenLimit: null,
    },
    authorization,
    inputs: createPostgresSessionUnitOfWork(db),
    controls: createPostgresSessionControl(db),
    reader: createPostgresSessionReader(db),
    catalog: on,
    releases: sessionReleases(db, on),
    threads: createPostgresSessionThreadStore(db),
  });
}

export async function handoffWorld(db: Database): Promise<HandoffWorld> {
  const workspaceId = randomUUID();
  const giver = await agentIn(db, workspaceId);
  const receiver = await agentIn(db, workspaceId);
  const caller = await person(db, workspaceId, "member");
  if (caller.actor === undefined) throw new Error("the asker has no actor");
  // Signed in on the web, so what they ask is a person's own.
  const webSessionId = randomUUID() as WebSessionId;
  const asker = { ...caller, actor: { ...caller.actor, webSessionId } };
  await joinFixtureTeam(db, workspaceId, idOf(asker));
  const sessions = handoffSessions(db);
  const { session_id } = await sessions.createSession(asker, {
    idempotencyKey: randomUUID(),
    body: { agent_id: giver.agentId, message: "Get the numbers and a plan." },
  });
  return {
    workspaceId,
    giver,
    receiver,
    asker,
    giverSessionId: session_id as SessionId,
    sessions,
  };
}

/** Leaves the receiver to a team the asker is not in. */
export async function makeReceiverPrivate(
  db: Database,
  {
    workspaceId,
    receiver,
  }: { workspaceId: string; receiver: { agentId: string } },
): Promise<void> {
  const teamId = randomUUID();
  await db
    .insert(agentUsage)
    .values({ agentId: receiver.agentId, workspaceId, scope: "private" });
  await db
    .insert(memberTeams)
    .values({ id: teamId, workspaceId, name: `of ${receiver.agentId}` });
  await db.insert(memberTeamMembers).values({
    id: randomUUID(),
    workspaceId,
    teamId,
    userId: idOf(await person(db, workspaceId, "member")),
    role: "manager",
  });
  await db
    .update(agents)
    .set({ managingTeamId: teamId })
    .where(eq(agents.id, receiver.agentId));
}

/**
 * What `caller`, an owner who is in every channel or the person of a 1:1,
 * makes of the conversation that the session or topic `id` is of.
 */
export function hidingBy(db: Database, workspaceId: string, caller: Caller) {
  const store = createPostgresConversationHiding(db, "disabled");
  const userId = idOf(caller);
  const act = async () => ({
    workspaceId,
    userId,
    viewer: {
      userId,
      apiKeyId: null,
      agentIds: (
        await db
          .select({ id: agents.id })
          .from(agents)
          .where(eq(agents.workspaceId, workspaceId))
      ).map(({ id }) => id),
      privateChannels: (
        await db
          .select({ id: conversations.id })
          .from(conversations)
          .where(
            and(
              eq(conversations.workspaceId, workspaceId),
              eq(conversations.kind, "channel"),
            ),
          )
      ).map(({ id }) => id),
    },
    principal: caller,
    receiptId: randomUUID(),
    reasonWritten: false,
  });
  return {
    /** The sessions they are shown before they hide it. */
    async shown(id: string): Promise<string[]> {
      const ref = { by: "id", id } as const;
      const found = await store.preview({ ...(await act()), ref });
      if (found.outcome !== "found") throw new Error(found.outcome);
      return (found.conversation?.sessions ?? []).map((session) => session.id);
    },
    async hide(id: string): Promise<string> {
      const ref = { by: "id", id } as const;
      const hidden = await store.hide({ ...(await act()), ref });
      if (hidden.outcome !== "hidden") throw new Error(hidden.outcome);
      return hidden.hiddenId;
    },
    async restore(hiddenId: string): Promise<void> {
      const { outcome } = await store.restore({ ...(await act()), hiddenId });
      if (outcome !== "done") throw new Error(outcome);
    },
  };
}

/** Whether an owner hid the session. */
export async function hiddenNow(
  db: Database,
  sessionId: string,
): Promise<boolean> {
  return (
    (await db.$count(hiddenSessions, eq(hiddenSessions.sessionId, sessionId))) >
    0
  );
}

/** Has them in the team that keeps the agent, and so inside it. */
export async function joinTeamOf(
  db: Database,
  { workspaceId }: { workspaceId: string },
  agentId: string,
  caller: Caller,
): Promise<void> {
  const [agent] = await db
    .select({ teamId: agents.managingTeamId })
    .from(agents)
    .where(eq(agents.id, agentId));
  if (agent?.teamId == null) throw new Error("the agent has no team");
  await db.insert(memberTeamMembers).values({
    id: randomUUID(),
    workspaceId,
    role: "manager",
    teamId: agent.teamId,
    userId: idOf(caller),
  });
}

/** One more agent the asker may use. */
export const anotherAgent = agentIn;

const rethrow = (_: unknown, error: unknown) => {
  throw error;
};
export const storeOf = (db: Database) =>
  createPostgresHandoffStore(db, rethrow, rethrow);

/** How long a question waits for its answer here. */
export const ANSWER_TTL_MS = 60 * 60_000;

/** Has the pass look at once at what it could do nothing for just now. */
export const lookAgain = (db: Database) =>
  db.update(agentHandoffs).set({ lookAgainAt: null });

export const passOf = (
  db: Database,
  sessions: Pick<SessionService, "createSession" | "appendMessage">,
  warnings: unknown[] = [],
  place?: SessionPlaceObserver,
) => wired(db, sessions, warnings, place).pass;

const wired = (
  db: Database,
  sessions: Pick<SessionService, "createSession" | "appendMessage">,
  warnings: unknown[] = [],
  place: SessionPlaceObserver = { observe: async () => {} },
) =>
  wireHandoffs(db, {
    sessions,
    controls: createPostgresSessionControl(db),
    agents: createAgentService({
      authorization: databasePolicy(db),
      store: createPostgresAgentStore(db),
      catalog,
      runtimes: TEST_RUNTIMES,
    }),
    place,
    authorization: databasePolicy(db),
    answerTtlMs: async () => ANSWER_TTL_MS,
    logger: {
      info: () => {},
      warn: (message, fields) => warnings.push({ message, ...fields }),
    },
  });

/** Calls a tool as the turn the session runs; the first text it answers. */
export async function callTool(
  db: Database,
  world: Pick<HandoffWorld, "sessions"> & { place?: SessionPlaceObserver },
  sessionId: SessionId,
  name: string,
  args: Record<string, unknown> = {},
  warnings: unknown[] = [],
): Promise<{ text: string; isError: boolean }> {
  const attemptId = await runLastTurn(db, sessionId);
  const answer = await serverOf(db, world, warnings)(
    { sessionId, attemptId },
    {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    },
    randomUUID(),
  );
  const result = answer?.result as
    | { content: { text: string }[]; isError?: boolean }
    | undefined;
  if (result === undefined) throw new Error(answer?.error?.message);
  return {
    text: result.content[0]?.text ?? "",
    isError: result.isError === true,
  };
}

/** The names of the tools the session is shown. */
export const toolsOf = async (
  ...of: Parameters<typeof listedTools>
): Promise<string[]> => (await listedTools(...of)).map(({ name }) => name);

/** The tools as the session's engine is told of them. */
export async function listedTools(
  db: Database,
  world: Pick<HandoffWorld, "sessions">,
  sessionId: SessionId,
): Promise<{ name: string; _meta?: Record<string, unknown> }[]> {
  const answer = await serverOf(db, world)(
    { sessionId, attemptId: randomUUID() },
    { jsonrpc: "2.0", id: 1, method: "tools/list" },
    randomUUID(),
  );
  const { tools } = answer?.result as {
    tools: { name: string; _meta?: Record<string, unknown> }[];
  };
  return tools;
}

/** What the server tells the session's agent as its engine starts. */
export async function toldAtStart(
  db: Database,
  world: Pick<HandoffWorld, "sessions">,
  sessionId: SessionId,
): Promise<string> {
  const answer = await serverOf(db, world)(
    { sessionId, attemptId: randomUUID() },
    { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
    randomUUID(),
  );
  return (answer?.result as { instructions: string }).instructions;
}

/** Attaches a session of the asker's with the giver to a thread, as theirs alone. */
export const attachToThread = (
  db: Database,
  { workspaceId, giver, asker }: HandoffWorld,
  sessionId: SessionId,
  at: { installationId: string; channelId: string; threadTs: string },
) =>
  db.insert(threadPersonalSessions).values({
    ...at,
    sessionId,
    workspaceId,
    agentId: giver.agentId,
    requesterUserId: idOf(asker),
    postMode: "allow",
  });

const serverOf = (
  db: Database,
  world: Pick<HandoffWorld, "sessions"> & { place?: SessionPlaceObserver },
  warnings: unknown[] = [],
) => {
  const { tools, assistantTools } = wired(
    db,
    world.sessions,
    warnings,
    world.place,
  );
  return createWerftMcpServer({
    parts: [tools, assistantTools],
    version: "test",
    onInternalError: (error) => {
      throw error;
    },
  });
};

/** The credential the giver's turn is stored with. */
export async function authOfTurn(
  db: Database,
  sessionId: SessionId,
): Promise<RequesterAuth | null> {
  const [turn] = await db
    .select({ auth: turns.requesterAuth })
    .from(turns)
    .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, 1)));
  return (turn?.auth ?? null) as RequesterAuth | null;
}

/** Work the giver's first turn hands the receiver. */
export async function handIn(
  db: Database,
  world: HandoffWorld,
  overrides: Partial<NewHandoff> = {},
): Promise<HandoffId> {
  const handed = await storeOf(db).hand({
    workspaceId: world.workspaceId,
    giverAgentId: world.giver.agentId,
    receiverAgentId: world.receiver.agentId,
    giver: {
      at: "session",
      sessionId: world.giverSessionId,
      turnSequence: 1,
    },
    asker: {
      userId: idOf(world.asker),
      auth: await authOfTurn(db, world.giverSessionId),
    },
    personWroteAt: new Date(0),
    toldChannels: null,
    title: "The numbers of the third quarter",
    request: { text: "Add up the third quarter's sales.", key: randomUUID() },
    ...overrides,
  });
  if (handed.outcome !== "handed") throw new Error(handed.outcome);
  return handed.id;
}

export async function handoffRow(db: Database, id: HandoffId) {
  const [row] = await db
    .select()
    .from(agentHandoffs)
    .where(eq(agentHandoffs.id, id));
  if (row === undefined) throw new Error("the handoff is not there");
  return row;
}

/** What the two wrote each other, in order. */
export const talkOf = (db: Database, id: HandoffId) =>
  db
    .select()
    .from(handoffMessages)
    .where(eq(handoffMessages.handoffId, id))
    .orderBy(asc(handoffMessages.sequence));

export async function receiverSessionOf(
  db: Database,
  id: HandoffId,
): Promise<SessionId> {
  const { receiverSessionId } = await handoffRow(db, id);
  if (receiverSessionId === null) throw new Error("no session was opened");
  return receiverSessionId;
}

/** Has an attempt run the session's last turn; the attempt's id. */
/** Has a worker take the session's last turn; the attempt that has it. */
export async function runLastTurn(
  db: Database,
  sessionId: SessionId,
): Promise<string> {
  const [last] = await db
    .select({ id: turns.id, status: turns.status, attemptId: turns.attemptId })
    .from(turns)
    .where(eq(turns.sessionId, sessionId))
    .orderBy(desc(turns.sequence))
    .limit(1);
  const attemptId = last?.attemptId ?? `attempt-${randomUUID()}`;
  if (last?.status === "queued") {
    await db
      .update(turns)
      .set({ status: "running", attemptId, startedAt: new Date() })
      .where(eq(turns.id, last.id));
  }
  return attemptId;
}

/**
 * Ends the session's last turn as its worker leaves it: it said something,
 * called a tool and, given `result`, answered. The words are in the events;
 * the turn's own result says only how the engine stopped.
 */
export async function endLastTurn(
  db: Database,
  sessionId: SessionId,
  status: TurnStatus,
  { result = null as string | null, reason = null as string | null } = {},
) {
  const attemptId = await runLastTurn(db, sessionId);
  const [last] = await db
    .update(turns)
    .set({
      status,
      attemptId,
      terminalReason: reason,
      resultJson: { result: { subtype: "success", is_error: false } },
      endedAt: new Date(),
    })
    .where(
      eq(
        turns.id,
        db
          .select({ id: turns.id })
          .from(turns)
          .where(eq(turns.sessionId, sessionId))
          .orderBy(desc(turns.sequence))
          .limit(1),
      ),
    )
    .returning({ id: turns.id });
  if (last === undefined) throw new Error("the session has no turn");
  const said = [
    {
      type: "assistant",
      payload: { type: "assistant", text: "Let me look." },
    },
    {
      type: "tool_use",
      payload: {
        type: "tool_use",
        tool_call: { id: "call-1", name: "Read", input: {} },
      },
    },
    ...(result === null
      ? []
      : [{ type: "assistant", payload: { type: "assistant", text: result } }]),
  ];
  await db.insert(events).values(
    said.map((event, at) => ({
      ...event,
      sessionId,
      turnId: last.id,
      attemptId,
      sourceSequence: at + 1,
    })),
  );
  return last.id;
}

/** Its worker, once claimed, lost its lease `minutes` ago and is not seen gone. */
export async function silentFor(
  db: Database,
  sessionId: SessionId,
  minutes: number,
): Promise<void> {
  const own = eq(attempts.sessionId, sessionId);
  await db
    .update(attempts)
    .set({ leaseExpiresAt: sql`now() - interval '1 second'` })
    .where(own);
  await reconcileExpiredLeases(db, {});
  await db
    .update(attempts)
    .set({ endedAt: sql`now() - ${minutes} * interval '1 minute'` })
    .where(own);
}

/** Its worker went midway, in a call of `tool` that nobody could confirm. */
export async function cutOffIn(
  db: Database,
  sessionId: SessionId,
  tool: string,
): Promise<void> {
  const turnId = await endLastTurn(db, sessionId, "failed", {
    reason: "worker_gone",
  });
  const now = new Date();
  await db.insert(sessionEndings).values({
    receiptId: randomUUID(),
    sessionId,
    turnId,
    openPushIds: [],
    work: [{ kind: "tool", server: "tracker", tool, outcome: "unknown" }],
    goneAt: now,
    savedAt: now,
    continuedAt: now,
  });
}

/** Every value in it, by where it is. */
function leavesOf(value: unknown, at = ""): Map<string, string> {
  if (typeof value !== "object" || value === null || value instanceof Date) {
    return new Map([[at, String(value)]]);
  }
  return new Map(
    Object.entries(value).flatMap(([key, inner]) => [
      ...leavesOf(inner, `${at}/${key}`),
    ]),
  );
}

/** All that the session's worker is given to start its first turn with. */
export async function givenToWorker(db: Database, sessionId: string) {
  const gateway = testWorkerGateway(db, testCatalog());
  const { claimed, worker } = await claimLaunch(db, gateway, sessionId);
  const next = await gateway.nextInput(worker.principal, worker.scope);
  return leavesOf({ claimed, next });
}

/** Where two of those differ, beside each session's own ids, times and tokens. */
export const differing = (
  one: ReadonlyMap<string, string>,
  other: ReadonlyMap<string, string>,
): string[] =>
  [...new Set([...one.keys(), ...other.keys()])].filter(
    (path) =>
      one.get(path) !== other.get(path) &&
      !/\/((session|attempt|input)_id|\w+_at|lease_remaining_ms|token|session_credential|object_prefix)$/.test(
        path,
      ),
  );
