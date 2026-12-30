import { describe, expect, test } from "bun:test";
import type { LookAroundUnread } from "@werft-ai/contracts";
import { lookAroundPlaceUnread, nextPlaceRead } from "./look-around-reads.ts";
import type {
  LookAroundPlaceRead,
  LookAroundReadEvidence,
} from "./ports/look-around-read-store.ts";

const repo = { owner: "acme", name: "app" };
const NOTHING: LookAroundReadEvidence = {
  repositories: [],
  requests: [],
  readRefusedHere: false,
  tools: [],
  toolRecords: "in",
  channels: [],
};
const place = (kind: "code" | "issues" | "ci") => ({
  id: "s1",
  kind,
  repositoryId: "r1",
});
const read = (
  kind: "code" | "issues" | "ci",
  ...asked: [path: string, status: number | null, end?: string][]
) =>
  lookAroundPlaceUnread(
    place(kind),
    { repo, server: null },
    {
      ...NOTHING,
      requests: asked.map(([path, status, end]) => ({
        path,
        status,
        endReason: end ?? (status === null ? null : "done"),
      })),
    },
  );

describe("lookAroundPlaceUnread", () => {
  test.each([
    ["listed", [["/repos/acme/app/issues?state=*", 200]], null],
    ["unchanged since", [["/repos/Acme/App/issues", 304]], null],
    ["a page further on", [["/repos/acme/app/issues/7/comments", 200]], null],
    ["nothing asked for", [], "not_read"],
    ["another repository's", [["/repos/acme/web/issues", 200]], "not_read"],
    ["the repository alone", [["/repos/acme/app", 200]], "not_read"],
    ["refused", [["/repos/acme/app/issues", 403]], "refused"],
    ["hidden from the App", [["/repos/acme/app/issues?x=*", 404]], "refused"],
    ["one issue that is gone", [["/repos/acme/app/issues/7", 404]], "untraced"],
    [
      "one issue that is gone, the pull requests read",
      [
        ["/repos/acme/app/issues/7", 404],
        ["/repos/acme/app/pulls", 200],
      ],
      null,
    ],
    [
      "one issue that is gone, another request not over yet",
      [
        ["/repos/acme/app/issues/7", 404],
        ["/repos/acme/app/issues/8", null],
      ],
      undefined,
    ],
    [
      "one issue that is gone, and a search that answered",
      [
        ["/repos/acme/app/issues/7", 404],
        ["/search/issues?q=*", 200],
      ],
      undefined,
    ],
    [
      "a request GitHub did not take",
      [["/repos/acme/app/issues/x", 422]],
      undefined,
    ],
    ["GitHub down", [["/repos/acme/app/issues", 502]], "failed"],
    ["told to wait", [["/repos/acme/app/issues", 429]], "failed"],
    [
      "never answered",
      [["/repos/acme/app/issues", null, "upstream_failed"]],
      "failed",
    ],
    ["its end not on record", [["/repos/acme/app/issues", null]], undefined],
    [
      "refused once, then read",
      [
        ["/repos/acme/app/issues", 403],
        ["/repos/acme/app/issues", 200],
      ],
      null,
    ],
    [
      "refused, its pull requests read",
      [
        ["/repos/acme/app/issues", 403],
        ["/repos/acme/app/pulls", 200],
      ],
      "refused",
    ],
    ["searched", [["/search/issues?q=*", 200]], undefined],
    ["by its number", [["/repositories/7/issues?page=*", 200]], undefined],
    ["across an owner", [["/orgs/acme/issues", 200]], undefined],
    ["another owner's", [["/repos/other/app/issues", 200]], "not_read"],
    ["code searched", [["/search/code?q=*", 200]], "not_read"],
    ["a search refused", [["/search/issues?q=*", 403]], "untraced"],
    [
      "refused, a later one not over yet",
      [
        ["/repos/acme/app/issues", 403],
        ["/repos/acme/app/issues", null],
      ],
      undefined,
    ],
  ] as [string, Parameters<typeof read>[1][], ReturnType<typeof read>][])(
    "issues: %s",
    (_, asked, expected) => {
      expect(read("issues", ...asked)).toBe(expected);
    },
  );

  test("CI is its runs and checks, and a check read is no read of the code", () => {
    expect(read("ci", ["/repos/acme/app/actions/runs?per_page=*", 200])).toBe(
      null,
    );
    expect(read("ci", ["/repos/acme/app/actions/runs", 404])).toBe("refused");
    const checks = "/repos/acme/app/commits/main/check-runs";
    expect(read("ci", [checks, 200])).toBe(null);
    expect(read("code", [checks, 200])).toBe("not_read");
    expect(read("ci", ["/repos/acme/app/commits/main", 200])).toBe("not_read");
  });

  test("code is read from the session's own files, or from GitHub", () => {
    expect(
      lookAroundPlaceUnread(
        place("code"),
        { repo, server: null },
        { ...NOTHING, repositories: ["r1"] },
      ),
    ).toBe(null);
    expect(read("code", ["/repos/acme/app/contents/README.md", 200])).toBe(
      null,
    );
    expect(read("code", ["/repos/acme/app/contents/gone.md", 404])).toBe(
      "untraced",
    );
    expect(read("code")).toBe("not_read");
    for (const path of ["/search/code?q=*", "/search/commits?q=*"]) {
      expect([read("code", [path, 200]), read("ci", [path, 200])]).toEqual([
        undefined,
        "not_read",
      ]);
    }
  });

  test("a read of GitHub that Werft itself refused may have been of any place not read", () => {
    const refusedHere = { ...NOTHING, readRefusedHere: true };
    const named = { repo, server: null };
    expect(lookAroundPlaceUnread(place("issues"), named, refusedHere)).toBe(
      "untraced",
    );
    expect(
      lookAroundPlaceUnread(place("issues"), named, {
        ...refusedHere,
        requests: [
          { path: "/repos/acme/app/issues", status: 200, endReason: "done" },
        ],
      }),
    ).toBe(null);
  });

  test("a workspace server is read when a tool of its own answered", () => {
    const source = { id: "s1", kind: "connector", serverId: "m1" } as const;
    const called = (...tools: [string, string][]) =>
      lookAroundPlaceUnread(
        source,
        { repo: null, server: "tracker" },
        {
          ...NOTHING,
          tools: tools.map(([name, outcome]) => ({ name, outcome })),
        },
      );
    expect(called(["mcp__tracker__list", "ok"])).toBe(null);
    expect(called(["mcp__tracker__list", "failed"])).toBe("failed");
    expect(called(["mcp__tracker__list", "unknown"])).toBe(undefined);
    expect(called(["mcp__tracker2__list", "ok"])).toBe("not_read");
  });

  test("a workspace server is not said to be unread before every call is on record", () => {
    const source = { id: "s1", kind: "connector", serverId: "m1" } as const;
    for (const toolRecords of ["coming", "late"] as const) {
      const said = (...outcomes: string[]) =>
        lookAroundPlaceUnread(
          source,
          { repo: null, server: "tracker" },
          {
            ...NOTHING,
            toolRecords,
            tools: outcomes.map((outcome) => ({
              name: "mcp__tracker__list",
              outcome,
            })),
          },
        );
      expect([said(), said("failed"), said("failed", "ok")]).toEqual([
        undefined,
        undefined,
        null,
      ]);
    }
  });

  test("past tasks are read by find_work, and by no other tool of the server", () => {
    const said = (name: string, outcome: string) =>
      lookAroundPlaceUnread(
        { id: "s1", kind: "past_tasks" },
        { repo: null, server: null },
        { ...NOTHING, toolRecords: "in", tools: [{ name, outcome }] },
      );
    expect([
      said("mcp__werft__find_work", "ok"),
      said("mcp__werft__find_work", "failed"),
      said("mcp__werft__propose_task", "ok"),
    ]).toEqual([null, "failed", "not_read"]);
  });

  test("a channel is as it was read", () => {
    const named = { repo: null, server: null };
    const channel = { id: "s1", kind: "channel", channelId: "C1" } as const;
    const channels = [
      { sourceId: "s1", name: "dev", unread: "channel_off" as const },
    ];
    expect(
      lookAroundPlaceUnread(channel, named, { ...NOTHING, channels }),
    ).toBe("channel_off");
    expect(lookAroundPlaceUnread(channel, named, NOTHING)).toBe(undefined);
  });
});

describe("nextPlaceRead", () => {
  const PLACE = { sourceId: "s1", kind: "issues", name: "acme/app" } as const;
  /** What each run in turn tells the channel; `card`: what the draft said. */
  const told = (
    runs: Parameters<typeof nextPlaceRead>[2][],
    card: LookAroundUnread | null = null,
  ) => {
    let last: Pick<LookAroundPlaceRead, "unreadRuns" | "notReadRuns" | "told"> =
      { unreadRuns: 0, notReadRuns: 0, told: card };
    return runs.map((unread) => {
      const next = nextPlaceRead("run", PLACE, unread, last);
      last = next;
      return next.news ?? "-";
    });
  };

  test.each([
    [
      "one reason is told once",
      ["refused", "refused", "refused"],
      "unread - -",
    ],
    ["a reason that changed is told", ["failed", "refused"], "unread unread"],
    [
      "one or two runs without it come back unsaid",
      ["failed", null, "failed", "failed", null],
      "unread - unread - -",
    ],
    [
      "three runs without it are said to be over, once",
      ["refused", "refused", "refused", null, null],
      "unread - - readable -",
    ],
    [
      "nothing asked for is told on its second run in a row, once",
      ["not_read", "not_read", "not_read"],
      "- unread -",
    ],
    [
      "nothing asked for, with a read between, is never told",
      ["not_read", null, "not_read"],
      "- - -",
    ],
    [
      "nothing asked for of a place already told of is not",
      ["refused", "not_read", "not_read", "refused"],
      "unread - - -",
    ],
    [
      "requests that may have been for it are told on the second run in a row, once",
      ["untraced", "untraced", "untraced"],
      "- unread -",
    ],
    [
      "they count with a run that asked for nothing",
      ["not_read", "untraced"],
      "- unread",
    ],
    [
      "a run whose records did not come is not counted",
      ["not_read", undefined, undefined, "not_read"],
      "- - - unread",
    ],
    [
      "a run nothing tells of changes nothing",
      ["refused", undefined, "refused", "refused", undefined, null],
      "unread - - - - readable",
    ],
  ] as [string, Parameters<typeof nextPlaceRead>[2][], string][])(
    "%s",
    (_, runs, expected) => {
      expect(told(runs).join(" ")).toBe(expected);
    },
  );

  test("a place that requests may have been for is on record with no reason", () => {
    const before = { unreadRuns: 0, notReadRuns: 1, told: null };
    expect(nextPlaceRead("run", PLACE, "untraced", before)).toEqual({
      ...PLACE,
      unreadRuns: 1,
      notReadRuns: 2,
      told: "not_read",
      toldIn: "run",
      news: "unread",
    });
  });

  test("the run whose post says it stays named until the place is read, or another run tells of it", () => {
    const before = {
      unreadRuns: 2,
      notReadRuns: 2,
      told: "not_read",
      toldIn: "earlier",
    } as const;
    expect(
      (["not_read", undefined, null, "refused"] as const).map(
        (unread) => nextPlaceRead("run", PLACE, unread, before).toldIn,
      ),
    ).toEqual(["earlier", "earlier", undefined, "run"]);
  });

  test("what the card said is not said again, and another reason is", () => {
    expect(told(["refused", "not_read", "not_read"], "refused")).toEqual([
      "-",
      "-",
      "-",
    ]);
    expect(told(["refused", "failed"], "refused")).toEqual(["-", "unread"]);
    expect(told([null, "refused"], "refused")).toEqual(["-", "unread"]);
  });
});
