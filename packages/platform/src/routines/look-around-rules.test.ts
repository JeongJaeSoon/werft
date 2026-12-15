import { describe, expect, test } from "bun:test";
import { TASK_PROPOSAL_OUTCOME_VALUES } from "@werft-ai/contracts";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import {
  type LookAroundProposalStanding,
  type LookAroundRunVerdict,
  type LookAroundSourceMark,
  lookAroundIgnoredStreak,
  lookAroundPlaceAllowed,
  lookAroundRunVerdict,
  lookAroundShouldOpen,
} from "./look-around-rules.ts";
import { ROUTINE_STOP_AFTER } from "./routine-stop.ts";

describe("lookAroundRunVerdict", () => {
  test("reads each mix of a run's proposals, literally", () => {
    const table: [
      string,
      LookAroundProposalStanding[],
      LookAroundRunVerdict,
    ][] = [
      ["one ignored", ["ignored"], "ignored"],
      ["all ignored", ["ignored", "ignored", "ignored"], "ignored"],
      ["ignored and withdrawn", ["withdrawn", "ignored"], "ignored"],
      ["one started", ["ignored", "started"], "answered"],
      ["one completed", ["ignored", "completed"], "answered"],
      ["one failed", ["failed", "ignored"], "answered"],
      ["expired after a person wrote", ["ignored", "expired"], "answered"],
      ["one still open", ["ignored", "open"], "pending"],
      ["only open", ["open"], "pending"],
      ["open beside an answer", ["open", "started"], "answered"],
      ["none proposed", [], "none"],
      ["all withdrawn", ["withdrawn", "withdrawn"], "none"],
    ];
    expect(
      table.map(([row, list]) => [row, lookAroundRunVerdict(list)]),
    ).toEqual(table.map(([row, , verdict]) => [row, verdict]));
  });

  test("every result other than ignored is an answer", () => {
    for (const outcome of TASK_PROPOSAL_OUTCOME_VALUES) {
      expect(lookAroundRunVerdict(["ignored", outcome])).toBe(
        outcome === "ignored" ? "ignored" : "answered",
      );
    }
  });
});

describe("lookAroundIgnoredStreak", () => {
  test("stops at the same count a routine stops for failed runs", () => {
    expect(ROUTINE_STOP_AFTER).toBe(3);
  });

  test("reads runs in a row, literally", () => {
    const table: [string, LookAroundRunVerdict[], number, boolean][] = [
      ["no runs", [], 0, false],
      ["two ignored", ["ignored", "ignored"], 2, false],
      ["three ignored stop", ["ignored", "ignored", "ignored"], 3, true],
      [
        "an answer in the middle clears the streak",
        ["ignored", "ignored", "answered", "ignored", "ignored"],
        2,
        false,
      ],
      [
        "a run with nothing to count neither counts nor clears",
        ["ignored", "none", "ignored", "none", "ignored"],
        3,
        true,
      ],
      [
        "only runs with nothing to count",
        ["none", "none", "none", "none"],
        0,
        false,
      ],
      [
        "reading stops at a run not settled yet",
        ["ignored", "pending", "ignored", "ignored"],
        1,
        false,
      ],
      [
        "three ignored before a newer open run stop",
        ["ignored", "ignored", "ignored", "pending"],
        3,
        true,
      ],
      [
        "an answer after three ignored clears it",
        ["ignored", "ignored", "ignored", "answered"],
        0,
        false,
      ],
    ];
    expect(
      table.map(([row, runs]) => [row, lookAroundIgnoredStreak(runs)]),
    ).toEqual(table.map(([row, , streak, stop]) => [row, { streak, stop }]));
  });

  test("runs with nothing to count put anywhere never change the answer", () => {
    const verdictArb = fc.constantFrom<LookAroundRunVerdict>(
      "ignored",
      "answered",
      "pending",
      "none",
    );
    assertProperty(
      fc.property(
        fc.array(verdictArb, { maxLength: 10 }),
        fc.array(fc.nat(), { maxLength: 5 }),
        (runs, at) => {
          const withNone = [...runs];
          for (const n of at)
            withNone.splice(n % (withNone.length + 1), 0, "none");
          expect(lookAroundIgnoredStreak(withNone)).toEqual(
            lookAroundIgnoredStreak(runs),
          );
        },
      ),
    );
  });
});

describe("lookAroundShouldOpen", () => {
  const repo = (mark: string | null): LookAroundSourceMark => ({
    sourceId: "repo-app",
    kind: "code",
    mark,
  });
  const ci = (mark: string | null): LookAroundSourceMark => ({
    sourceId: "ci-app",
    kind: "ci",
    mark,
  });

  test("decides from the marks, literally", () => {
    const table: [
      string,
      LookAroundSourceMark[],
      { sourceId: string; mark: string | null }[] | null,
      boolean,
    ][] = [
      ["the first run opens", [repo("sha-1")], null, true],
      [
        "the same marks stay closed",
        [repo("sha-1"), ci("2026-12-15T00:00:00Z")],
        [
          { sourceId: "repo-app", mark: "sha-1" },
          { sourceId: "ci-app", mark: "2026-12-15T00:00:00Z" },
        ],
        false,
      ],
      [
        "one changed mark opens",
        [repo("sha-1"), ci("2026-12-15T01:00:00Z")],
        [
          { sourceId: "repo-app", mark: "sha-1" },
          { sourceId: "ci-app", mark: "2026-12-15T00:00:00Z" },
        ],
        true,
      ],
      [
        "a place the last run did not watch opens",
        [repo("sha-1"), ci("2026-12-15T00:00:00Z")],
        [{ sourceId: "repo-app", mark: "sha-1" }],
        true,
      ],
      [
        "a mark that could not be read opens",
        [repo(null)],
        [{ sourceId: "repo-app", mark: null }],
        true,
      ],
      [
        "a place no longer watched does not open",
        [repo("sha-1")],
        [
          { sourceId: "repo-app", mark: "sha-1" },
          { sourceId: "ci-app", mark: "2026-12-15T00:00:00Z" },
        ],
        false,
      ],
    ];
    expect(
      table.map(([row, marks, previous]) => [
        row,
        lookAroundShouldOpen({ marks, previous }),
      ]),
    ).toEqual(table.map(([row, , , open]) => [row, open]));
  });

  test("a connector opens every run, whatever the other marks", () => {
    const connector: LookAroundSourceMark = {
      sourceId: "tracker",
      kind: "connector",
      mark: "same",
    };
    expect(
      lookAroundShouldOpen({
        marks: [repo("sha-1"), connector],
        previous: [
          { sourceId: "repo-app", mark: "sha-1" },
          { sourceId: "tracker", mark: "same" },
        ],
      }),
    ).toBe(true);
  });
});

describe("lookAroundPlaceAllowed", () => {
  test("only a channel of the workspace's own organization, literally", () => {
    expect([
      lookAroundPlaceAllowed({
        kind: "channel",
        channel: { is_ext_shared: false },
      }),
      lookAroundPlaceAllowed({
        kind: "channel",
        channel: { is_ext_shared: true },
      }),
      lookAroundPlaceAllowed({ kind: "channel", channel: {} }),
      lookAroundPlaceAllowed({ kind: "direct_message" }),
      lookAroundPlaceAllowed({ kind: "thread" }),
    ]).toEqual([true, false, false, false, false]);
  });
});
