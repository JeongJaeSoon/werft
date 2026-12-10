import { describe, expect, test } from "bun:test";
import { TASK_PROPOSAL_STATE_VALUES } from "@werft-ai/contracts";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import {
  type RecordedTaskProposal,
  type TaskProposalThread,
  taskProposalExpired,
  taskProposalExpiresAt,
  taskProposalSkip,
} from "./task-proposal-rules.ts";

const T0 = new Date("2026-12-10T00:00:00.000Z").getTime();
const HERE: TaskProposalThread = {
  channelId: "C0HERE",
  threadTs: "1765324800.000100",
};

const threadArb = fc.record({
  channelId: fc.constantFrom("C0HERE", "C0OTHER", "C0THIRD"),
  threadTs: fc.constantFrom(
    "1765324800.000100",
    "1765324800.000200",
    "1765324999.000300",
  ),
});
const otherThreadArb = threadArb.filter(
  (t) => !(t.channelId === HERE.channelId && t.threadTs === HERE.threadTs),
);
const stateArb = fc.constantFrom(...TASK_PROPOSAL_STATE_VALUES);
const timeArb = fc.integer({
  min: T0 - 3 * 86_400_000,
  max: T0 + 3 * 86_400_000,
});
const proposalArb = (thread: fc.Arbitrary<TaskProposalThread>) =>
  fc.record({ thread, state: stateArb, expiresAt: timeArb });

function skip(input: {
  proposals: RecordedTaskProposal[];
  openWorkThreads?: TaskProposalThread[];
  signalAt?: number;
  now?: number;
}) {
  return taskProposalSkip({
    thread: HERE,
    signalAt: input.signalAt ?? T0,
    now: input.now ?? T0,
    proposals: input.proposals,
    openWorkThreads: input.openWorkThreads ?? [],
  });
}

describe("task proposal expiry", () => {
  test("by default a proposal opened at T0 expires at exactly T0 + 24 h", () => {
    expect(taskProposalExpiresAt({ openedAt: T0 })).toBe(T0 + 86_400_000);
    expect(taskProposalExpiresAt({ openedAt: T0, openForMs: 3_600_000 })).toBe(
      T0 + 3_600_000,
    );
  });

  test("at 24 h less 1 ms it is open; at exactly 24 h and 1 ms past it is expired", () => {
    const expiresAt = taskProposalExpiresAt({ openedAt: T0 });
    expect(taskProposalExpired({ expiresAt, now: T0 + 86_399_999 })).toBe(
      false,
    );
    expect(taskProposalExpired({ expiresAt, now: T0 + 86_400_000 })).toBe(true);
    expect(taskProposalExpired({ expiresAt, now: T0 + 86_400_001 })).toBe(true);
  });

  test("any time before the default 24 h is open, and any time from it on is expired", () => {
    assertProperty(
      fc.property(
        timeArb,
        fc.integer({ min: 0, max: 86_399_999 }),
        (openedAt, age) => {
          const expiresAt = taskProposalExpiresAt({ openedAt });
          expect(taskProposalExpired({ expiresAt, now: openedAt + age })).toBe(
            false,
          );
        },
      ),
      {
        examples: [
          [T0, 0],
          [T0, 86_399_999],
        ],
      },
    );
    assertProperty(
      fc.property(
        timeArb,
        fc.integer({ min: 86_400_000, max: 30 * 86_400_000 }),
        (openedAt, age) => {
          const expiresAt = taskProposalExpiresAt({ openedAt });
          expect(taskProposalExpired({ expiresAt, now: openedAt + age })).toBe(
            true,
          );
        },
      ),
      {
        examples: [
          [T0, 86_400_000],
          [T0, 86_400_001],
        ],
      },
    );
  });
});

describe("task proposal skip, one thread only", () => {
  test("an open proposal or open work in another thread never stands in the way of this thread", () => {
    expect(
      skip({
        proposals: [
          {
            thread: { channelId: "C0HERE", threadTs: "1765324800.000200" },
            state: "open",
            expiresAt: T0 + 86_400_000,
          },
          {
            thread: { channelId: "C0OTHER", threadTs: "1765324800.000100" },
            state: "open",
            expiresAt: T0 + 86_400_000,
          },
          {
            thread: { channelId: "C0OTHER", threadTs: "1765324800.000100" },
            state: "expired",
            expiresAt: T0 + 1,
          },
        ],
        openWorkThreads: [
          { channelId: "C0HERE", threadTs: "1765324999.000300" },
          { channelId: "C0THIRD", threadTs: "1765324800.000100" },
        ],
      }),
    ).toBeNull();
    assertProperty(
      fc.property(
        fc.array(proposalArb(otherThreadArb), { maxLength: 8 }),
        fc.array(otherThreadArb, { maxLength: 4 }),
        timeArb,
        timeArb,
        (proposals, openWorkThreads, signalAt, now) => {
          expect(
            skip({ proposals, openWorkThreads, signalAt, now }),
          ).toBeNull();
        },
      ),
    );
  });

  test("open work in this thread is skipped whatever proposals there are", () => {
    assertProperty(
      fc.property(
        fc.array(proposalArb(threadArb), { maxLength: 8 }),
        timeArb,
        timeArb,
        (proposals, signalAt, now) => {
          expect(
            skip({ proposals, openWorkThreads: [HERE], signalAt, now }),
          ).toBe("open_work");
        },
      ),
    );
  });

  test("an open proposal in this thread not yet at its expiry is skipped as open, whatever else is there", () => {
    assertProperty(
      fc.property(
        fc.array(proposalArb(threadArb), { maxLength: 8 }),
        fc.integer({ min: 1, max: 86_400_000 }),
        timeArb,
        (others, ahead, signalAt) => {
          const open = {
            thread: HERE,
            state: "open" as const,
            expiresAt: T0 + ahead,
          };
          expect(
            skip({ proposals: [...others, open], signalAt, now: T0 }),
          ).toBe("open_proposal");
        },
      ),
    );
  });

  test("started and withdrawn proposals in this thread do not stand in the way", () => {
    expect(
      skip({
        proposals: [
          { thread: HERE, state: "started", expiresAt: T0 + 86_400_000 },
          { thread: HERE, state: "withdrawn", expiresAt: T0 + 86_400_000 },
        ],
      }),
    ).toBeNull();
  });

  test("after an expired proposal only a message posted at or after its expiry is a new signal", () => {
    const expired = { thread: HERE, state: "expired" as const, expiresAt: T0 };
    const now = T0 + 3_600_000;
    expect(skip({ proposals: [expired], signalAt: T0 - 1, now })).toBe(
      "expired_without_new_signal",
    );
    expect(skip({ proposals: [expired], signalAt: T0, now })).toBeNull();
    expect(skip({ proposals: [expired], signalAt: T0 + 1, now })).toBeNull();
  });

  test("a row still open at its expiry counts as expired: 1 ms before it is open, at it an old message is no new signal", () => {
    const stale = {
      thread: HERE,
      state: "open" as const,
      expiresAt: T0 + 86_400_000,
    };
    expect(
      skip({ proposals: [stale], signalAt: T0, now: T0 + 86_399_999 }),
    ).toBe("open_proposal");
    expect(
      skip({ proposals: [stale], signalAt: T0, now: T0 + 86_400_000 }),
    ).toBe("expired_without_new_signal");
    expect(
      skip({
        proposals: [stale],
        signalAt: T0 + 86_400_000,
        now: T0 + 86_400_000,
      }),
    ).toBeNull();
  });

  test("the latest expiry in this thread decides what is new", () => {
    const proposals: RecordedTaskProposal[] = [
      { thread: HERE, state: "expired", expiresAt: T0 },
      { thread: HERE, state: "expired", expiresAt: T0 + 7_200_000 },
    ];
    expect(
      skip({ proposals, signalAt: T0 + 3_600_000, now: T0 + 9_000_000 }),
    ).toBe("expired_without_new_signal");
    expect(
      skip({ proposals, signalAt: T0 + 7_200_000, now: T0 + 9_000_000 }),
    ).toBeNull();
  });
});
