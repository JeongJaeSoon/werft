import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  type BudgetChoice,
  budgetRootOfTurn,
  chooseBudgetAccount,
  type ProviderUsage,
  reservationCostUsd,
  reservationTokens,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresWorkerUnitOfWork,
  createProviderExchangeLedger,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentReleases,
  attempts,
  budgetAccounts,
  budgetReservations,
  memberTeams,
  providerExchanges,
  sessions,
  turns,
} from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import {
  releaseSpecColumns,
  TEST_CONNECTION_ID,
} from "../testing/spec-pins.ts";
import { saveBudgetLimit } from "./budget-accounts.ts";
import { budgetChoiceOfCall } from "./exchange-budget.ts";

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  // Only the rows the choice reads; their triggers and foreign keys are
  // not what is under test.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

const RESERVE: ProviderUsage = {
  model: "gpt-5.5",
  inputTokens: 1_200,
  outputTokens: 32_768,
  cacheCreationInputTokens: 0,
  cacheCreation1hInputTokens: 0,
  cacheReadInputTokens: 0,
  speed: "standard",
  inferenceGeo: "unknown",
  webSearchRequests: 0,
  webFetchRequests: 0,
  codeExecutionRequests: 0,
  estimated: true,
};
const COST = reservationCostUsd(RESERVE);
const TOKENS = reservationTokens(RESERVE);
const BILLED = 0.0084;
const USED: ProviderUsage = { ...RESERVE, outputTokens: 80, estimated: false };

const WORKSPACE = "00000000-0000-4000-8000-0000000000c1";

type Requester = {
  requesterKind: string | null;
  requesterId: string | null;
  requesterAuth: unknown;
};

const web = (userId: string): Requester => ({
  requesterKind: "user",
  requesterId: userId,
  requesterAuth: {
    method: "web_session",
    web_session_id: crypto.randomUUID(),
  },
});

/** A session of an agent whose managing team is `teamId`, with an attempt. */
async function sessionOf(
  options: {
    teamArchived?: boolean;
    workspaceId?: string | null;
    teamId?: string;
  } = {},
) {
  const teamId = options.teamId ?? crypto.randomUUID();
  const agentId = crypto.randomUUID();
  const releaseId = `rel-${agentId}`;
  await db.insert(memberTeams).values({
    id: teamId,
    workspaceId: WORKSPACE,
    name: `team-${teamId.slice(0, 8)}`,
    ...(options.teamArchived ? { archivedAt: new Date() } : {}),
  });
  await fixtureAgent(db, {
    id: agentId,
    workspaceId: WORKSPACE,
    managingTeamId: teamId,
    slug: `a-${agentId.slice(0, 8)}`,
    name: "agent",
  });
  await db.insert(agentReleases).values({
    id: releaseId,
    agentId,
    versionId: crypto.randomUUID(),
    cardSha256: "0".repeat(64),
    connectionId: TEST_CONNECTION_ID,
    ...releaseSpecColumns(),
    runtimeConfigSnapshot: {},
    effectiveTools: [],
  });
  const sessionId = crypto.randomUUID();
  const attemptId = `att-${crypto.randomUUID()}`;
  await db.insert(sessions).values({
    id: sessionId,
    ownerId: "owner-budget",
    repoUrl: "https://github.com/acme/app.git",
    branch: "main",
    repositoryId: "app",
    checkpointRevision: 1,
    workspaceId:
      options.workspaceId === undefined ? WORKSPACE : options.workspaceId,
    agentReleaseId: releaseId,
  });
  await db.insert(attempts).values({
    id: attemptId,
    sessionId,
    executionId: `exec-${attemptId}`,
    leaseEpoch: 1,
    executionGeneration: 1,
    authRevision: 1,
    state: "running",
    leaseExpiresAt: new Date("2030-01-01T00:00:00Z"),
  });
  let sequence = 0;
  /** Ends the running turn, if any, and starts one with this requester. */
  async function run(requester: Requester) {
    await db
      .update(turns)
      .set({ status: "completed" })
      .where(eq(turns.sessionId, sessionId));
    sequence += 1;
    await db.insert(turns).values({
      sessionId,
      sequence,
      message: `turn ${sequence}`,
      status: "running",
      attemptId,
      ...requester,
    });
  }
  return { sessionId, attemptId, teamId, agentId, run };
}

function ledger() {
  return createProviderExchangeLedger(db, { admits: async () => () => true });
}

/** The proxy's open as the authorizer passes it on; a replay names its id. */
async function open(
  who: { sessionId: string; attemptId: string },
  exchangeId: string = crypto.randomUUID(),
) {
  const ids = {
    exchangeId,
    sessionId: who.sessionId,
    attemptId: who.attemptId,
  };
  const { choice: budget } = await budgetChoiceOfCall(db, ids);
  const call = { ...ids, reserve: RESERVE };
  const opened = await ledger().open(
    budget === undefined ? call : { ...call, budget },
  );
  return { exchangeId, budget, opened };
}

function report(
  who: { sessionId: string; attemptId: string },
  exchangeId: string,
) {
  return createPostgresWorkerUnitOfWork(db).recordProviderUsageAtomic({
    exchangeId,
    ...who,
    usage: USED,
    priceFor: () => ({ costUsd: BILLED, pricedBy: "table" }),
  });
}

async function accountOf(ownerId: string) {
  const [account] = await db
    .select()
    .from(budgetAccounts)
    .where(eq(budgetAccounts.ownerId, ownerId));
  return account;
}

async function rowOf(exchangeId: string) {
  const [row] = await db
    .select()
    .from(providerExchanges)
    .where(eq(providerExchanges.exchangeId, exchangeId));
  return row;
}

async function reservationOf(exchangeId: string) {
  const [row] = await db
    .select()
    .from(budgetReservations)
    .where(eq(budgetReservations.callId, exchangeId));
  return row;
}

describe("the account any turn's call is held on", () => {
  type Kind =
    | "web"
    | "continued"
    | "oldUser"
    | "personalKey"
    | "agentKey"
    | "serviceKey"
    | "slackBot"
    | "agentOwn"
    | "push"
    | "pushNoRoot"
    | "robot"
    | "blank";
  type Turn = {
    kind: Kind;
    attempt: "this" | "other";
    status: "running" | "completed" | "ended";
    person?: string;
  };
  type Setup = {
    teamArchived: boolean;
    noWorkspace: boolean;
    teamLimit: "none" | "some" | "zero";
    title: boolean;
    teamId?: string;
  };
  type Expected = {
    choice: BudgetChoice | undefined;
    turnId: string | null;
    outcome: string;
  };

  function requesterOf(kind: Kind, person: string, agentId: string): Requester {
    switch (kind) {
      case "web":
        return web(person);
      case "continued":
        return {
          ...web(person),
          requesterAuth: {
            method: "web_session",
            web_session_id: crypto.randomUUID(),
            carried_from: { turn: "1", reason: "continuation" },
          },
        };
      case "oldUser":
        return {
          requesterKind: "user",
          requesterId: person,
          requesterAuth: null,
        };
      case "personalKey":
        return {
          requesterKind: "user",
          requesterId: person,
          requesterAuth: {
            method: "personal_key",
            api_key_id: crypto.randomUUID(),
          },
        };
      case "agentKey":
      case "serviceKey":
        return {
          requesterKind: "api_key",
          requesterId: crypto.randomUUID(),
          requesterAuth:
            kind === "agentKey"
              ? { method: "agent_key", agent_id: agentId }
              : { method: "service_key" },
        };
      case "slackBot":
        return {
          requesterKind: "slack_bot",
          requesterId: "U0BOT",
          requesterAuth: {
            method: "slack_bot",
            installation_id: crypto.randomUUID(),
            agent_id: agentId,
          },
        };
      case "agentOwn":
        return {
          requesterKind: "agent",
          requesterId: agentId,
          requesterAuth: null,
        };
      case "push":
      case "pushNoRoot": {
        const asked = web(person);
        return {
          requesterKind: "agent",
          requesterId: agentId,
          requesterAuth: {
            method: "push_decision",
            push_request_id: crypto.randomUUID(),
            decision: "approve",
            ...(kind === "push"
              ? {
                  root: {
                    requester_kind: asked.requesterKind,
                    requester_id: asked.requesterId,
                    requester_auth: asked.requesterAuth,
                    via: [],
                  },
                }
              : {}),
          },
        };
      }
      case "robot":
        return {
          requesterKind: "robot",
          requesterId: "r-1",
          requesterAuth: null,
        };
      case "blank":
        return { requesterKind: null, requesterId: null, requesterAuth: null };
    }
  }

  // Whom each kind of requester is charged to, written out. `team` is the
  // agent's team, null once archived.
  function chargedAs(
    kind: Kind,
    person: string,
    team: string | null,
  ): BudgetChoice | undefined {
    const teamOwner =
      team === null ? null : { kind: "team" as const, teamId: team };
    const personOwner = { kind: "user" as const, userId: person };
    switch (kind) {
      case "web":
      case "continued":
      case "oldUser":
      case "push":
        return { rootKind: "user", owner: personOwner };
      case "personalKey":
        return { rootKind: "key", owner: personOwner };
      case "agentKey":
      case "serviceKey":
        return { rootKind: "key", owner: teamOwner };
      case "slackBot":
        return { rootKind: "slack_bot", owner: teamOwner };
      case "agentOwn":
        return { rootKind: "none", owner: teamOwner };
      default:
        return undefined;
    }
  }

  // The turn a call is charged as: the attempt's running turn; between
  // turns the one it ended last; else, and for a title call, the first.
  function chargedTurn(turns: Turn[], title: boolean): number | undefined {
    const running = turns.findIndex(
      (t) => t.status === "running" && t.attempt === "this",
    );
    if (!title && running >= 0) return running;
    const ended = turns.reduce(
      (last, t, i) => (t.status === "ended" && t.attempt === "this" ? i : last),
      -1,
    );
    if (!title && ended >= 0) return ended;
    return turns.length > 0 ? 0 : undefined;
  }

  const turn: fc.Arbitrary<Turn> = fc.record({
    // The kinds charged to the team come twice as often.
    kind: fc.constantFrom<Kind>(
      "agentKey",
      "serviceKey",
      "slackBot",
      "agentOwn",
      "web",
      "continued",
      "oldUser",
      "personalKey",
      "agentKey",
      "serviceKey",
      "slackBot",
      "agentOwn",
      "push",
      "pushNoRoot",
      "robot",
      "blank",
    ),
    attempt: fc.constantFrom<Turn["attempt"]>("this", "this", "other"),
    status: fc.constantFrom<Turn["status"]>("running", "completed", "ended"),
  });
  // At most the last turn runs.
  const turnLists = fc
    .array(turn, { minLength: 1, maxLength: 3 })
    .map((list) =>
      list.map((t, i) =>
        i < list.length - 1 && t.status === "running"
          ? { ...t, status: "completed" as const }
          : t,
      ),
    );
  const setup: fc.Arbitrary<Setup> = fc.record({
    teamArchived: fc.boolean(),
    noWorkspace: fc.constantFrom(false, false, false, false, true),
    teamLimit: fc.constantFrom<Setup["teamLimit"]>("none", "some", "zero"),
    title: fc.constantFrom(false, false, false, true),
  });

  const person = (n: number) => `00000000-0000-4000-8000-00000000a00${n}`;
  const TEAM = (n: number) => `c000000${n}-0000-4000-8000-000000000000`;
  const plain = {
    teamArchived: false,
    noWorkspace: false,
    teamLimit: "none",
    title: false,
  } as const;

  test("the account a call is held on is the one its turn's requester is charged to, and a replay keeps it", async () => {
    const examples: [Setup, Turn[], Expected | undefined][] = [
      // A call between turns continues the turn this attempt ended last.
      [
        { ...plain, teamId: TEAM(1) },
        [
          { kind: "web", attempt: "this", status: "ended", person: person(1) },
          { kind: "web", attempt: "this", status: "ended", person: person(2) },
        ],
        {
          choice: {
            rootKind: "user",
            owner: { kind: "user", userId: person(2) },
          },
          turnId: null,
          outcome: "created",
        },
      ],
      // Another attempt's ended turns: the session's first.
      [
        { ...plain, teamId: TEAM(2) },
        [
          { kind: "web", attempt: "other", status: "ended", person: person(3) },
          { kind: "web", attempt: "other", status: "ended", person: person(4) },
        ],
        {
          choice: {
            rootKind: "user",
            owner: { kind: "user", userId: person(3) },
          },
          turnId: null,
          outcome: "created",
        },
      ],
      [
        { ...plain, teamId: TEAM(3) },
        [
          {
            kind: "personalKey",
            attempt: "this",
            status: "running",
            person: person(5),
          },
        ],
        {
          choice: {
            rootKind: "key",
            owner: { kind: "user", userId: person(5) },
          },
          turnId: "1",
          outcome: "created",
        },
      ],
      // A title call is the first turn's, whoever runs now.
      [
        { ...plain, title: true, teamId: TEAM(4) },
        [
          {
            kind: "push",
            attempt: "this",
            status: "completed",
            person: person(6),
          },
          {
            kind: "web",
            attempt: "this",
            status: "running",
            person: person(7),
          },
        ],
        {
          choice: {
            rootKind: "user",
            owner: { kind: "user", userId: person(6) },
          },
          turnId: null,
          outcome: "created",
        },
      ],
      [
        { ...plain, teamArchived: true, teamId: TEAM(5) },
        [{ kind: "agentKey", attempt: "this", status: "running" }],
        {
          choice: { rootKind: "key", owner: null },
          turnId: "1",
          outcome: "created",
        },
      ],
      [
        { ...plain, teamId: TEAM(6) },
        [{ kind: "slackBot", attempt: "this", status: "running" }],
        {
          choice: {
            rootKind: "slack_bot",
            owner: { kind: "team", teamId: TEAM(6) },
          },
          turnId: "1",
          outcome: "created",
        },
      ],
      // The agent's own work needs a team limit.
      [
        { ...plain, teamId: TEAM(7) },
        [{ kind: "agentOwn", attempt: "this", status: "running" }],
        {
          choice: {
            rootKind: "none",
            owner: { kind: "team", teamId: TEAM(7) },
          },
          turnId: "1",
          outcome: "budget_exceeded",
        },
      ],
      [
        { ...plain, teamLimit: "some", teamId: TEAM(8) },
        [{ kind: "agentOwn", attempt: "this", status: "running" }],
        {
          choice: {
            rootKind: "none",
            owner: { kind: "team", teamId: TEAM(8) },
          },
          turnId: "1",
          outcome: "created",
        },
      ],
      // Unreadable or absent: the session's limit alone, even at a team
      // limit of 0.
      [
        { ...plain, teamLimit: "zero", teamId: TEAM(9) },
        [{ kind: "pushNoRoot", attempt: "this", status: "running" }],
        { choice: undefined, turnId: "1", outcome: "created" },
      ],
    ];
    await assertProperty(
      fc.asyncProperty(
        setup,
        turnLists,
        fc.constant<Expected | undefined>(undefined),
        async (given, list, expected) => {
          const who = await sessionOf({
            teamArchived: given.teamArchived,
            ...(given.noWorkspace ? { workspaceId: null } : {}),
            ...(given.teamId === undefined ? {} : { teamId: given.teamId }),
          });
          if (given.teamLimit !== "none") {
            await saveBudgetLimit(
              db,
              WORKSPACE,
              { kind: "team", teamId: who.teamId },
              given.teamLimit === "some"
                ? { costUsd: 1_000, tokens: null }
                : { costUsd: 0, tokens: 0 },
            );
          }
          const people = list.map((t) => t.person ?? crypto.randomUUID());
          const stored = list.map((t, i) =>
            requesterOf(t.kind, people[i] as string, who.agentId),
          );
          for (const [i, t] of list.entries()) {
            await db.insert(turns).values({
              sessionId: who.sessionId,
              sequence: i + 1,
              message: `turn ${i + 1}`,
              status: t.status === "running" ? "running" : "completed",
              ...(t.status === "ended" ? { endedAt: new Date() } : {}),
              attemptId: t.attempt === "this" ? who.attemptId : "att-earlier",
              ...stored[i],
            });
          }
          const team = given.teamArchived ? null : who.teamId;
          const charged = chargedTurn(list, given.title);
          const running = list.findIndex(
            (t) => t.status === "running" && t.attempt === "this",
          );
          const choice =
            given.noWorkspace || charged === undefined
              ? undefined
              : chargedAs(
                  list[charged]?.kind as Kind,
                  people[charged] as string,
                  team,
                );
          const refused =
            choice !== undefined &&
            ((choice.owner?.kind === "team" && given.teamLimit === "zero") ||
              (choice.rootKind === "none" &&
                (choice.owner === null || given.teamLimit === "none")));
          const want: Expected = {
            choice,
            turnId:
              running >= 0 && (given.noWorkspace || !given.title)
                ? String(running + 1)
                : null,
            outcome: refused ? "budget_exceeded" : "created",
          };
          if (expected !== undefined) expect(want).toEqual(expected);

          const exchangeId = crypto.randomUUID();
          const ids = {
            exchangeId,
            sessionId: who.sessionId,
            attemptId: who.attemptId,
          };
          const chosen = await budgetChoiceOfCall(db, {
            ...ids,
            title: given.title,
          });
          const call = { ...ids, reserve: RESERVE };
          const opened = await ledger().open(
            chosen.choice === undefined
              ? call
              : { ...call, budget: chosen.choice },
          );
          const got: Expected = { ...chosen, outcome: opened.outcome };
          expect(got).toEqual(want);
          // (d) the account the database chose is chooseBudgetAccount's
          if (choice !== undefined && charged !== undefined) {
            const root = budgetRootOfTurn(stored[charged] as Requester);
            expect(
              root === null ? undefined : chooseBudgetAccount(root, team),
            ).toEqual(choice);
          }
          const reservation = await reservationOf(exchangeId);
          if (refused) {
            expect(reservation).toBeUndefined();
            return;
          }
          if (choice === undefined) {
            expect(reservation).toBeUndefined();
          } else {
            const [account] =
              reservation?.accountId == null
                ? []
                : await db
                    .select()
                    .from(budgetAccounts)
                    .where(eq(budgetAccounts.id, reservation.accountId));
            expect({
              rootKind: reservation?.rootKind,
              owner:
                account === undefined
                  ? null
                  : { kind: account.ownerKind, id: account.ownerId },
              reservedTokens: account?.reservedTokens ?? null,
            }).toEqual({
              rootKind: choice.rootKind,
              owner:
                choice.owner === null
                  ? null
                  : {
                      kind: choice.owner.kind,
                      id:
                        choice.owner.kind === "user"
                          ? choice.owner.userId
                          : choice.owner.kind === "team"
                            ? choice.owner.teamId
                            : choice.owner.agentId,
                    },
              reservedTokens: choice.owner === null ? null : 33_968,
            });
          }
          // Another person's turn starts: the same open again keeps the
          // account, or still holds none.
          await db
            .update(turns)
            .set({ status: "completed" })
            .where(eq(turns.sessionId, who.sessionId));
          await db.insert(turns).values({
            sessionId: who.sessionId,
            sequence: list.length + 1,
            message: "next",
            status: "running",
            attemptId: who.attemptId,
            ...web(crypto.randomUUID()),
          });
          const again = await budgetChoiceOfCall(db, ids);
          const reopened = await ledger().open(
            again.choice === undefined
              ? call
              : { ...call, budget: again.choice },
          );
          expect({ choice: again.choice, outcome: reopened.outcome }).toEqual({
            choice,
            outcome: "open",
          });
        },
      ),
      { runs: 30, examples },
    );
  }, 15_000);
});

describe("the account a running turn's calls are held on", () => {
  test("a person's turn: their account, a call past its limit refused, the account settled to the turn's use", async () => {
    const who = await sessionOf();
    const person = crypto.randomUUID();
    await saveBudgetLimit(
      db,
      WORKSPACE,
      { kind: "user", userId: person },
      { costUsd: COST * 1.5, tokens: null },
    );
    await who.run(web(person));

    const first = await open(who);
    expect(first.budget).toEqual({
      rootKind: "user",
      owner: { kind: "user", userId: person },
    });
    expect(first.opened).toEqual({ outcome: "created" });
    // A second call in flight beside it would take the account past 1.5x.
    const second = await open(who);
    expect(second.opened).toMatchObject({
      outcome: "budget_exceeded",
      by: "account",
    });
    expect(await rowOf(second.exchangeId)).toBeUndefined();

    await report(who, first.exchangeId);
    const settled = await accountOf(person);
    expect(settled?.spentCostUsd).toBe(BILLED);
    expect(settled?.reservedCostUsd).toBe(0);
    expect(settled?.reservedTokens).toBe(0);
    // With the first settled at its real cost, the next call fits again.
    expect((await open(who)).opened).toEqual({ outcome: "created" });
    expect(await rowOf(first.exchangeId)).toBeUndefined();
  });

  test("a call refused on the account, asked again smaller, is held when it fits", async () => {
    const who = await sessionOf();
    const person = crypto.randomUUID();
    // Room for a reserve a quarter the size, not for the full one.
    await saveBudgetLimit(
      db,
      WORKSPACE,
      { kind: "user", userId: person },
      { costUsd: null, tokens: Math.floor(TOKENS / 2) },
    );
    await who.run(web(person));
    const ids = { sessionId: who.sessionId, attemptId: who.attemptId };
    const { choice } = await budgetChoiceOfCall(db, {
      exchangeId: crypto.randomUUID(),
      ...ids,
    });
    if (choice === undefined) throw new Error("no account chosen");
    const full = { exchangeId: crypto.randomUUID(), ...ids, reserve: RESERVE };
    expect(await ledger().open({ ...full, budget: choice })).toMatchObject({
      outcome: "budget_exceeded",
      by: "account",
    });
    const smaller: ProviderUsage = {
      ...RESERVE,
      outputTokens: Math.floor(RESERVE.outputTokens / 4),
    };
    expect(reservationTokens(smaller)).toBeLessThan(Math.floor(TOKENS / 2));
    const retry = {
      exchangeId: crypto.randomUUID(),
      ...ids,
      reserve: smaller,
    };
    expect(await ledger().open({ ...retry, budget: choice })).toEqual({
      outcome: "created",
    });
    expect(await reservationOf(full.exchangeId)).toBeUndefined();
    expect((await accountOf(person))?.reservedTokens).toBe(
      reservationTokens(smaller),
    );
  });

  test("an open held on the session's limit alone is replayed so after a turn starts", async () => {
    const who = await sessionOf();
    const first = await open(who);
    expect(first.budget).toBeUndefined();
    await who.run(web(crypto.randomUUID()));
    const again = await open(who, first.exchangeId);
    expect(again.budget).toBeUndefined();
    expect(again.opened).toEqual({ outcome: "open" });
  });

  test("two people's turns in one session are each charged to their own account", async () => {
    const who = await sessionOf();
    const [ana, ben] = [crypto.randomUUID(), crypto.randomUUID()];
    await who.run(web(ana));
    const first = await open(who);
    await who.run(web(ben));
    const second = await open(who);
    expect((await reservationOf(first.exchangeId))?.accountId).toBe(
      (await accountOf(ana))?.id,
    );
    expect((await reservationOf(second.exchangeId))?.accountId).toBe(
      (await accountOf(ben))?.id,
    );
    expect((await accountOf(ana))?.reservedTokens).toBe(TOKENS);
    expect((await accountOf(ben))?.reservedTokens).toBe(TOKENS);
  });

  test("a personal key's turn: root kind key, the account of the person who made it", async () => {
    const who = await sessionOf();
    const maker = crypto.randomUUID();
    await saveBudgetLimit(
      db,
      WORKSPACE,
      { kind: "user", userId: maker },
      { costUsd: COST * 1.5, tokens: null },
    );
    await who.run({
      requesterKind: "user",
      requesterId: maker,
      requesterAuth: {
        method: "personal_key",
        api_key_id: crypto.randomUUID(),
      },
    });
    const first = await open(who);
    expect(first.opened).toEqual({ outcome: "created" });
    expect(await rowOf(first.exchangeId)).toMatchObject({
      budgetRootKind: "key",
      budgetAccountId: (await accountOf(maker))?.id,
    });
    expect((await open(who)).opened).toMatchObject({
      outcome: "budget_exceeded",
      by: "account",
    });
  });

  test("a key with no person: the agent's team; past a team limit refused, with none it runs and is kept", async () => {
    const limited = await sessionOf();
    await saveBudgetLimit(
      db,
      WORKSPACE,
      { kind: "team", teamId: limited.teamId },
      { costUsd: COST * 1.5, tokens: null },
    );
    const agentKey = {
      requesterKind: "api_key",
      requesterId: crypto.randomUUID(),
      requesterAuth: { method: "agent_key", agent_id: limited.agentId },
    };
    await limited.run(agentKey);
    const first = await open(limited);
    expect(first.budget).toEqual({
      rootKind: "key",
      owner: { kind: "team", teamId: limited.teamId },
    });
    expect(first.opened).toEqual({ outcome: "created" });
    expect((await open(limited)).opened).toMatchObject({
      outcome: "budget_exceeded",
      by: "account",
    });

    const open_ = await sessionOf();
    await open_.run({ ...agentKey, requesterAuth: { method: "service_key" } });
    const unlimited = await open(open_);
    expect(unlimited.opened).toEqual({ outcome: "created" });
    expect(await rowOf(unlimited.exchangeId)).toMatchObject({
      budgetRootKind: "key",
      budgetAccountId: (await accountOf(open_.teamId))?.id,
    });
  });

  test("an open a newer image held on the agent's account is replayed as that reservation, and settles to the agent's account", async () => {
    const who = await sessionOf();
    await who.run({
      requesterKind: "api_key",
      requesterId: crypto.randomUUID(),
      requesterAuth: { method: "agent_key", agent_id: who.agentId },
    });
    // The newer image's first open: held on the agent's own account, where
    // this image would choose the agent's team.
    const onAgent: BudgetChoice = {
      rootKind: "key",
      owner: { kind: "agent", agentId: who.agentId },
    };
    const exchangeId = crypto.randomUUID();
    const ids = {
      exchangeId,
      sessionId: who.sessionId,
      attemptId: who.attemptId,
    };
    expect(
      await ledger().open({ ...ids, reserve: RESERVE, budget: onAgent }),
    ).toEqual({ outcome: "created" });

    const again = await open(who, exchangeId);
    expect(again.budget).toEqual(onAgent);
    expect(again.opened).toEqual({ outcome: "open" });
    expect(await accountOf(who.teamId)).toBeUndefined();

    await report(who, exchangeId);
    const agentAccount = await accountOf(who.agentId);
    expect({
      ownerKind: agentAccount?.ownerKind,
      spentCostUsd: agentAccount?.spentCostUsd,
      reservedCostUsd: agentAccount?.reservedCostUsd,
      reservedTokens: agentAccount?.reservedTokens,
    }).toEqual({
      ownerKind: "agent",
      spentCostUsd: BILLED,
      reservedCostUsd: 0,
      reservedTokens: 0,
    });
    expect(await reservationOf(exchangeId)).toMatchObject({
      accountId: agentAccount?.id,
      state: "settled",
    });
    expect(await accountOf(who.teamId)).toBeUndefined();
  });

  test("a refusal on an agent's account is an error here, never named as a team's", async () => {
    const who = await sessionOf();
    await saveBudgetLimit(
      db,
      WORKSPACE,
      { kind: "agent", agentId: who.agentId },
      { costUsd: COST / 2, tokens: null },
    );
    await who.run(web(crypto.randomUUID()));
    const call = {
      exchangeId: crypto.randomUUID(),
      sessionId: who.sessionId,
      attemptId: who.attemptId,
      reserve: RESERVE,
    };
    await expect(
      ledger().open({
        ...call,
        budget: {
          rootKind: "user",
          owner: { kind: "agent", agentId: who.agentId },
        },
      }),
    ).rejects.toThrow("budget refusal on an account of kind agent");
    expect(await rowOf(call.exchangeId)).toBeUndefined();
    expect(await reservationOf(call.exchangeId)).toBeUndefined();
  });
});
