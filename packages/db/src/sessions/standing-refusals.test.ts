import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { ALLOW_WITHDRAWN } from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import * as schema from "../schema.ts";
import { pendingRequests, turnContinuations, turns } from "../schema.ts";
import { queuedSession } from "../testing/sessions.ts";
import { fixtureRelease } from "../testing/spec-pins.ts";
import { START_FRESH_RERUN_REASON } from "./recovery-control.ts";
import { standingRefusals } from "./standing-refusals.ts";

const HASH = "c".repeat(64);
const OTHER = "d".repeat(64);
const DENY = { kind: "permission", decision: "deny" };
const ALLOW = { kind: "permission", decision: "allow" };
const DENIED = [{ input_hash: HASH, outcome: "denied" as const }];
const EXPIRED = [{ input_hash: HASH, outcome: "expired" as const }];

const START = Date.now() - 60_000;
/** Seconds after the first turn was handed over. */
const at = (seconds: number) => new Date(START + seconds * 1_000);

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let sessionId: string;
/** A person's message started it. */
let first: typeof turns.$inferSelect;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  sessionId = await newSession();
  first = await handedOver({ sentByPerson: true });
});

afterEach(async () => {
  await client.close();
});

const newSession = async () =>
  queuedSession(db, {
    principal: testCaller(crypto.randomUUID()),
    agentReleaseId: await fixtureRelease(db),
  });

/** The session's first turn, handed over. */
async function handedOver(values: Partial<typeof turns.$inferInsert>) {
  const [turn] = await db
    .update(turns)
    .set({ deliveryStartedAt: at(0), ...values })
    .where(eq(turns.sessionId, sessionId))
    .returning();
  if (!turn) throw new Error("no first turn");
  return turn;
}

async function nextTurn(values: Partial<typeof turns.$inferInsert> = {}) {
  const [turn] = await db
    .insert(turns)
    .values({
      sessionId,
      sequence: first.sequence + 1,
      message: "next",
      status: "running",
      deliveryStartedAt: at(10),
      ...values,
    })
    .returning();
  if (!turn) throw new Error("no turn");
  return turn;
}

async function asked(
  turnId: number,
  row: Partial<typeof pendingRequests.$inferInsert> = {},
  payload: object = {},
) {
  await db.insert(pendingRequests).values({
    requestId: `req_${crypto.randomUUID()}`,
    sessionId,
    turnId,
    attemptId: "a1",
    kind: "permission",
    payload: {
      kind: "permission",
      tool: "Bash",
      input: {},
      classifier: { verdict: "blocked", reason: "risky" },
      ...payload,
    },
    inputHash: HASH,
    expiresAt: new Date(Date.now() + 60_000),
    answer: DENY,
    answeredAt: at(1),
    ...row,
  });
}

const carries = (turnId: number, parkedTurnId: number) =>
  db.insert(turnContinuations).values({ turnId, parkedTurnId });

describe("what stands", () => {
  const past = new Date(Date.now() - 1_000);

  test.each([
    ["a denied call", {}, DENIED],
    [
      "one nobody answered in time",
      { answer: null, settledOutcome: "expired" },
      EXPIRED,
    ],
    [
      "one past its time that its worker has not reported yet",
      { answer: null, expiresAt: past },
      EXPIRED,
    ],
    [
      "one past its time as what it waited for was called off",
      {
        answer: null,
        settledOutcome: "cancelled",
        expiresAt: past,
        settledAt: past,
      },
      EXPIRED,
    ],
    [
      "a denied call whose turn was called off before the denial reached it",
      { settledOutcome: "cancelled", settledAt: past },
      DENIED,
    ],
  ] as const)("%s, as what it was", async (_, row, stands) => {
    await asked(first.id, row);
    expect(await standingRefusals(db, first)).toEqual([...stands]);
  });

  test.each([
    ["an allowed call", { answer: ALLOW }, {}],
    [
      "one allowed whose time has passed",
      { answer: ALLOW, expiresAt: past },
      {},
    ],
    [
      "a call whose request was cancelled",
      {
        answer: null,
        settledOutcome: "cancelled",
        expiresAt: past,
        settledAt: new Date(past.getTime() - 1),
      },
      {},
    ],
    ["a call still waiting", { answer: null }, {}],
    ["an ordinary card's denial", {}, { classifier: undefined }],
  ])("not %s", async (_, row, payload) => {
    await asked(first.id, row, payload);
    expect(await standingRefusals(db, first)).toBeUndefined();
  });

  test("one asked under other settings or MCP servers stands: only an allow is bound to them", async () => {
    await asked(first.id, {}, { policy_digest: "e".repeat(64) });
    await asked(first.id, { inputHash: OTHER, answer: ALLOW });
    expect(await standingRefusals(db, first)).toEqual(DENIED);
  });

  test("each call once, a denial over an expiry of the same one", async () => {
    await asked(first.id, { inputHash: OTHER });
    await asked(first.id, { answer: null, settledOutcome: "expired" });
    await asked(first.id);
    expect(await standingRefusals(db, first)).toEqual([
      ...DENIED,
      { input_hash: OTHER, outcome: "denied" },
    ]);
  });

  test("not another session's", async () => {
    await asked(first.id);
    sessionId = await newSession();
    const other = await handedOver({});
    expect(await standingRefusals(db, other)).toBeUndefined();
  });
});

describe("which turn ends the refusals before it", () => {
  test.each([
    ["a message a person sent", { sentByPerson: true }],
    ["a person's mention handed on", { fromPersonMessage: true }],
    [
      "one told of a cut turn that left a trace",
      {
        sentByPerson: true,
        prependedTurn: 1,
        prependSkipReason: "left_trace" as const,
      },
    ],
  ])("%s does", async (_, flags) => {
    await asked(first.id);
    const turn = await nextTurn(flags);
    expect(await standingRefusals(db, turn)).toBeUndefined();
    await asked(turn.id);
    expect(await standingRefusals(db, turn)).toEqual(DENIED);
  });

  test.each([
    ["a key's, a bot's, a routine's or the agent's own", {}],
    [
      "the platform's own retry of a person's turn",
      { sentByPerson: true, prependedTurn: 1, prependSkipReason: "retry" },
    ],
    [
      "a person's [Continue]",
      {
        sentByPerson: true,
        prependedTurn: 1,
        prependSkipReason: "continuation",
      },
    ],
  ] as const)("%s does not", async (_, flags) => {
    await asked(first.id);
    expect(await standingRefusals(db, await nextTurn(flags))).toEqual(DENIED);
  });

  test("the turn that carries a parked one on does not, though a person's answer brought it", async () => {
    // Asked before the turn that parked, so not found by what is carried on.
    await asked(first.id);
    const parked = await nextTurn();
    const turn = await nextTurn({
      sequence: first.sequence + 2,
      sentByPerson: true,
      deliveryStartedAt: at(20),
    });
    await carries(turn.id, parked.id);
    expect(await standingRefusals(db, turn)).toEqual(DENIED);
  });

  /** `turnId` as a start_fresh decision leaves it, run again as `rerunTurn`. */
  const runAgainAs = (turnId: number, rerunTurn?: number) =>
    db
      .update(turns)
      .set({
        status: "cancelled",
        terminalReason: START_FRESH_RERUN_REASON,
        resultJson: {
          operator_decision: {
            decision: "start_fresh",
            evidence_ref: null,
            reason: "again",
            rerun_turn: rerunTurn,
          },
        },
      })
      .where(eq(turns.id, turnId));

  test("a message run again by a start_fresh decision does not", async () => {
    const { message } = first;
    await asked(first.id);
    const before = await nextTurn({ sentByPerson: true, message });
    await runAgainAs(first.id, first.sequence + 2);
    expect(await standingRefusals(db, before)).toBeUndefined();
    await asked(before.id, { answeredAt: at(11) });
    const again = await nextTurn({
      sequence: first.sequence + 2,
      sentByPerson: true,
      message,
      deliveryStartedAt: at(20),
    });
    expect(await standingRefusals(db, again)).toEqual(DENIED);
    const anew = await nextTurn({
      sequence: first.sequence + 3,
      sentByPerson: true,
      message,
      deliveryStartedAt: at(30),
    });
    expect(await standingRefusals(db, anew)).toBeUndefined();
  });

  test("a rerun is told by its own session's decision; one that ran nothing again names none", async () => {
    const here = sessionId;
    sessionId = await newSession();
    const elsewhere = await handedOver({});
    await runAgainAs(elsewhere.id, first.sequence + 1);
    sessionId = here;
    await asked(first.id);
    await runAgainAs(first.id);
    const turn = await nextTurn({ sentByPerson: true });
    expect(await standingRefusals(db, turn)).toBeUndefined();
  });

  test("a person's message still in the queue does not", async () => {
    await asked(first.id);
    await nextTurn({
      sentByPerson: true,
      status: "queued",
      deliveryStartedAt: null,
    });
    const turn = await nextTurn({ sequence: first.sequence + 2 });
    expect(await standingRefusals(db, turn)).toEqual(DENIED);
  });

  test("a message handed over does, though another is still in the queue", async () => {
    await asked(first.id);
    const message = await nextTurn({ sentByPerson: true });
    await nextTurn({
      sequence: first.sequence + 2,
      sentByPerson: true,
      status: "queued",
      deliveryStartedAt: null,
    });
    expect(await standingRefusals(db, message)).toBeUndefined();
  });

  test("a message queued before the turn a park went on in, and handed over after it, does", async () => {
    const message = await nextTurn({
      sentByPerson: true,
      status: "queued",
      deliveryStartedAt: null,
    });
    const carrying = await nextTurn({ sequence: first.sequence + 2 });
    await carries(carrying.id, first.id);
    await asked(carrying.id);
    await db
      .update(turns)
      .set({ deliveryStartedAt: at(20) })
      .where(eq(turns.id, message.id));
    expect(await standingRefusals(db, message)).toBeUndefined();
  });

  test("a turn that carries on one parked before a person's message keeps that turn's, and no other's from then", async () => {
    await asked(first.id);
    const parked = await nextTurn({ deliveryStartedAt: at(5) });
    await asked(parked.id, { inputHash: OTHER });
    await nextTurn({ sequence: first.sequence + 2, sentByPerson: true });
    const carrying = await nextTurn({
      sequence: first.sequence + 3,
      deliveryStartedAt: at(20),
    });
    await carries(carrying.id, parked.id);
    expect(await standingRefusals(db, carrying)).toEqual([
      { input_hash: OTHER, outcome: "denied" },
    ]);
  });

  describe("by when it was given", () => {
    const WITHDRAWN = [{ input_hash: HASH, outcome: "withdrawn" as const }];
    const withdrawn = { answer: ALLOW, settledReason: ALLOW_WITHDRAWN };
    /** A person's message at 10, another turn at 30, a person's again at 40. */
    async function stands(row: Partial<typeof pendingRequests.$inferInsert>) {
      await asked(first.id, row);
      const after: Awaited<ReturnType<typeof standingRefusals>>[] = [];
      for (const [index, [seconds, sentByPerson]] of (
        [
          [10, true],
          [30, false],
          [40, true],
        ] as const
      ).entries()) {
        const turn = await nextTurn({
          sequence: first.sequence + 1 + index,
          sentByPerson,
          deliveryStartedAt: at(seconds),
        });
        after.push(await standingRefusals(db, turn));
      }
      // The first was handed over before the refusal, or as it came.
      return after.slice(1);
    }

    test.each([
      ["denied", { answeredAt: at(20) }, DENIED],
      [
        "left to expire",
        { answer: null, settledOutcome: "expired", expiresAt: at(20) },
        EXPIRED,
      ],
      [
        "past its time unreported",
        { answer: null, expiresAt: at(20) },
        EXPIRED,
      ],
      [
        "allowed, and that allow withdrawn",
        { ...withdrawn, settledAt: at(20) },
        WITHDRAWN,
      ],
    ] as const)(
      "%s, it stands until a person's next message",
      async (_, row, refusals) => {
        expect(await stands(row)).toEqual([[...refusals], undefined]);
      },
    );

    test.each([
      ["denied", { answeredAt: at(10) }, DENIED],
      [
        "expired",
        { answer: null, settledOutcome: "expired", expiresAt: at(10) },
        EXPIRED,
      ],
      ["withdrawn", { ...withdrawn, settledAt: at(10) }, WITHDRAWN],
    ] as const)(
      "%s at the very time a message was handed over, it stands",
      async (_, row, refusals) => {
        expect(await stands(row)).toEqual([[...refusals], undefined]);
      },
    );

    test.each([
      ["denied", { answeredAt: at(9) }],
      [
        "expired",
        { answer: null, settledOutcome: "expired", expiresAt: at(9) },
      ],
      ["withdrawn", { ...withdrawn, settledAt: at(9) }],
    ] as const)(
      "%s before a message was handed over, it ends",
      async (_, row) => {
        expect(await stands(row)).toEqual([undefined, undefined]);
      },
    );

    test("withdrawn, with its request not settled yet, it stands", async () => {
      expect(await stands(withdrawn)).toEqual([WITHDRAWN, WITHDRAWN]);
    });
  });

  test("in a session no person wrote to, as a routine's run, none does: every turn's stand", async () => {
    first = await handedOver({ sentByPerson: false });
    await asked(first.id);
    expect(await standingRefusals(db, await nextTurn())).toEqual(DENIED);
  });
});
