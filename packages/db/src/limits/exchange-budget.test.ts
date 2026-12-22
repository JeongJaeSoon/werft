import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { modelRatesSchema } from "@werft-ai/contracts";
import {
  type BudgetChoice,
  budgetRootOfTurn,
  chargeSettledUsage,
  chooseBudgetAccount,
  type ProviderUsage,
  reservationCostUsd,
  reservationTokens,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import { eq, ne } from "drizzle-orm";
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
  budgetLimits,
  budgetReservations,
  memberTeams,
  providerConnections,
  providerExchanges,
  sessions,
  turns,
} from "../schema.ts";
import { createBudgetLedger } from "../testing/budget-ledger.ts";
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

/**
 * A session with an attempt, of a new agent whose managing team is a new
 * team, or of `of`, an agent an earlier call made. `team`: the managing
 * team is archived, or its row is gone. `noAgent`: a session from before
 * sessions named a release.
 */
async function sessionOf(
  options: {
    team?: "live" | "archived" | "none";
    workspaceId?: string | null;
    agentId?: string;
    noAgent?: boolean;
    of?: { agentId: string; teamId: string };
  } = {},
) {
  const teamId = options.of?.teamId ?? crypto.randomUUID();
  const agentId = options.of?.agentId ?? options.agentId ?? crypto.randomUUID();
  const releaseId = `rel-${agentId}`;
  if (options.of === undefined) {
    if (options.team !== "none") {
      await db.insert(memberTeams).values({
        id: teamId,
        workspaceId: WORKSPACE,
        name: `team-${teamId.slice(0, 8)}`,
        ...(options.team === "archived" ? { archivedAt: new Date() } : {}),
      });
    }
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
  }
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
    agentReleaseId: options.noAgent ? null : releaseId,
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
  reserve: ProviderUsage = RESERVE,
) {
  const ids = {
    exchangeId,
    sessionId: who.sessionId,
    attemptId: who.attemptId,
  };
  const { choice: budget } = await budgetChoiceOfCall(db, ids);
  const call = { ...ids, reserve };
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

/** Every account that is not an agent's: a person's or a team's. */
function otherAccounts() {
  return db
    .select({ kind: budgetAccounts.ownerKind, id: budgetAccounts.ownerId })
    .from(budgetAccounts)
    .where(ne(budgetAccounts.ownerKind, "agent"));
}

/** Puts `amount` on the agent's account of this month as spent. */
async function spend(
  agentId: string,
  amount: { costUsd: number; tokens: number },
) {
  const ledger = createBudgetLedger(db);
  const callId = `spent-${crypto.randomUUID()}`;
  const reserved = await ledger.reserve({
    callId,
    workspaceId: WORKSPACE,
    choice: { rootKind: "user", owner: { kind: "agent", agentId } },
    reserve: amount,
    unmetered: false,
  });
  if (reserved.outcome !== "reserved") throw new Error(reserved.outcome);
  await ledger.settle({ callId, actual: amount });
}

const agentLimit = (
  agentId: string,
  limit: { costUsd: number; tokens?: number | null },
) => saveBudgetLimit(db, WORKSPACE, { kind: "agent", agentId }, limit);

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
    team: "live" | "archived" | "none";
    noWorkspace: boolean;
    noAgent: boolean;
    agentLimit: "none" | "some" | "zero";
    // A limit of 0 on the agent's managing team: it holds nothing.
    teamLimitZero: boolean;
    title: boolean;
    agentId?: string;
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

  // What each kind of requester is charged as, written out: the root kind
  // is the requester's, and the account the agent's whoever asked. `agent`
  // is the session's agent, null for a session with none.
  function chargedAs(
    kind: Kind,
    agent: string | null,
  ): BudgetChoice | undefined {
    const owner =
      agent === null ? null : { kind: "agent" as const, agentId: agent };
    switch (kind) {
      case "web":
      case "continued":
      case "oldUser":
      case "push":
        return { rootKind: "user", owner };
      case "personalKey":
      case "agentKey":
      case "serviceKey":
        return { rootKind: "key", owner };
      case "slackBot":
        return { rootKind: "slack_bot", owner };
      case "agentOwn":
        return { rootKind: "none", owner };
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
    // The kinds no person is behind come twice as often.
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
    team: fc.constantFrom<Setup["team"]>("live", "live", "archived", "none"),
    noWorkspace: fc.constantFrom(false, false, false, false, true),
    noAgent: fc.constantFrom(false, false, false, false, true),
    agentLimit: fc.constantFrom<Setup["agentLimit"]>("none", "some", "zero"),
    teamLimitZero: fc.boolean(),
    title: fc.constantFrom(false, false, false, true),
  });

  const person = (n: number) => `00000000-0000-4000-8000-00000000a00${n}`;
  const AGENT = (n: number) => `c000000${n}-0000-4000-8000-000000000000`;
  const agentOwner = (n: number) =>
    ({ kind: "agent", agentId: AGENT(n) }) as const;
  const plain = {
    team: "live",
    noWorkspace: false,
    noAgent: false,
    agentLimit: "some",
    teamLimitZero: false,
    title: false,
  } as const;

  test("the account a call is held on is its agent's whoever its turn's requester is, and a replay keeps it", async () => {
    const examples: [Setup, Turn[], Expected | undefined][] = [
      // A call between turns continues the turn this attempt ended last.
      [
        { ...plain, agentId: AGENT(1) },
        [
          { kind: "web", attempt: "this", status: "ended", person: person(1) },
          {
            kind: "agentKey",
            attempt: "this",
            status: "ended",
            person: person(2),
          },
        ],
        {
          choice: { rootKind: "key", owner: agentOwner(1) },
          turnId: null,
          outcome: "created",
        },
      ],
      // Another attempt's ended turns: the session's first.
      [
        { ...plain, agentId: AGENT(2) },
        [
          { kind: "web", attempt: "other", status: "ended", person: person(3) },
          {
            kind: "agentKey",
            attempt: "other",
            status: "ended",
            person: person(4),
          },
        ],
        {
          choice: { rootKind: "user", owner: agentOwner(2) },
          turnId: null,
          outcome: "created",
        },
      ],
      [
        { ...plain, agentId: AGENT(3) },
        [
          {
            kind: "personalKey",
            attempt: "this",
            status: "running",
            person: person(5),
          },
        ],
        {
          choice: { rootKind: "key", owner: agentOwner(3) },
          turnId: "1",
          outcome: "created",
        },
      ],
      // A title call is the first turn's, whoever runs now.
      [
        { ...plain, title: true, agentId: AGENT(4) },
        [
          {
            kind: "push",
            attempt: "this",
            status: "completed",
            person: person(6),
          },
          { kind: "agentOwn", attempt: "this", status: "running" },
        ],
        {
          choice: { rootKind: "user", owner: agentOwner(4) },
          turnId: null,
          outcome: "created",
        },
      ],
      // The team archived, or gone: the call is the agent's all the same.
      [
        { ...plain, team: "archived", agentId: AGENT(5) },
        [{ kind: "agentKey", attempt: "this", status: "running" }],
        {
          choice: { rootKind: "key", owner: agentOwner(5) },
          turnId: "1",
          outcome: "created",
        },
      ],
      [
        { ...plain, team: "none", agentId: AGENT(6) },
        [{ kind: "slackBot", attempt: "this", status: "running" }],
        {
          choice: { rootKind: "slack_bot", owner: agentOwner(6) },
          turnId: "1",
          outcome: "created",
        },
      ],
      // An agent no budget was set for runs for no one, a person included.
      [
        { ...plain, agentLimit: "none", agentId: AGENT(7) },
        [{ kind: "web", attempt: "this", status: "running" }],
        {
          choice: { rootKind: "user", owner: agentOwner(7) },
          turnId: "1",
          outcome: "budget_exceeded",
        },
      ],
      // A team limit of 0 stops nothing: the agent's limit alone judges.
      [
        { ...plain, teamLimitZero: true, agentId: AGENT(8) },
        [{ kind: "agentOwn", attempt: "this", status: "running" }],
        {
          choice: { rootKind: "none", owner: agentOwner(8) },
          turnId: "1",
          outcome: "created",
        },
      ],
      // Unreadable or absent: the session's limit alone, even at an agent
      // limit of 0.
      [
        { ...plain, agentLimit: "zero", agentId: AGENT(9) },
        [{ kind: "pushNoRoot", attempt: "this", status: "running" }],
        { choice: undefined, turnId: "1", outcome: "created" },
      ],
      // A session with no agent: a person's call is kept on no account,
      // and the agent's own work is refused.
      [
        { ...plain, noAgent: true },
        [{ kind: "web", attempt: "this", status: "running" }],
        {
          choice: { rootKind: "user", owner: null },
          turnId: "1",
          outcome: "created",
        },
      ],
      [
        { ...plain, noAgent: true },
        [{ kind: "agentOwn", attempt: "this", status: "running" }],
        {
          choice: { rootKind: "none", owner: null },
          turnId: "1",
          outcome: "budget_exceeded",
        },
      ],
    ];
    await assertProperty(
      fc.asyncProperty(
        setup,
        turnLists,
        fc.constant<Expected | undefined>(undefined),
        async (given, list, expected) => {
          const who = await sessionOf({
            team: given.team,
            noAgent: given.noAgent,
            ...(given.noWorkspace ? { workspaceId: null } : {}),
            ...(given.agentId === undefined ? {} : { agentId: given.agentId }),
          });
          if (given.agentLimit !== "none") {
            await agentLimit(who.agentId, {
              costUsd: given.agentLimit === "some" ? 1_000 : 0,
            });
          } else {
            await db
              .delete(budgetLimits)
              .where(eq(budgetLimits.subjectId, who.agentId));
          }
          if (given.teamLimitZero) {
            await saveBudgetLimit(
              db,
              WORKSPACE,
              { kind: "team", teamId: who.teamId },
              { costUsd: 0, tokens: 0 },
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
          const agent = given.noAgent ? null : who.agentId;
          const charged = chargedTurn(list, given.title);
          const running = list.findIndex(
            (t) => t.status === "running" && t.attempt === "this",
          );
          const choice =
            given.noWorkspace || charged === undefined
              ? undefined
              : chargedAs(list[charged]?.kind as Kind, agent);
          const refused =
            choice !== undefined &&
            (choice.owner === null
              ? choice.rootKind === "none"
              : given.agentLimit !== "some");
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
              root === null ? undefined : chooseBudgetAccount(root, agent),
            ).toEqual(choice);
          }
          // Whoever asked, no person's and no team's account is made.
          expect(await otherAccounts()).toEqual([]);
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
              owner: agent === null ? null : { kind: "agent", id: agent },
              reservedTokens: agent === null ? null : 33_968,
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

const agentKey = (agentId: string): Requester => ({
  requesterKind: "api_key",
  requesterId: crypto.randomUUID(),
  requesterAuth: { method: "agent_key", agent_id: agentId },
});
const serviceKey = (): Requester => ({
  requesterKind: "api_key",
  requesterId: crypto.randomUUID(),
  requesterAuth: { method: "service_key" },
});
const personalKey = (maker: string): Requester => ({
  requesterKind: "user",
  requesterId: maker,
  requesterAuth: { method: "personal_key", api_key_id: crypto.randomUUID() },
});
const slackBot = (agentId: string): Requester => ({
  requesterKind: "slack_bot",
  requesterId: "U0BOT",
  requesterAuth: {
    method: "slack_bot",
    installation_id: crypto.randomUUID(),
    agent_id: agentId,
  },
});
const agentOwn = (agentId: string): Requester => ({
  requesterKind: "agent",
  requesterId: agentId,
  requesterAuth: null,
});

describe("the account a running turn's calls are held on", () => {
  test("a person's turn: the agent's account, a call past its limit refused, the account settled to the turn's use", async () => {
    const who = await sessionOf();
    const person = crypto.randomUUID();
    await agentLimit(who.agentId, { costUsd: COST * 1.5, tokens: null });
    await who.run(web(person));

    const first = await open(who);
    expect(first.budget).toEqual({
      rootKind: "user",
      owner: { kind: "agent", agentId: who.agentId },
    });
    expect(first.opened).toEqual({ outcome: "created" });
    // A second call in flight beside it would take the account past 1.5x.
    const second = await open(who);
    expect(second.opened).toMatchObject({
      outcome: "budget_exceeded",
      by: "account",
      owner: "agent",
    });
    expect(await rowOf(second.exchangeId)).toBeUndefined();

    await report(who, first.exchangeId);
    const settled = await accountOf(who.agentId);
    expect(settled?.ownerKind).toBe("agent");
    expect(settled?.spentCostUsd).toBe(BILLED);
    expect(settled?.reservedCostUsd).toBe(0);
    expect(settled?.reservedTokens).toBe(0);
    // With the first settled at its real cost, the next call fits again.
    expect((await open(who)).opened).toEqual({ outcome: "created" });
    expect(await rowOf(first.exchangeId)).toBeUndefined();
    expect(await accountOf(person)).toBeUndefined();
  });

  test("a call refused on the account, asked again smaller, is held when it fits", async () => {
    const who = await sessionOf();
    const person = crypto.randomUUID();
    // Room for a reserve a quarter the size, not for the full one.
    await agentLimit(who.agentId, { costUsd: COST / 2 });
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
    expect(reservationCostUsd(smaller)).toBeLessThan(COST / 2);
    const retry = {
      exchangeId: crypto.randomUUID(),
      ...ids,
      reserve: smaller,
    };
    expect(await ledger().open({ ...retry, budget: choice })).toEqual({
      outcome: "created",
    });
    expect(await reservationOf(full.exchangeId)).toBeUndefined();
    expect((await accountOf(who.agentId))?.reservedTokens).toBe(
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

  test("a person, a personal key, an agent key, an operator key, an allowed Slack bot and the agent itself are all held on the agent's one account", async () => {
    const who = await sessionOf();
    const [ana, maker] = [crypto.randomUUID(), crypto.randomUUID()];
    await agentLimit(who.agentId, { costUsd: 30 });
    const roots: string[] = [];
    const accounts = new Set<string | null | undefined>();
    for (const requester of [
      web(ana),
      personalKey(maker),
      agentKey(who.agentId),
      serviceKey(),
      slackBot(who.agentId),
      agentOwn(who.agentId),
    ]) {
      await who.run(requester);
      const opened = await open(who);
      expect(opened.opened).toEqual({ outcome: "created" });
      expect(opened.budget?.owner).toEqual({
        kind: "agent",
        agentId: who.agentId,
      });
      const reservation = await reservationOf(opened.exchangeId);
      roots.push(String(reservation?.rootKind));
      accounts.add(reservation?.accountId);
    }
    expect(roots).toEqual(["user", "key", "key", "key", "slack_bot", "none"]);
    const account = await accountOf(who.agentId);
    expect([...accounts]).toEqual([account?.id]);
    expect({
      ownerKind: account?.ownerKind,
      reservedTokens: account?.reservedTokens,
    }).toEqual({ ownerKind: "agent", reservedTokens: 6 * 33_968 });
    // Nothing is held on the people's accounts or the team's.
    expect(await otherAccounts()).toEqual([]);
  });

  // $0.99804 a call, on a budget of $30.
  const callsAt = async (spentUsd: number) => {
    const who = await sessionOf();
    await spend(who.agentId, { costUsd: spentUsd, tokens: 0 });
    await agentLimit(who.agentId, { costUsd: 30 });
    const outcomes: Record<string, string> = {};
    for (const [name, requester] of [
      ["person", web(crypto.randomUUID())],
      ["personalKey", personalKey(crypto.randomUUID())],
      ["agentKey", agentKey(who.agentId)],
      ["slackBot", slackBot(who.agentId)],
      ["own", agentOwn(who.agentId)],
    ] as const) {
      await who.run(requester);
      const opened = await open(who);
      outcomes[name] = opened.opened.outcome;
      // Each is judged against the same spend: a call let in is given back.
      if (opened.opened.outcome === "created") {
        await ledger().release({
          exchangeId: opened.exchangeId,
          sessionId: who.sessionId,
          attemptId: who.attemptId,
          reserve: RESERVE,
        });
      }
    }
    return outcomes;
  };

  test("under 80% of the agent's budget every call runs, its own work too", async () => {
    // 22 + 0.99804 is under the 24 its own work is held to.
    expect(await callsAt(22)).toEqual({
      person: "created",
      personalKey: "created",
      agentKey: "created",
      slackBot: "created",
      own: "created",
    });
  });

  test("at 80% of the agent's budget only its own work is refused: what a person, a key or a Slack bot asked for runs", async () => {
    // 23.5 + 0.99804 reaches 24 and stays under 30.
    expect(await callsAt(23.5)).toEqual({
      person: "created",
      personalKey: "created",
      agentKey: "created",
      slackBot: "created",
      own: "budget_exceeded",
    });
  });

  test("at 100% of the agent's budget every call is refused, a person's too", async () => {
    // 29.5 + 0.99804 reaches 30.
    expect(await callsAt(29.5)).toEqual({
      person: "budget_exceeded",
      personalKey: "budget_exceeded",
      agentKey: "budget_exceeded",
      slackBot: "budget_exceeded",
      own: "budget_exceeded",
    });
  });

  test("a budget lowered to what is spent stops the next call", async () => {
    const who = await sessionOf();
    await spend(who.agentId, { costUsd: 80, tokens: 0 });
    await agentLimit(who.agentId, { costUsd: 100, tokens: null });
    await who.run(agentOwn(who.agentId));
    expect((await open(who)).opened).toMatchObject({
      outcome: "budget_exceeded",
      by: "account",
      owner: "agent",
    });
    await who.run(web(crypto.randomUUID()));
    expect((await open(who)).opened).toEqual({ outcome: "created" });
    await agentLimit(who.agentId, { costUsd: 80, tokens: null });
    expect((await open(who)).opened).toMatchObject({
      outcome: "budget_exceeded",
      by: "account",
      owner: "agent",
    });
  });

  test("a budget lowered to 0 while a session runs stops its next call, and the call in flight still settles", async () => {
    const who = await sessionOf();
    await agentLimit(who.agentId, { costUsd: 100 });
    await who.run(web(crypto.randomUUID()));
    const running = await open(who);
    expect(running.opened).toEqual({ outcome: "created" });
    await agentLimit(who.agentId, { costUsd: 0 });
    expect((await open(who)).opened).toMatchObject({
      outcome: "budget_exceeded",
      by: "account",
      owner: "agent",
      budgetZero: true,
    });
    await report(who, running.exchangeId);
    expect(await accountOf(who.agentId)).toMatchObject({
      reservedCostUsd: 0,
      spentCostUsd: BILLED,
    });
  });

  /** Settles a call as the gateway does, by the session's connection. */
  const chargedAs = async (
    who: { sessionId: string; attemptId: string },
    usage: ProviderUsage = USED,
  ) => {
    const { exchangeId, opened } = await open(who, crypto.randomUUID(), {
      ...RESERVE,
      model: usage.model,
    });
    expect(opened).toEqual({ outcome: "created" });
    return createPostgresWorkerUnitOfWork(db).recordProviderUsageAtomic({
      exchangeId,
      ...who,
      usage,
      priceFor: (call) => chargeSettledUsage(usage, call),
    });
  };

  test("billed and unbilled calls take from one budget: the two together stop the next call, where either alone would not", async () => {
    const billed = await sessionOf();
    const unbilled = await sessionOf({ of: billed });
    await db
      .update(sessions)
      .set({ unmetered: true })
      .where(eq(sessions.id, unbilled.sessionId));
    // Room for a reserve beside one settled call, not beside two.
    await agentLimit(billed.agentId, { costUsd: COST + BILLED * 1.5 });
    await billed.run(web(crypto.randomUUID()));
    await unbilled.run(web(crypto.randomUUID()));

    expect(await chargedAs(billed)).toMatchObject({ costUsd: BILLED });
    expect(await chargedAs(unbilled)).toMatchObject({
      costUsd: 0,
      pricedBy: "unmetered",
    });
    expect(await accountOf(billed.agentId)).toMatchObject({
      spentCostUsd: BILLED * 2,
      spentConvertedUsd: BILLED,
      reservedCostUsd: 0,
    });
    for (const who of [billed, unbilled]) {
      expect((await open(who)).opened).toMatchObject({
        outcome: "budget_exceeded",
        by: "account",
        owner: "agent",
      });
    }
  });

  test("a model nothing prices on an unbilled connection takes nothing from the budget until an admin sets its rates, and only calls after that take them", async () => {
    const model = "qwen3-coder-nothing-prices";
    const connectionId = `conn-${crypto.randomUUID()}`;
    await db.insert(providerConnections).values({
      id: connectionId,
      definition: {
        kind: "litellm",
        endpoint: "http://litellm:4000",
        auth: { kind: "api_key", stored: `connection:${connectionId}` },
        billing: "none",
      },
      credentialSource: "stored",
      origin: "console",
      network: "private",
    });
    const who = await sessionOf();
    await db
      .update(sessions)
      .set({
        unmetered: true,
        runtimeSpec: { connection: { id: connectionId } },
        specSource: {},
        specSourceDigest: "0".repeat(64),
        specDigest: "0".repeat(64),
      })
      .where(eq(sessions.id, who.sessionId));
    await agentLimit(who.agentId, { costUsd: 100 });
    await who.run(web(crypto.randomUUID()));
    const used: ProviderUsage = {
      ...USED,
      model,
      inputTokens: 1_000_000,
      outputTokens: 0,
      inferenceGeo: "global",
    };

    await chargedAs(who, used);
    expect(await accountOf(who.agentId)).toMatchObject({
      spentCostUsd: 0,
      spentConvertedUsd: 0,
      spentTokens: 1_000_000,
    });
    await db
      .update(providerConnections)
      .set({
        billingOverrides: {
          [model]: {
            billing: "none",
            rates: modelRatesSchema.parse({ input: "0.5", output: "2" }),
            changed_by: null,
            changed_at: "2026-12-15T10:00:00.000Z",
          },
        },
      })
      .where(eq(providerConnections.id, connectionId));
    expect(await chargedAs(who, used)).toMatchObject({
      costUsd: 0,
      pricedBy: "unmetered",
    });
    expect(await accountOf(who.agentId)).toMatchObject({
      spentCostUsd: 0.5,
      spentConvertedUsd: 0.5,
    });
  });

  test("an agent with no budget, or one of 0, is refused every call whoever asked, and its first call after a budget is set runs", async () => {
    const who = await sessionOf();
    const refused = async () => {
      for (const requester of [
        web(crypto.randomUUID()),
        personalKey(crypto.randomUUID()),
        agentKey(who.agentId),
        serviceKey(),
        slackBot(who.agentId),
        agentOwn(who.agentId),
      ]) {
        await who.run(requester);
        const call = await open(who);
        expect(call.opened).toMatchObject({
          outcome: "budget_exceeded",
          by: "account",
          owner: "agent",
          budgetZero: true,
        });
        expect(await reservationOf(call.exchangeId)).toBeUndefined();
      }
    };
    await db
      .delete(budgetLimits)
      .where(eq(budgetLimits.subjectId, who.agentId));
    await refused();
    await agentLimit(who.agentId, { costUsd: 0 });
    await refused();

    await agentLimit(who.agentId, { costUsd: 5 });
    const first = await open(who);
    expect(first.opened).toEqual({ outcome: "created" });
    await report(who, first.exchangeId);
    expect(await accountOf(who.agentId)).toMatchObject({
      ownerKind: "agent",
      spentCostUsd: 0.0084,
      spentTokens: 1_280,
      reservedTokens: 0,
    });
  });

  test("a team's budget is not carried over: with only a team limit the agent is refused, and a team limit of 0 stops no call", async () => {
    const who = await sessionOf();
    await agentLimit(who.agentId, { costUsd: 0 });
    const teamLimit = (limit: { costUsd: number; tokens: number | null }) =>
      saveBudgetLimit(
        db,
        WORKSPACE,
        { kind: "team", teamId: who.teamId },
        limit,
      );
    await teamLimit({ costUsd: 1_000, tokens: null });
    await who.run(agentOwn(who.agentId));
    expect((await open(who)).opened).toMatchObject({
      outcome: "budget_exceeded",
      by: "account",
      owner: "agent",
    });

    await agentLimit(who.agentId, { costUsd: 1_000 });
    await teamLimit({ costUsd: 0, tokens: 0 });
    await who.run(agentKey(who.agentId));
    expect((await open(who)).opened).toEqual({ outcome: "created" });
    await who.run(web(crypto.randomUUID()));
    expect((await open(who)).opened).toEqual({ outcome: "created" });
    expect(await accountOf(who.teamId)).toBeUndefined();
  });

  test("a person's own limit and the workspace's limit for every person hold no call", async () => {
    const who = await sessionOf();
    const person = crypto.randomUUID();
    await db.insert(budgetLimits).values([
      {
        workspaceId: WORKSPACE,
        subject: "user",
        subjectId: person,
        costUsd: 0,
        tokens: 0,
      },
      {
        workspaceId: WORKSPACE,
        subject: "person_default",
        costUsd: 0,
        tokens: 0,
      },
    ]);
    await who.run(web(person));
    expect((await open(who)).opened).toEqual({ outcome: "created" });
    await who.run(personalKey(person));
    expect((await open(who)).opened).toEqual({ outcome: "created" });
    expect(await accountOf(person)).toBeUndefined();
  });

  test("an allowed Slack bot's mention is held to the whole budget, where the agent's own work has already stopped", async () => {
    const who = await sessionOf();
    await spend(who.agentId, { costUsd: 25, tokens: 0 });
    await agentLimit(who.agentId, { costUsd: 30 });
    await who.run(slackBot(who.agentId));
    const mention = await open(who);
    expect(mention.opened).toEqual({ outcome: "created" });
    expect((await reservationOf(mention.exchangeId))?.rootKind).toBe(
      "slack_bot",
    );
    await who.run(agentOwn(who.agentId));
    expect((await open(who)).opened).toMatchObject({
      outcome: "budget_exceeded",
      by: "account",
    });
    // 25 spent + 0.99804 held + 0.99804 reaches a budget of 26.5.
    await agentLimit(who.agentId, { costUsd: 26.5 });
    await who.run(slackBot(who.agentId));
    expect((await open(who)).opened).toMatchObject({
      outcome: "budget_exceeded",
      by: "account",
      owner: "agent",
    });
  });

  test("two sessions of one agent, a person's call and a key's at once: the budget holds one, never both", async () => {
    const one = await sessionOf();
    const two = await sessionOf({ of: one });
    // Room for one reserve of $0.99804, not for two.
    await agentLimit(one.agentId, { costUsd: 1.5 });
    await one.run(web(crypto.randomUUID()));
    await two.run(agentKey(one.agentId));
    const opened = await Promise.all([open(one), open(two)]);
    expect(opened.map((each) => each.opened.outcome).sort()).toEqual([
      "budget_exceeded",
      "created",
    ]);
    expect((await accountOf(one.agentId))?.reservedTokens).toBe(33_968);
  });

  test("a key's call of an agent whose team is archived, or gone, is counted on the agent's account", async () => {
    for (const team of ["archived", "none"] as const) {
      const who = await sessionOf({ team });
      await who.run(agentKey(who.agentId));
      const opened = await open(who);
      expect(opened.opened).toEqual({ outcome: "created" });
      expect(await rowOf(opened.exchangeId)).toMatchObject({
        budgetRootKind: "key",
        budgetAccountId: (await accountOf(who.agentId))?.id,
      });
      expect((await accountOf(who.agentId))?.reservedTokens).toBe(33_968);
    }
  });

  test("a session with no agent is counted on no account: a person's call runs, the agent's own work is refused", async () => {
    const who = await sessionOf({ noAgent: true });
    await who.run(web(crypto.randomUUID()));
    const asked = await open(who);
    expect(asked.budget).toEqual({ rootKind: "user", owner: null });
    expect(asked.opened).toEqual({ outcome: "created" });
    expect(await reservationOf(asked.exchangeId)).toMatchObject({
      rootKind: "user",
      accountId: null,
    });
    await who.run(agentOwn(who.agentId));
    expect((await open(who)).opened).toMatchObject({
      outcome: "budget_exceeded",
      by: "account",
      accountId: null,
      owner: null,
    });
    expect(await db.select().from(budgetAccounts)).toEqual([]);
  });

  test("a turn whose requester cannot be read is held on the session's limit alone, at an agent budget of 0 too", async () => {
    const who = await sessionOf();
    await agentLimit(who.agentId, { costUsd: 0, tokens: 0 });
    await who.run({
      requesterKind: null,
      requesterId: null,
      requesterAuth: null,
    });
    const opened = await open(who);
    expect(opened.budget).toBeUndefined();
    expect(opened.opened).toEqual({ outcome: "created" });
    expect(await reservationOf(opened.exchangeId)).toBeUndefined();
    expect(await db.select().from(budgetAccounts)).toEqual([]);
  });
});

describe("a reservation an older image held on a person's or a team's account", () => {
  // What that image passed the ledger for a person's turn and for a key's.
  const held = (owner: NonNullable<BudgetChoice["owner"]>): BudgetChoice => ({
    rootKind: owner.kind === "user" ? "user" : "key",
    owner,
  });

  test("is replayed on its own account and settled there, the agent's account untouched", async () => {
    const who = await sessionOf();
    const person = crypto.randomUUID();
    // An agent budget of 0: a new call of the agent would be refused.
    await agentLimit(who.agentId, { costUsd: 0, tokens: 0 });
    for (const [owner, ownerId, requester] of [
      [{ kind: "user", userId: person }, person, web(person)],
      [{ kind: "team", teamId: who.teamId }, who.teamId, agentKey(who.agentId)],
    ] as const) {
      await who.run(requester);
      const ids = {
        exchangeId: crypto.randomUUID(),
        sessionId: who.sessionId,
        attemptId: who.attemptId,
      };
      expect(
        await ledger().open({ ...ids, reserve: RESERVE, budget: held(owner) }),
      ).toEqual({ outcome: "created" });
      expect((await accountOf(ownerId))?.reservedTokens).toBe(33_968);

      // The same open again reads the account the reservation is on.
      const again = await open(who, ids.exchangeId);
      expect(again.budget).toEqual(held(owner));
      expect(again.opened).toEqual({ outcome: "open" });
      expect((await accountOf(ownerId))?.reservedTokens).toBe(33_968);

      await report(who, ids.exchangeId);
      expect(await accountOf(ownerId)).toMatchObject({
        ownerKind: owner.kind,
        spentCostUsd: 0.0084,
        spentTokens: 1_280,
        reservedCostUsd: 0,
        reservedTokens: 0,
      });
      expect((await reservationOf(ids.exchangeId))?.state).toBe("settled");
    }
    expect(await accountOf(who.agentId)).toBeUndefined();
  });

  test("is released on its own account", async () => {
    const who = await sessionOf();
    await who.run(agentKey(who.agentId));
    const call = {
      exchangeId: crypto.randomUUID(),
      sessionId: who.sessionId,
      attemptId: who.attemptId,
      reserve: RESERVE,
    };
    await ledger().open({
      ...call,
      budget: held({ kind: "team", teamId: who.teamId }),
    });
    expect(await ledger().release(call)).toBe("released");
    expect(await accountOf(who.teamId)).toMatchObject({
      ownerKind: "team",
      reservedCostUsd: 0,
      reservedTokens: 0,
      spentTokens: 0,
    });
    expect(await accountOf(who.agentId)).toBeUndefined();
  });

  test("a reservation on an agent's account is read back as the agent's, never as a team's", async () => {
    const who = await sessionOf();
    await who.run(agentKey(who.agentId));
    const first = await open(who);
    await who.run(web(crypto.randomUUID()));
    const again = await open(who, first.exchangeId);
    expect(again.budget).toEqual({
      rootKind: "key",
      owner: { kind: "agent", agentId: who.agentId },
    });
    expect(again.opened).toEqual({ outcome: "open" });
  });
});
