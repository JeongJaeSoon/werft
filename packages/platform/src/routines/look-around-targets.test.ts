import { describe, expect, test } from "bun:test";
import {
  type LookAroundItem,
  type LookAroundTargetKey,
  TASK_PROPOSAL_STATE_VALUES,
} from "@werft-ai/contracts";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import {
  type LookAroundOpenWork,
  type LookAroundProposal,
  lookAroundProposalSkip,
  lookAroundTargetKey,
} from "./look-around-targets.ts";

const T0 = Date.UTC(2026, 11, 15, 0, 0, 0);
const DAY = 86_400_000;

const ISSUE_7 = lookAroundTargetKey("repo-app", { kind: "issue", number: 7 });
const ISSUE_8 = lookAroundTargetKey("repo-app", { kind: "issue", number: 8 });
const OTHER_REPO_ISSUE_7 = lookAroundTargetKey("repo-docs", {
  kind: "issue",
  number: 7,
});

function skip({
  changedAt = T0,
  undated = "",
  ...input
}: Partial<Parameters<typeof lookAroundProposalSkip>[0]> & {
  changedAt?: number;
  undated?: string | null;
}): ReturnType<typeof lookAroundProposalSkip> {
  return lookAroundProposalSkip({
    target: ISSUE_7,
    change: { at: changedAt, undated },
    now: T0,
    proposals: [],
    openWork: [],
    ...input,
  });
}

function proposal(
  state: LookAroundProposal["state"],
  expiresAt: number,
  target: LookAroundTargetKey = ISSUE_7,
  startedAt: number | null = null,
  undated: string | null = "",
): LookAroundProposal {
  return { target, state, expiresAt, startedAt, undated };
}

describe("lookAroundTargetKey", () => {
  test("the same issue number in another place is another target", () => {
    expect(OTHER_REPO_ISSUE_7).not.toBe(ISSUE_7);
    expect(ISSUE_8).not.toBe(ISSUE_7);
  });

  test("an issue and a pull request of one place with one number are one target", () => {
    expect(
      lookAroundTargetKey("repo-app", { kind: "pull_request", number: 7 }),
    ).toBe(ISSUE_7);
  });

  test("a workflow, a task and a connector item named alike are three targets", () => {
    const keys = [
      lookAroundTargetKey("place", { kind: "workflow", name: "ci" }),
      lookAroundTargetKey("place", { kind: "task", taskId: "ci" }),
      lookAroundTargetKey("place", { kind: "connector_item", id: "ci" }),
    ];
    expect(new Set(keys).size).toBe(3);
  });

  test("a place id holding the separator does not run into the item", () => {
    expect(
      lookAroundTargetKey('a","number', { kind: "workflow", name: "1" }),
    ).not.toBe(lookAroundTargetKey("a", { kind: "workflow", name: '",1' }));
    expect(
      lookAroundTargetKey("x,workflow", { kind: "workflow", name: "y" }),
    ).not.toBe(
      lookAroundTargetKey("x", { kind: "workflow", name: "workflow,y" }),
    );
  });

  test("an empty place id, an empty name and a number that is not a whole number above zero are refused", () => {
    const bad: [string, LookAroundItem][] = [
      ["", { kind: "issue", number: 1 }],
      ["repo-app", { kind: "issue", number: 0 }],
      ["repo-app", { kind: "pull_request", number: -3 }],
      ["repo-app", { kind: "issue", number: 1.5 }],
      ["repo-app", { kind: "issue", number: Number.NaN }],
      ["repo-app", { kind: "workflow", name: "" }],
      ["repo-app", { kind: "task", taskId: "" }],
      ["repo-app", { kind: "connector_item", id: "" }],
    ];
    for (const [sourceId, item] of bad) {
      expect(() => lookAroundTargetKey(sourceId, item)).toThrow(
        "look-around target",
      );
    }
  });

  test("two keys are equal exactly when the place and the item are", () => {
    const itemArb: fc.Arbitrary<LookAroundItem> = fc.oneof(
      fc.record({
        kind: fc.constant("issue" as const),
        number: fc.integer({ min: 1, max: 4 }),
      }),
      fc.record({
        kind: fc.constant("workflow" as const),
        name: fc.constantFrom("ci", "1", '"', ","),
      }),
      fc.record({
        kind: fc.constant("task" as const),
        taskId: fc.constantFrom("ci", "1"),
      }),
    );
    const placeArb = fc.constantFrom("repo-app", "repo-docs", "a,b", '"');
    assertProperty(
      fc.property(placeArb, itemArb, placeArb, itemArb, (pa, ia, pb, ib) => {
        const same = pa === pb && JSON.stringify(ia) === JSON.stringify(ib);
        expect(
          lookAroundTargetKey(pa, ia) === lookAroundTargetKey(pb, ib),
        ).toBe(same);
      }),
    );
  });
});

describe("lookAroundProposalSkip, literally", () => {
  test("an open proposal on the target is skipped", () => {
    expect(skip({ proposals: [proposal("open", T0 + DAY)] })).toBe(
      "open_proposal",
    );
  });

  test("open work on the target is skipped, before an open proposal", () => {
    expect(skip({ openWork: [{ target: ISSUE_7 }] })).toBe("open_work");
    expect(
      skip({
        openWork: [{ target: ISSUE_7 }],
        proposals: [proposal("open", T0 + DAY)],
      }),
    ).toBe("open_work");
  });

  test("after an expired proposal, a target that did not change is skipped", () => {
    expect(
      skip({
        proposals: [proposal("expired", T0 - DAY)],
        changedAt: T0 - 2 * DAY,
      }),
    ).toBe("expired_without_change");
  });

  test("after an expired proposal, a target that changed later goes ahead", () => {
    expect(
      skip({
        proposals: [proposal("expired", T0 - DAY)],
        changedAt: T0 - DAY + 1,
      }),
    ).toBeNull();
  });

  test("an open proposal and open work on another target do not stand in the way", () => {
    expect(
      skip({
        proposals: [proposal("open", T0 + DAY, ISSUE_8)],
        openWork: [{ target: ISSUE_8 }],
      }),
    ).toBeNull();
  });

  test("the same issue number in another place does not stand in the way", () => {
    expect(
      skip({
        proposals: [
          proposal("open", T0 + DAY, OTHER_REPO_ISSUE_7),
          proposal("expired", T0 - DAY, OTHER_REPO_ISSUE_7),
        ],
        openWork: [{ target: OTHER_REPO_ISSUE_7 }],
        changedAt: T0 - 2 * DAY,
      }),
    ).toBeNull();
  });

  test("a withdrawn proposal does not stand in the way", () => {
    expect(
      skip({
        proposals: [
          proposal("withdrawn", T0 + DAY),
          proposal("withdrawn", T0 - DAY),
        ],
        changedAt: T0 - 2 * DAY,
      }),
    ).toBeNull();
  });

  test("after a started proposal, a target is skipped until it changes later than the latest start, whenever the proposal would have expired", () => {
    const proposals = [
      proposal("started", T0 + DAY, ISSUE_7, T0 - DAY),
      proposal("started", T0 - DAY, ISSUE_7, T0 - 2 * DAY),
    ];
    expect(skip({ proposals, changedAt: T0 - DAY })).toBe(
      "started_without_change",
    );
    expect(skip({ proposals, changedAt: T0 - DAY + 1 })).toBeNull();
  });

  test("one whose change could not be read goes ahead the first time, and waits after one expired or was started", () => {
    const unread = (...proposals: LookAroundProposal[]) =>
      skip({ changedAt: 0, undated: null, proposals });
    expect(unread()).toBeNull();
    expect(unread(proposal("expired", T0 - DAY, ISSUE_8))).toBeNull();
    expect(unread(proposal("withdrawn", T0 - DAY))).toBeNull();
    expect(unread(proposal("expired", T0 - DAY))).toBe("change_unread");
    expect(unread(proposal("open", T0))).toBe("change_unread");
    expect(unread(proposal("started", T0 + DAY, ISSUE_7, T0 - DAY))).toBe(
      "change_unread",
    );
    expect(unread(proposal("open", T0 + DAY))).toBe("open_proposal");
    // What was read of it changed since, whatever was not.
    expect(
      skip({ undated: null, proposals: [proposal("expired", T0 - DAY)] }),
    ).toBeNull();
  });

  test("a change of no certain time is one since, unless the proposal that ended last was made with the same", () => {
    const ignored = (then: string | null) =>
      proposal("expired", T0 - DAY, ISSUE_7, null, then);
    const started = (then: string | null) =>
      proposal("started", T0 + DAY, ISSUE_7, T0 - DAY, then);
    const older = { changedAt: T0 - 2 * DAY };
    for (const [one, same] of [
      [ignored, "expired_without_change"],
      [started, "started_without_change"],
    ] as const) {
      const asked = (then: string | null, undated: string) =>
        skip({ ...older, undated, proposals: [one(then)] });
      expect(asked("a", "a")).toBe(same);
      expect(asked("a", "b")).toBeNull();
      expect(asked("", "a")).toBeNull();
      expect(asked(null, "a")).toBeNull();
      expect(asked("a", "")).toBe(same);
      expect(asked(null, "")).toBe(same);
    }
    // An earlier proposal's does not count, nor another target's.
    const earlier = proposal("expired", T0 - 2 * DAY, ISSUE_7, null, "a");
    const other = proposal("expired", T0 - DAY, ISSUE_8, null, "a");
    expect(
      skip({
        ...older,
        undated: "a",
        proposals: [earlier, other, ignored("b")],
      }),
    ).toBeNull();
    expect(
      skip({ ...older, undated: "b", proposals: [earlier, ignored("b")] }),
    ).toBe("expired_without_change");
  });

  test("the latest expiry is the one a change must come after", () => {
    const proposals = [
      proposal("expired", T0 - 3 * DAY),
      proposal("expired", T0 - DAY),
      proposal("expired", T0 - 2 * DAY),
    ];
    expect(skip({ proposals, changedAt: T0 - 2 * DAY + 1 })).toBe(
      "expired_without_change",
    );
    expect(skip({ proposals, changedAt: T0 - DAY + 1 })).toBeNull();
  });
});

describe("lookAroundProposalSkip, at the edges", () => {
  const expiresAt = T0 + DAY;

  test("an open row is open until the instant it expires at, and expired from it on", () => {
    const proposals = [proposal("open", expiresAt)];
    expect(skip({ proposals, now: expiresAt - 1 })).toBe("open_proposal");
    expect(skip({ proposals, now: expiresAt, changedAt: T0 })).toBe(
      "expired_without_change",
    );
    expect(skip({ proposals, now: expiresAt, changedAt: expiresAt + 1 })).toBe(
      null,
    );
  });

  test("a change at the very instant of the expiry is no change", () => {
    const proposals = [proposal("expired", expiresAt)];
    expect(skip({ proposals, changedAt: expiresAt })).toBe(
      "expired_without_change",
    );
    expect(skip({ proposals, changedAt: expiresAt + 1 })).toBeNull();
  });
});

describe("lookAroundProposalSkip, as properties", () => {
  const targetArb = fc.constantFrom(ISSUE_7, ISSUE_8, OTHER_REPO_ISSUE_7);
  const timeArb = fc.integer({ min: T0 - 3 * DAY, max: T0 + 3 * DAY });
  const undatedArb = fc.constantFrom(null, "", "a", "b");
  const proposalArb = (target: fc.Arbitrary<LookAroundTargetKey>) =>
    fc.record({
      target,
      state: fc.constantFrom(...TASK_PROPOSAL_STATE_VALUES),
      expiresAt: timeArb,
      startedAt: fc.option(timeArb),
      undated: undatedArb,
    });
  const workArb = (
    target: fc.Arbitrary<LookAroundTargetKey>,
  ): fc.Arbitrary<LookAroundOpenWork> => fc.record({ target });

  test("the order of the proposals and the work does not change the answer", () => {
    assertProperty(
      fc.property(
        fc.array(proposalArb(targetArb), { maxLength: 8 }).chain((list) =>
          fc.tuple(
            fc.constant(list),
            fc.shuffledSubarray(list, {
              minLength: list.length,
              maxLength: list.length,
            }),
          ),
        ),
        fc.array(workArb(targetArb), { maxLength: 3 }),
        timeArb,
        undatedArb,
        timeArb,
        ([proposals, shuffled], openWork, changedAt, undated, now) => {
          expect(
            skip({
              proposals: shuffled,
              openWork: [...openWork].reverse(),
              changedAt,
              undated,
              now,
            }),
          ).toBe(skip({ proposals, openWork, changedAt, undated, now }));
        },
      ),
    );
  });

  test("proposals and work on other targets never change the answer", () => {
    const otherArb = fc.constantFrom(ISSUE_8, OTHER_REPO_ISSUE_7);
    assertProperty(
      fc.property(
        fc.array(proposalArb(fc.constant(ISSUE_7)), { maxLength: 6 }),
        fc.array(workArb(fc.constant(ISSUE_7)), { maxLength: 1 }),
        fc.array(proposalArb(otherArb), { maxLength: 6 }),
        fc.array(workArb(otherArb), { maxLength: 3 }),
        timeArb,
        timeArb,
        (proposals, openWork, otherProposals, otherWork, changedAt, now) => {
          expect(
            skip({
              proposals: [...otherProposals, ...proposals],
              openWork: [...otherWork, ...openWork],
              changedAt,
              now,
            }),
          ).toBe(skip({ proposals, openWork, changedAt, now }));
        },
      ),
    );
  });
});
