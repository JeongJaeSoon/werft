import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  createSessionResponseSchema,
  getSessionResponseSchema,
  listCarriedTurnsResponseSchema,
  type SessionId,
  sessionShareAccessSchema,
  sessionShareSchema,
  TIME_ZONE_HEADER,
} from "@werft-ai/contracts";
import {
  agents,
  agentUsage,
  createPostgresConversationStore,
  createPostgresSessionReader,
  createPostgresSessionShareStore,
  createPostgresSessionStops,
  type Database,
  deletedSources,
  events,
  LOST_VERSION,
  memberTeamMembers,
  memberTeams,
  memoryFolders,
  sessionCarriedTurns,
  sessionEventArchives,
  sessionShares,
  sessions,
  turns,
} from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import { joinFixtureTeam } from "@werft-ai/db/testing/fixture-team";
import { testWorkerGateway } from "@werft-ai/db/testing/gateway";
import { deletedBy } from "@werft-ai/db/testing/hiding";
import { idOf, joinTeam, newTeam, person } from "@werft-ai/db/testing/people";
import { databasePolicy } from "@werft-ai/db/testing/policy";
import { seedSessionCleanup } from "@werft-ai/db/testing/session-cleanups";
import { claimLaunch } from "@werft-ai/db/testing/sessions";
import {
  type Caller,
  createSessionShareService,
  createSessionStop,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { errorOf } from "../../../testing/api-error.ts";
import { testCatalog } from "../../../testing/catalog.ts";
import {
  endLastTurn,
  type HandoffWorld,
  handoffSessions,
  handoffWorld,
  hiddenNow,
  hidingBy,
} from "../../../testing/handoffs.ts";
import { fakeWebSessions } from "../../../testing/web-session.ts";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { registerSessionShareRoutes } from "../access-control/session-shares.ts";
import { registerSessionRoutes } from "./sessions.ts";

const createApiApp = recordRouteErrors("routes/sessions/session-carry.test.ts");

// What was said in a session goes on in a new one of whoever may read it.

const ASKED = "Get the numbers and a plan.";
const ANSWER = "Forty-two, and here is the plan.";
const SAID = {
  asked: ASKED,
  answered: `Let me look.\n\n${ANSWER}`,
  withheld: false,
};

let client: PGlite;
let db: Database;
let world: HandoffWorld;
let source: SessionId;
let app: ReturnType<typeof createApiApp>;
let web: ReturnType<typeof fakeWebSessions>;
/** Outside the agent's team; anyone in the workspace may use the agent. */
let outsider: Caller;

const shares = () =>
  createSessionShareService({
    authorization: databasePolicy(db),
    store: createPostgresSessionShareStore(db),
  });

const appOver = (service: ReturnType<typeof handoffSessions>) =>
  createApiApp({
    identity: web.identity,
    registerRoutes: (router) => {
      registerSessionRoutes(router, service);
      registerSessionShareRoutes(router, shares(), service);
    },
  });

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(async () => {
  await client?.close();
});

beforeEach(async () => {
  world = await handoffWorld(db);
  source = world.giverSessionId;
  web = fakeWebSessions(world.workspaceId);
  app = appOver(handoffSessions(db));
  outsider = await person(db, world.workspaceId, "member");
  await endLastTurn(db, source, "completed", { result: ANSWER });
  await shares().setShare(world.asker, source, {
    scope: "people",
    user_ids: [idOf(outsider)] as never,
  });
}, 60_000);

function send(
  who: Caller,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
) {
  return app.request(path, {
    method,
    headers: {
      "Content-Type": "application/json",
      Cookie: web.cookieFor("member", { userId: idOf(who) }),
      [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

const carry = (
  who: Caller,
  {
    from = source as string,
    key = randomUUID() as string,
    ...body
  }: Record<string, unknown> = {},
) =>
  send(
    who,
    "POST",
    `/v1/sessions/${from}/carry`,
    { message: "Go on from here.", ...body },
    { "Idempotency-Key": String(key) },
  );

async function carriedOn(response: Response): Promise<SessionId> {
  const text = await response.text();
  expect(response.status, text).toBe(201);
  return createSessionResponseSchema.parse(JSON.parse(text))
    .session_id as SessionId;
}

/** What carrying the session on would take along. */
const wouldTake = (who: Caller, id: string) => carriedTurns(who, id, "carry");

/** How it was refused: the status and the reason, else the code. */
async function refusal(response: Response) {
  const error = await errorOf(response);
  const details = error.details as { reason_code?: string } | null | undefined;
  return [response.status, details?.reason_code ?? error.code];
}

async function detail(who: Caller, id: string) {
  const response = await send(who, "GET", `/v1/sessions/${id}`);
  const text = await response.text();
  expect(response.status, text).toBe(200);
  return getSessionResponseSchema.parse(JSON.parse(text));
}

async function carriedTurns(who: Caller, id: string, path = "carried-turns") {
  const response = await send(who, "GET", `/v1/sessions/${id}/${path}`);
  const text = await response.text();
  expect(response.status, text).toBe(200);
  return listCarriedTurnsResponseSchema.parse(JSON.parse(text)).items;
}

const ask = (id: SessionId, message: string) =>
  handoffSessions(db).appendMessage(world.asker, id, {
    idempotencyKey: randomUUID(),
    body: { message, mode: "enqueue" },
  });

/** The file storage lost the file every event of a session so far is in. */
async function lose(id: SessionId) {
  const moved = await db
    .delete(events)
    .where(eq(events.sessionId, id))
    .returning();
  const ids = moved.map((event) => Number(event.id));
  const last = new Date(
    Math.max(...moved.map(({ createdAt }) => createdAt.getTime())),
  );
  await db.insert(sessionEventArchives).values({
    sessionId: id,
    fromId: Math.min(...ids),
    throughId: Math.max(...ids),
    objectKey: "gone",
    versionId: LOST_VERSION,
    sha256: "0".repeat(64),
    eventCount: ids.length,
    bytes: 1,
    lastCreatedAt: last,
    lastOccurredAt: last,
  });
}

/** One more thing asked of a session, and what the agent said to it. */
async function saidIn(id: SessionId, asked: string, result: string) {
  await ask(id, asked);
  return endLastTurn(db, id, "completed", { result });
}

const restart = (id: SessionId) =>
  createSessionStop({
    authorization: databasePolicy(db),
    stops: createPostgresSessionStops(db),
    interrupts: {
      interrupt: async () => {
        throw new Error("nothing runs here");
      },
    },
  }).restart(world.asker, id, { idempotencyKey: randomUUID() });

const set = (values: Partial<typeof sessions.$inferInsert>) =>
  db.update(sessions).set(values).where(eq(sessions.id, source));

const teamOf = async () => {
  const [agent] = await db
    .select({ team: agents.managingTeamId })
    .from(agents)
    .where(eq(agents.id, world.giver.agentId));
  if (agent?.team == null) throw new Error("the agent has no team");
  return agent.team;
};

describe("what goes along", () => {
  test.each(["starter", "outsider"] as const)(
    "the %s's new session is theirs alone, with what was said",
    async (who) => {
      const by = who === "starter" ? world.asker : outsider;
      const told = await wouldTake(by, source);
      const id = await carriedOn(await carry(by));
      const items = await carriedTurns(by, id);
      expect(items).toMatchObject([SAID]);
      expect(told).toEqual(items);
      const made = await detail(by, id);
      expect(made.agent?.id).toBe(world.giver.agentId as never);
      expect(made.carried_from).toEqual({
        session_id: source,
        title: (await detail(by, source)).title,
        readable: true,
      });
      const share = await send(by, "GET", `/v1/sessions/${id}/share`);
      expect(sessionShareSchema.parse(await share.json()).scope).toBe(
        "private",
      );
      const other = who === "starter" ? outsider : world.asker;
      for (const path of ["", "/carried-turns", "/carry"]) {
        const seen = await send(other, "GET", `/v1/sessions/${id}${path}`);
        expect(seen.status).toBe(404);
      }
    },
  );

  test("its first message is on the zone the browser sent", async () => {
    const id = await carriedOn(
      await send(
        world.asker,
        "POST",
        `/v1/sessions/${source}/carry`,
        { message: "What is due today?" },
        { "Idempotency-Key": randomUUID(), [TIME_ZONE_HEADER]: "Asia/Tokyo" },
      ),
    );
    expect(
      await db
        .select({ timeZone: turns.timeZone })
        .from(turns)
        .where(eq(turns.sessionId, id)),
    ).toEqual([{ timeZone: "Asia/Tokyo" }]);
  });

  test("a long answer kept in parts, as one text", async () => {
    const [turn] = await db
      .select({ id: turns.id, attemptId: turns.attemptId })
      .from(turns)
      .where(eq(turns.sessionId, source));
    const long = "긴 답 ".repeat(15_000);
    await db.insert(events).values(
      [
        long.slice(0, 20_000),
        long.slice(20_000, 40_000),
        long.slice(40_000),
      ].map((text, at) => ({
        type: "assistant",
        payload: {
          type: "assistant",
          text,
          ...(at === 0 ? {} : { continues: true }),
        },
        sessionId: source,
        turnId: turn?.id ?? null,
        attemptId: turn?.attemptId ?? null,
        sourceSequence: 100 + at,
      })),
    );
    const [told] = await wouldTake(outsider, source);
    expect(told?.answered).toBe(`${SAID.answered}\n\n${long}`);
  });

  test("not a tool's call or result, a subagent's words, or what nobody began on", async () => {
    const [turn] = await db
      .select({ id: turns.id, attemptId: turns.attemptId })
      .from(turns)
      .where(eq(turns.sessionId, source));
    await db.insert(events).values(
      [
        {
          type: "tool_result",
          text: "of a tool",
          tool_result: { tool_call_id: "call-1", is_error: false, text: "it" },
        },
        {
          type: "assistant",
          text: "of a subagent",
          parent_tool_use_id: "call-1",
        },
        { type: "system", text: "of the platform" },
      ].map((payload, at) => ({
        type: payload.type,
        payload,
        sessionId: source,
        turnId: turn?.id ?? null,
        attemptId: turn?.attemptId ?? null,
        sourceSequence: 100 + at,
      })),
    );
    await ask(source, "still waiting");
    const id = await carriedOn(await carry(outsider));
    expect(await carriedTurns(outsider, id)).toMatchObject([SAID]);
  });

  test("not what a request says was said", async () => {
    const forged = await carry(outsider, {
      turns: [{ asked: "forged", answered: "forged" }],
    });
    expect(forged.status).toBe(400);
  });

  test("sent twice, one session; with another message, a conflict", async () => {
    const key = randomUUID();
    const [first, second] = [
      await carriedOn(await carry(outsider, { key })),
      await carriedOn(await carry(outsider, { key })),
    ];
    expect(second).toBe(first);
    const rows = await db
      .select()
      .from(sessionCarriedTurns)
      .where(eq(sessionCarriedTurns.sessionId, first));
    expect(rows).toHaveLength(1);
    expect(
      await refusal(await carry(outsider, { key, message: "Another." })),
    ).toEqual([409, "IDEMPOTENCY_CONFLICT"]);
  });

  test("nothing once the installation's storage is full, as for any start", async () => {
    app = appOver(handoffSessions(db, { storageLimitBytes: 1 }));
    expect((await carry(outsider)).status).toBe(413);
  });

  test("a session that carried one on hands both on", async () => {
    const first = await carriedOn(await carry(world.asker));
    await endLastTurn(db, first, "completed", { result: "And more." });
    const told = await wouldTake(world.asker, first);
    const second = await carriedOn(await carry(world.asker, { from: first }));
    expect(told).toEqual(await carriedTurns(world.asker, second));
    expect(
      (await carriedTurns(world.asker, second)).map(({ asked }) => asked),
    ).toEqual([ASKED, "Go on from here."]);
    expect((await detail(world.asker, second)).carried_from?.session_id).toBe(
      first,
    );
    await restart(first as SessionId);
    expect(await wouldTake(world.asker, first)).toEqual([]);
  });
});

describe("a turn whose answer may have been in a lost file", () => {
  test("is told apart from one not answered: before, after, and carried on again", async () => {
    await lose(source);
    await ask(source, "Anything else?");
    const last = await endLastTurn(db, source, "completed");
    await db.delete(events).where(eq(events.turnId, last));

    const told = await wouldTake(outsider, source);
    const id = await carriedOn(await carry(outsider));
    for (const items of [told, await carriedTurns(outsider, id)]) {
      expect(
        items.map((item) => [item.asked, item.answered, item.answer_lost]),
      ).toEqual([
        [ASKED, null, true],
        ["Anything else?", null, undefined],
      ]);
    }

    const gateway = testWorkerGateway(db, testCatalog());
    const { worker } = await claimLaunch(db, gateway, id);
    const { input } = await gateway.nextInput(worker.principal, worker.scope);
    const lines = (input?.message ?? "")
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line) as { from: string; text: string });
    expect(lines.map(({ from }) => from)).toEqual([
      "person",
      "platform",
      "person",
    ]);
    expect(lines[1]?.text).toContain("lost records");

    const again = await wouldTake(outsider, id);
    expect(again[0]).toMatchObject({ asked: ASKED, answer_lost: true });
  });
});

describe("a session started over", () => {
  test("hands on what was said since, and nothing said before or cancelled by it", async () => {
    await ask(source, "cancelled by the restart");
    await restart(source);
    expect((await detail(outsider, source)).carry_on).toEqual({
      private_refused: "nothing_said",
      team_refused: "nothing_said",
    });
    expect(await refusal(await carry(outsider))).toEqual([409, "nothing_said"]);
    expect(await wouldTake(outsider, source)).toEqual([]);
    await saidIn(source, "Start with the plan.", "The plan first.");
    const told = await wouldTake(outsider, source);
    const id = await carriedOn(await carry(outsider));
    expect(told).toEqual(await carriedTurns(outsider, id));
    expect(told).toMatchObject([
      {
        asked: "Start with the plan.",
        answered: "Let me look.\n\nThe plan first.",
      },
    ]);
  });
});

describe("a session that is not carried on, whoever asks", () => {
  const now = new Date();
  test.each([
    [
      "terminated",
      { adminStop: { at: now.toISOString(), reason: "stopped" } as never },
      403,
      "terminated",
    ],
    [
      "execution_revoked",
      { executionRevokedAt: now, executionRevokedReason: "revoked" },
      403,
      "FORBIDDEN",
    ],
    ["source_deleted", { sourceDeletedAt: now }, 409, "SOURCE_DELETED"],
    [
      "awaiting_takeover",
      { takeoverRequiredAt: now },
      403,
      "requester_inactive",
    ],
    ["preview", { preview: true }, 403, "preview"],
  ] as const)("%s", async (reason, values, status, said) => {
    await set(values);
    for (const who of [world.asker, outsider]) {
      expect(await refusal(await carry(who))).toEqual([status, said]);
      expect((await detail(who, source)).carry_on?.private_refused).toBe(
        reason,
      );
    }
    expect(await db.select().from(sessionCarriedTurns)).not.toContainEqual(
      expect.objectContaining({ fromSessionId: source }),
    );
  });

  test("a private channel's, by those in the channel", async () => {
    const { id } = await createPostgresConversationStore(
      db,
    ).findOrCreateConversation({
      kind: "channel",
      workspaceId: world.workspaceId,
      agentId: world.giver.agentId,
      teamId: "T0CARRY",
      channelId: "C0PRIVATE",
    });
    await set({ parentConversationId: id });
    await db
      .update(sessionShares)
      .set({ scope: "private_channel" })
      .where(eq(sessionShares.sessionId, source));
    const present = async () => "member" as const;
    app = appOver(
      handoffSessions(db, {
        authorization: databasePolicy(db, {
          channelMembers: {
            isMember: async () => true,
            membership: present,
            cachedMembership: present,
            answerMembership: present,
          },
        }),
      }),
    );
    expect(await refusal(await carry(outsider))).toEqual([
      403,
      "private_channel",
    ]);
    expect((await detail(outsider, source)).carry_on?.private_refused).toBe(
      "private_channel",
    );
  });

  test("[보안] a private channel's, by one outside it whom it is shared with: not there, nor its share", async () => {
    const { id } = await createPostgresConversationStore(
      db,
    ).findOrCreateConversation({
      kind: "channel",
      workspaceId: world.workspaceId,
      agentId: world.giver.agentId,
      teamId: "T0CARRY",
      channelId: "C0PRIVATE",
    });
    await set({ parentConversationId: id });
    expect(await refusal(await carry(outsider))).toEqual([404, "NOT_FOUND"]);
    for (const path of ["", "/share"]) {
      expect(
        await refusal(
          await send(outsider, "GET", `/v1/sessions/${source}${path}`),
        ),
      ).toEqual([404, "NOT_FOUND"]);
    }
  });

  test("handed work", async () => {
    await set({ handedByAgentId: world.receiver.agentId });
    expect(await refusal(await carry(world.asker))).toEqual([
      422,
      "handed_work",
    ]);
    expect(
      (await db.select().from(sessionCarriedTurns)).some(
        ({ fromSessionId }) => fromSessionId === source,
      ),
    ).toBe(false);
  });
});

describe("someone who may not", () => {
  test("no longer sees the session: 404, as one that never was", async () => {
    const made = await carriedOn(await carry(outsider));
    await shares().setShare(world.asker, source, { scope: "private" });
    const gone = await carry(outsider);
    const never = await carry(outsider, { from: randomUUID() });
    expect([gone.status, never.status]).toEqual([404, 404]);
    expect(await errorOf(gone)).toEqual({
      ...(await errorOf(never)),
      request_id: expect.anything(),
    } as never);
    // What went along stays; where from is no longer told.
    expect(await carriedTurns(outsider, made)).toMatchObject([SAID]);
    const seen = await detail(outsider, made);
    expect(seen.carried_from).toEqual({
      session_id: null,
      title: null,
      readable: false,
    });
    expect(JSON.stringify(seen)).not.toContain(source);
  });

  test("cannot use the agent, or finds it stopped or deleted", async () => {
    await db.insert(agentUsage).values({
      agentId: world.giver.agentId,
      workspaceId: world.workspaceId,
      scope: "private",
    });
    expect(await refusal(await carry(outsider))).toEqual([
      403,
      "agent_private",
    ]);
    const agent = (values: Partial<typeof agents.$inferInsert>) =>
      db.update(agents).set(values).where(eq(agents.id, world.giver.agentId));
    await agent({ status: "paused" });
    expect(await refusal(await carry(world.asker))).toEqual([
      409,
      "agent_inactive",
    ]);
    await agent({ status: "archived" });
    expect(await refusal(await carry(world.asker))).toEqual([
      403,
      "agent_deleted",
    ]);
  });
});

test("an owner hides it with what of the team's carries it on, and deletes it with all that does; nobody carries on what is hidden", async () => {
  const alone = await carriedOn(await carry(outsider));
  const between = await carriedOn(await carry(world.asker));
  const team = await carriedOn(
    await carry(world.asker, { from: between, share_scope: "workspace" }),
  );
  await shares().setShare(world.asker, source, { scope: "workspace" });
  const owner = await person(db, world.workspaceId, "owner");
  const hiding = hidingBy(db, world.workspaceId, owner);
  // They are shown no other than those they see.
  expect(await hiding.shown(source)).toEqual([source, team]);
  const hiddenId = await hiding.hide(source);

  const hidden = () =>
    Promise.all([source, alone, between, team].map((id) => hiddenNow(db, id)));
  expect(await hidden()).toEqual([true, false, false, true]);
  expect((await carry(world.asker)).status).toBe(404);
  const later = await carriedOn(await carry(outsider, { from: alone }));
  await hiding.restore(hiddenId);
  expect(await hidden()).toEqual([false, false, false, false]);
  await carriedOn(await carry(world.asker));

  const place = {
    workspaceId: world.workspaceId,
    agentId: world.giver.agentId,
  };
  await deletedBy(db, place, owner, source);
  expect(await hidden()).toEqual([true, true, true, true]);
  expect(await hiddenNow(db, later)).toBe(true);
  expect((await carry(outsider, { from: alone })).status).toBe(404);
});

describe("whoever started it shares it with another team, which they are not in", () => {
  test("after asking what that team and its people could do there", async () => {
    const lead = await person(db, world.workspaceId, "owner");
    const team = await newTeam(db, lead);
    const theirs = await person(db, world.workspaceId, "member");
    await joinTeam(db, lead, team, theirs);
    const ask = (who: Caller) =>
      send(
        who,
        "GET",
        `/v1/sessions/${source}/share/access?team_ids=${team}&user_ids=${idOf(theirs)}`,
      );
    const access = async () =>
      sessionShareAccessSchema.parse(await (await ask(world.asker)).json());
    expect(await access()).toEqual({
      users: [{ user_id: idOf(theirs) as never, access: "continue" }],
      teams: [{ team_id: team, access: "continue" }],
      memory_team_ids: [],
    });
    const managing = await teamOf();
    const [folder] = await db
      .insert(memoryFolders)
      .values({
        workspaceId: world.workspaceId,
        agentId: world.giver.agentId,
        kind: "team",
        key: `team:${managing}`,
        teamId: managing,
      })
      .returning({ id: memoryFolders.id });
    await db
      .update(turns)
      .set({ memoryFolderIds: [folder?.id as string] })
      .where(eq(turns.sessionId, source));
    expect(await access()).toEqual({
      users: [{ user_id: idOf(theirs) as never, access: "view" }],
      teams: [{ team_id: team, access: "view" }],
      memory_team_ids: [managing],
    });
    // Asked by who may share it alone.
    expect((await ask(outsider)).status).toBe(403);
    expect((await ask(theirs)).status).toBe(404);

    const shared = await send(
      world.asker,
      "POST",
      `/v1/sessions/${source}/share`,
      { scope: "team", team_ids: [team] },
    );
    expect(shared.status).toBe(200);
    expect((await detail(theirs, source)).id).toBe(source);
    const more = await send(
      theirs,
      "POST",
      `/v1/sessions/${source}/messages`,
      { message: "More.", mode: "enqueue" },
      { "Idempotency-Key": randomUUID() },
    );
    expect(await refusal(more)).toEqual([403, "share_view_only"]);
    await carriedOn(await carry(theirs));
  });
});

describe("with the team that manages the agent", () => {
  const TEAM = { share_scope: "workspace" };
  const team_refused = async (who: Caller) =>
    (await detail(who, source)).carry_on?.team_refused;

  test("a private session goes on where the team reads it", async () => {
    await shares().setShare(world.asker, source, { scope: "private" });
    const teammate = await person(db, world.workspaceId, "member");
    await joinFixtureTeam(db, world.workspaceId, idOf(teammate));
    expect(await team_refused(world.asker)).toBeNull();
    // A key of theirs shows it to nobody else.
    const byKey = await createPostgresSessionReader(db).getSession(
      world.workspaceId,
      source,
      { userId: idOf(world.asker), apiKeyId: randomUUID(), agentIds: [] },
    );
    expect(byKey?.carry_on).toEqual({
      private_refused: null,
      team_refused: "not_in_team",
    });
    const id = await carriedOn(await carry(world.asker, TEAM));
    expect(await carriedTurns(teammate, id)).toMatchObject([SAID]);
    expect((await detail(teammate, id)).carried_from?.session_id).toBeNull();
    // Not theirs to carry on: they do not see the private one.
    expect((await carry(teammate, TEAM)).status).toBe(404);
  });

  test("not one others see already", async () => {
    expect(await team_refused(world.asker)).toBe("not_private");
    expect(await refusal(await carry(world.asker, TEAM))).toEqual([
      403,
      "not_private",
    ]);
  });

  test("not by someone outside the team, nor with no team there", async () => {
    await shares().setShare(world.asker, source, { scope: "private" });
    const team = await teamOf();
    await db.insert(memberTeamMembers).values({
      id: randomUUID(),
      workspaceId: world.workspaceId,
      teamId: team,
      userId: idOf(await person(db, world.workspaceId, "member")),
      role: "manager",
    });
    await db
      .delete(memberTeamMembers)
      .where(
        and(
          eq(memberTeamMembers.teamId, team),
          eq(memberTeamMembers.userId, idOf(world.asker)),
        ),
      );
    expect(await team_refused(world.asker)).toBe("not_in_team");
    expect(await refusal(await carry(world.asker, TEAM))).toEqual([
      403,
      "not_in_team",
    ]);
    await db.transaction(async (tx) => {
      // As an earlier release left it: a person's own delete is refused while
      // an agent has the team.
      await tx.execute(sql`SET LOCAL session_replication_role = replica`);
      await tx
        .update(memberTeams)
        .set({ archivedAt: new Date() })
        .where(eq(memberTeams.id, team));
    });
    expect(await team_refused(world.asker)).toBe("no_team");
    expect(await refusal(await carry(world.asker, TEAM))).toEqual([
      403,
      "no_team",
    ]);
  });
});

describe("the words that went along", () => {
  const POST = { team_id: "T0CARRY", channel_id: "C0CARRY", ts: "1.000100" };

  const deletePost = () =>
    db.insert(deletedSources).values({
      workspaceId: world.workspaceId,
      teamId: POST.team_id,
      channelId: POST.channel_id,
      ts: POST.ts,
      deletedAt: new Date(),
    });

  test("are withheld once the Slack message they came from is deleted", async () => {
    await db
      .update(turns)
      .set({ sources: { direct: [POST], inherited: [] } as never })
      .where(eq(turns.sessionId, source));
    const id = await carriedOn(await carry(outsider));
    // Said later, resting on that message all the same.
    const later = await saidIn(source, "And then?", "It rests on that.");
    await db
      .update(turns)
      .set({ sources: { direct: [], inherited: [POST] } as never })
      .where(eq(turns.id, later));
    await deletePost();
    expect(await carriedTurns(outsider, id)).toMatchObject([
      { asked: null, asked_by: null, answered: null, withheld: true },
    ]);
    expect(await refusal(await carry(outsider))).toEqual([
      409,
      "SOURCE_DELETED",
    ]);
  });

  test("stay when the session they came from is cleaned up", async () => {
    const id = await carriedOn(await carry(outsider));
    await seedSessionCleanup(db, {
      sessionId: source,
      workspaceId: world.workspaceId,
      state: "purged",
    });
    expect(await carriedTurns(outsider, id)).toMatchObject([SAID]);
    expect((await detail(outsider, id)).carried_from?.session_id).toBeNull();
    expect((await carry(outsider)).status).toBe(404);
  });
});

describe("the new session's worker", () => {
  const given = async (id: string) => {
    const gateway = testWorkerGateway(db, testCatalog());
    const { claimed, worker } = await claimLaunch(db, gateway, id);
    const { input } = await gateway.nextInput(worker.principal, worker.scope);
    if (!input) throw new Error("no input delivered");
    return { claimed, input };
  };

  test("is given the words ahead of the request, and not where they are from", async () => {
    const id = await carriedOn(await carry(outsider));
    const { claimed, input } = await given(id);
    const at = [ASKED, ANSWER, "Go on from here."].map((words) =>
      input.message.indexOf(words),
    );
    expect(at.every((one) => one >= 0)).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    const all = JSON.stringify({ claimed, input });
    expect(all).not.toContain(source);
    expect(all).not.toContain("call-1");
  });

  test("is told when the earlier part is left out", async () => {
    await saidIn(source, "And then?", "x".repeat(99_900));
    await saidIn(source, "The last thing?", "The last answer.");
    const { input } = await given(await carriedOn(await carry(outsider)));
    expect(input.message).toContain("its earlier part is left out");
    expect(input.message).toContain("The last answer.");
    expect(input.message).not.toContain(ANSWER);
  });

  /** The lines the engine is given between the guide's, read back. */
  const givenLines = (message: string) =>
    message
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line) as { from: string; text: string });
  const ONLY_THE_END = "the first message below is only the end of a longer";

  // Each unit takes another room in JSON; a pair may fall on either side of
  // the cut.
  test.each([
    ["letters", "가", ""],
    ["line ends", "\n", ""],
    ["pairs", "🚀", ""],
    ["pairs, one on", "🚀", "x"],
  ])(
    "is given the end of a last answer longer than all it may be given: %s",
    async (_name, unit, odd) => {
      const long = `THE START${unit.repeat(130_000 / unit.length)}${odd}THE END`;
      await saidIn(source, "Write the report.", long);
      const { input } = await given(await carriedOn(await carry(outsider)));
      const lines = givenLines(input.message);
      expect(lines).toHaveLength(1);
      const { from, text } = lines[0] as { from: string; text: string };
      expect(from).toBe("you");
      expect(long.endsWith(text)).toBe(true);
      expect(JSON.stringify(text).length).toBeGreaterThan(99_900);
      expect(JSON.stringify(text).length).toBeLessThanOrEqual(100_000);
      // Throws on half of a pair.
      expect(() => encodeURIComponent(text)).not.toThrow();
      expect(input.message).toContain(ONLY_THE_END);
      expect(input.message).toContain("Go on from here.");
    },
  );

  test("is given the end of what a person wrote last at length", async () => {
    const long = `THE START${"가".repeat(130_000)}THE END`;
    const id = await carriedOn(await carry(outsider));
    // Cut off before the agent said a word to it.
    await db
      .update(sessionCarriedTurns)
      .set({ asked: long, answered: null })
      .where(eq(sessionCarriedTurns.sessionId, id));
    const { input } = await given(id);
    const lines = givenLines(input.message);
    expect(lines).toMatchObject([{ from: "person" }]);
    expect(long.endsWith(lines[0]?.text ?? "")).toBe(true);
    expect(lines[0]?.text.length).toBeGreaterThan(99_000);
    expect(input.message).toContain(ONLY_THE_END);
  });

  test("is given the end of a long answer ahead of the short one after it", async () => {
    await saidIn(source, "Write the report.", "가".repeat(130_000));
    await saidIn(source, "Thanks?", "Any time.");
    const { input } = await given(await carriedOn(await carry(outsider)));
    const lines = givenLines(input.message);
    expect(lines.map(({ from }) => from)).toEqual(["you", "person", "you"]);
    expect(lines[0]?.text.length).toBeGreaterThan(99_000);
    expect(lines.at(-1)?.text).toEndWith("Any time.");
    expect(input.message).toContain(ONLY_THE_END);
  });
});
