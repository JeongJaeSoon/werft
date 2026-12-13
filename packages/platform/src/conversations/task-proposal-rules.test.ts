import { describe, expect, test } from "bun:test";
import { TASK_PROPOSAL_STATE_VALUES } from "@werft-ai/contracts";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import {
  type OpenTaskWork,
  type RecordedTaskProposal,
  type TaskProposalThread,
  type TaskSplitRequest,
  taskProposalExpired,
  taskProposalExpiresAt,
  taskProposalResult,
  taskProposalSkip,
} from "./task-proposal-rules.ts";

describe("taskProposalResult", () => {
  test("reads each state and the started task's close as its result, literally", () => {
    const table = [
      ["open", null, null],
      ["open", "completed", null],
      // Started, its task not opened yet or not recorded: still started.
      ["started", null, "started"],
      ["started", "completed", "completed"],
      ["started", "failed", "failed"],
      ["started", "cancelled", "started"],
      ["started", "abandoned", "started"],
      ["expired", null, "expired"],
      ["withdrawn", null, null],
    ] as const;
    expect(
      table.map(([state, taskClosedReason]) =>
        taskProposalResult({ state, taskClosedReason, unanswered: false }),
      ),
    ).toEqual(table.map(([, , result]) => result));
  });

  test("an expired proposal no person answered is ignored; answered, or opened before replies were recorded, expired", () => {
    // The store reads `unanswered` as replies_recorded AND first_reply_at IS
    // NULL; only a person's post sets first_reply_at, a bot's never does.
    const table = [
      ["expired, no person's post", "expired", true, "ignored"],
      [
        "expired, a person answered (an unmentioned reply judged quiet too)",
        "expired",
        false,
        "expired",
      ],
      ["expired, only bots wrote", "expired", true, "ignored"],
      ["expired, an older release's row", "expired", false, "expired"],
      ["open, no one wrote yet", "open", true, null],
      ["started, no one wrote", "started", true, "started"],
      ["withdrawn, no one wrote", "withdrawn", true, null],
    ] as const;
    expect(
      table.map(([row, state, unanswered]) => [
        row,
        taskProposalResult({ state, taskClosedReason: null, unanswered }),
      ]),
    ).toEqual(table.map(([row, , , result]) => [row, result]));
  });
});

const T0 = new Date("2026-12-10T00:00:00.000Z").getTime();
const HERE: TaskProposalThread = {
  channelId: "C0HERE",
  threadTs: "1765324800.000100",
};
const SPLIT_TS = "1765328400.000900";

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
const sourceTsArb = fc.constantFrom(
  "1765324800.000100",
  "1765324900.000400",
  "1765325000.000500",
);
const proposalArb = (
  thread: fc.Arbitrary<TaskProposalThread>,
  sourceTs: fc.Arbitrary<string> = sourceTsArb,
) =>
  fc.record({
    thread,
    sourceTs,
    state: stateArb,
    openedAt: timeArb,
    expiresAt: timeArb,
  });
const workArb = (thread: fc.Arbitrary<TaskProposalThread>) =>
  fc.record({ thread, startedAt: timeArb });

function proposal(
  state: RecordedTaskProposal["state"],
  expiresAt: number,
  more: Partial<RecordedTaskProposal> = {},
): RecordedTaskProposal {
  return {
    thread: HERE,
    sourceTs: "1765324800.000100",
    state,
    openedAt: T0 - 3_600_000,
    expiresAt,
    ...more,
  };
}

function skip(input: {
  proposals: RecordedTaskProposal[];
  openWork?: OpenTaskWork[];
  signalAt?: number;
  now?: number;
  splitRequest?: TaskSplitRequest | null;
}) {
  return taskProposalSkip({
    thread: HERE,
    signalAt: input.signalAt ?? T0,
    now: input.now ?? T0,
    proposals: input.proposals,
    openWork: input.openWork ?? [],
    splitRequest: input.splitRequest ?? null,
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
          proposal("open", T0 + 86_400_000, {
            thread: { channelId: "C0HERE", threadTs: "1765324800.000200" },
          }),
          proposal("open", T0 + 86_400_000, {
            thread: { channelId: "C0OTHER", threadTs: "1765324800.000100" },
          }),
          proposal("expired", T0 + 1, {
            thread: { channelId: "C0OTHER", threadTs: "1765324800.000100" },
          }),
        ],
        openWork: [
          {
            thread: { channelId: "C0HERE", threadTs: "1765324999.000300" },
            startedAt: T0,
          },
          {
            thread: { channelId: "C0THIRD", threadTs: "1765324800.000100" },
            startedAt: T0,
          },
        ],
      }),
    ).toBeNull();
    assertProperty(
      fc.property(
        fc.array(proposalArb(otherThreadArb), { maxLength: 8 }),
        fc.array(workArb(otherThreadArb), { maxLength: 4 }),
        timeArb,
        timeArb,
        (proposals, openWork, signalAt, now) => {
          expect(skip({ proposals, openWork, signalAt, now })).toBeNull();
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
        timeArb,
        (proposals, startedAt, signalAt, now) => {
          expect(
            skip({
              proposals,
              openWork: [{ thread: HERE, startedAt }],
              signalAt,
              now,
            }),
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
          const open = proposal("open", T0 + ahead);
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
          proposal("started", T0 + 86_400_000),
          proposal("withdrawn", T0 + 86_400_000),
        ],
      }),
    ).toBeNull();
  });

  test("after an expired proposal only a message posted at or after its expiry is a new signal", () => {
    const expired = proposal("expired", T0);
    const now = T0 + 3_600_000;
    expect(skip({ proposals: [expired], signalAt: T0 - 1, now })).toBe(
      "expired_without_new_signal",
    );
    expect(skip({ proposals: [expired], signalAt: T0, now })).toBeNull();
    expect(skip({ proposals: [expired], signalAt: T0 + 1, now })).toBeNull();
  });

  test("a row still open at its expiry counts as expired: 1 ms before it is open, at it an old message is no new signal", () => {
    const stale = proposal("open", T0 + 86_400_000);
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
      proposal("expired", T0),
      proposal("expired", T0 + 7_200_000),
    ];
    expect(
      skip({ proposals, signalAt: T0 + 3_600_000, now: T0 + 9_000_000 }),
    ).toBe("expired_without_new_signal");
    expect(
      skip({ proposals, signalAt: T0 + 7_200_000, now: T0 + 9_000_000 }),
    ).toBeNull();
  });
});

describe("task proposal skip, a split request in the thread", () => {
  const open = proposal("open", T0 + 86_400_000, { openedAt: T0 });
  const work: OpenTaskWork = { thread: HERE, startedAt: T0 };
  const split = (
    postedAt: number,
    kind: "person" | "bot" = "person",
  ): TaskSplitRequest => ({ ts: SPLIT_TS, postedAt, author: { kind } });

  test("a person's request posted 1 ms after the open proposal and work lets a new proposal through", () => {
    expect(skip({ proposals: [open], splitRequest: split(T0 + 1) })).toBeNull();
    expect(
      skip({ proposals: [], openWork: [work], splitRequest: split(T0 + 1) }),
    ).toBeNull();
    expect(
      skip({
        proposals: [open],
        openWork: [work],
        splitRequest: split(T0 + 1),
      }),
    ).toBeNull();
  });

  test("a bot's request, an agent's included, changes nothing", () => {
    expect(
      skip({ proposals: [open], splitRequest: split(T0 + 1, "bot") }),
    ).toBe("open_proposal");
    expect(
      skip({
        proposals: [],
        openWork: [work],
        splitRequest: split(T0 + 1, "bot"),
      }),
    ).toBe("open_work");
  });

  test("a request posted at or before the proposal opened or the work started changes nothing", () => {
    expect(skip({ proposals: [open], splitRequest: split(T0) })).toBe(
      "open_proposal",
    );
    expect(skip({ proposals: [open], splitRequest: split(T0 - 1) })).toBe(
      "open_proposal",
    );
    expect(
      skip({ proposals: [], openWork: [work], splitRequest: split(T0) }),
    ).toBe("open_work");
    expect(
      skip({
        proposals: [open],
        openWork: [{ thread: HERE, startedAt: T0 + 5 }],
        splitRequest: split(T0 + 1),
      }),
    ).toBe("open_work");
  });

  test("a request a proposal in this thread was already made from changes nothing, even one read as opened before it", () => {
    const fromIt = proposal("open", T0 + 86_400_000, {
      openedAt: T0 - 1,
      sourceTs: SPLIT_TS,
    });
    expect(skip({ proposals: [fromIt], splitRequest: split(T0) })).toBe(
      "open_proposal",
    );
    expect(
      skip({
        proposals: [{ ...fromIt, state: "withdrawn" }, open],
        splitRequest: split(T0 + 1),
      }),
    ).toBe("open_proposal");
    expect(
      skip({
        proposals: [
          {
            ...fromIt,
            thread: { channelId: "C0OTHER", threadTs: HERE.threadTs },
          },
          open,
        ],
        splitRequest: split(T0 + 1),
      }),
    ).toBeNull();
  });

  test("a person's request after everything in this thread and made into no proposal there is let through, whatever there is", () => {
    assertProperty(
      fc.property(
        fc.array(proposalArb(threadArb), { maxLength: 8 }),
        fc.array(workArb(threadArb), { maxLength: 4 }),
        fc.integer({ min: 1, max: 86_400_000 }),
        timeArb,
        timeArb,
        (proposals, openWork, after, signalAt, now) => {
          const latest = Math.max(
            T0 - 3 * 86_400_000,
            ...proposals
              .filter((p) => p.thread.threadTs === HERE.threadTs)
              .map((p) => p.openedAt),
            ...openWork
              .filter((w) => w.thread.threadTs === HERE.threadTs)
              .map((w) => w.startedAt),
          );
          expect(
            skip({
              proposals,
              openWork,
              signalAt,
              now,
              splitRequest: split(latest + after),
            }),
          ).toBeNull();
        },
      ),
    );
  });

  test("a bot's request gives what no request gives", () => {
    assertProperty(
      fc.property(
        fc.array(proposalArb(threadArb), { maxLength: 8 }),
        fc.array(workArb(threadArb), { maxLength: 4 }),
        timeArb,
        timeArb,
        timeArb,
        (proposals, openWork, postedAt, signalAt, now) => {
          expect(
            skip({
              proposals,
              openWork,
              signalAt,
              now,
              splitRequest: split(postedAt, "bot"),
            }),
          ).toBe(skip({ proposals, openWork, signalAt, now }));
        },
      ),
    );
  });

  test("a person's request posted at or before some proposal or work in this thread gives what no request gives", () => {
    assertProperty(
      fc.property(
        fc.array(proposalArb(threadArb), { maxLength: 8 }),
        fc.array(workArb(threadArb), { maxLength: 4 }),
        fc.oneof(
          proposalArb(fc.constant(HERE)).map((p) => ({
            proposals: [p],
            openWork: [] as OpenTaskWork[],
            at: p.openedAt,
          })),
          workArb(fc.constant(HERE)).map((w) => ({
            proposals: [] as RecordedTaskProposal[],
            openWork: [w],
            at: w.startedAt,
          })),
        ),
        fc.integer({ min: 0, max: 86_400_000 }),
        timeArb,
        timeArb,
        (proposals, openWork, later, before, signalAt, now) => {
          const all = {
            proposals: [...proposals, ...later.proposals],
            openWork: [...openWork, ...later.openWork],
            signalAt,
            now,
          };
          expect(skip({ ...all, splitRequest: split(later.at - before) })).toBe(
            skip(all),
          );
        },
      ),
      {
        examples: [
          [[], [], { proposals: [open], openWork: [], at: T0 }, 0, T0, T0],
          [[], [], { proposals: [], openWork: [work], at: T0 }, 0, T0, T0],
        ],
      },
    );
  });

  test("a person's request a proposal in this thread was made from gives what no request gives, however late it was posted", () => {
    assertProperty(
      fc.property(
        fc.array(proposalArb(threadArb), { maxLength: 8 }),
        fc.array(workArb(threadArb), { maxLength: 4 }),
        proposalArb(fc.constant(HERE), fc.constant(SPLIT_TS)),
        timeArb,
        timeArb,
        (proposals, openWork, fromIt, signalAt, now) => {
          const all = {
            proposals: [...proposals, fromIt],
            openWork,
            signalAt,
            now,
          };
          expect(
            skip({ ...all, splitRequest: split(T0 + 30 * 86_400_000) }),
          ).toBe(skip(all));
        },
      ),
    );
  });
});
