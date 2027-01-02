import { describe, expect, test } from "bun:test";
import { SURFACE_OUTBOX_KIND_VALUES } from "../../ports/surface-outbox-store.ts";
import {
  lookAroundChannel,
  mayPost,
  mayTellThere,
  type PostFact,
  type PostSituation,
  routineLineThread,
  sessionThreadOf,
  type ToldSituation,
} from "./delivery-rules.ts";

const ALL = ["sharing", "told", "code_channel"];

/**
 * What each kind of post has to answer for, and what posting it is in a
 * channel another organization shares, written out by hand: the rules are held
 * to it, and never make it.
 */
const EXPECTED: Record<string, [as: string, asks: string[]]> = {
  instruction: ["call", [...ALL, "channel_reads", "members_only"]],
  reply: ["call", [...ALL, "channel_reads", "members_only"]],
  notice: ["call", [...ALL, "member"]],
  failure_notice: ["call", [...ALL, "member"]],
  input_notice: ["call", ALL],
  welcome: ["call", [...ALL, "channel_reads", "members_only"]],
  action_notice: ["call", [...ALL, "member"]],
  model_notice: ["call", [...ALL, "member"]],
  input_mirror: ["call", [...ALL, "channel_reads", "members_only"]],
  channel_notice: ["call", [...ALL, "channel_reads", "members_only"]],
  progress: ["call", [...ALL, "channel_reads", "members_only"]],
  reaction: ["call", [...ALL, "channel_reads", "members_only"]],
  conversation_reply: ["call", [...ALL, "channel_reads", "members_only"]],
  emergency_stop_notice: ["call", [...ALL, "channel_reads", "members_only"]],
  approval_dm: ["call", [...ALL, "member"]],
  task_proposal: ["call", [...ALL, "channel_reads", "members_only"]],
  routine_notice: ["call", [...ALL, "members_only"]],
  routine_proposal: ["call", [...ALL, "channel_reads", "members_only"]],
  channel_introduction: ["call", [...ALL, "channel_reads", "members_only"]],
  publish_notice: ["call", [...ALL, "channel_reads", "members_only"]],
  channel_scope_notice: ["call", [...ALL, "channel_reads", "members_only"]],
  agent_admin_dm: ["call", [...ALL, "member"]],
  listen_change: ["call", [...ALL, "channel_reads", "members_only"]],
  publish_dm: ["call", [...ALL, "channel_reads", "members_only"]],
  look_around_post: ["listen", [...ALL, "members_only"]],
  look_around_proposal: ["listen", [...ALL, "members_only"]],
  budget_notice: ["recall", [...ALL, "members_only"]],
  finish_dm: ["call", [...ALL, "finish", "members_only"]],
  thread_post: ["own_account", [...ALL, "poster", "members_only"]],
  handoff_line: ["call", ALL],
  file_post: ["files", [...ALL, "members_only"]],
};

const CHECKS = [
  "told",
  "code_channel",
  "member",
  "poster",
  "finish",
  "channel_reads",
  "members_only",
] as const;

function situation(
  kind: PostSituation["kind"],
  facts: Partial<Record<string, PostFact>> = {},
) {
  const asked: string[] = [];
  let as: string | null = null;
  const at: PostSituation = {
    kind,
    toOnePerson: false,
    async sharing(use) {
      as = use;
      asked.push("sharing");
      const fact = facts.sharing ?? "yes";
      return fact === "yes" ? "internal" : fact === "no" ? "external" : null;
    },
    ...Object.fromEntries(
      CHECKS.map((check) => [
        check,
        async () => {
          asked.push(check);
          return facts[check] ?? "yes";
        },
      ]),
    ),
  };
  return { at, asked, as: () => as };
}

describe("mayPost", () => {
  test("every kind is in the expected answers", () => {
    expect(Object.keys(EXPECTED).sort()).toEqual(
      [...SURFACE_OUTBOX_KIND_VALUES].sort(),
    );
  });

  for (const kind of SURFACE_OUTBOX_KIND_VALUES) {
    const [as, asks] = EXPECTED[kind] ?? ["", []];
    test(`${kind}: goes only once each of ${asks.join(", ")} is a yes`, async () => {
      const all = situation(kind);
      expect(await mayPost(all.at)).toEqual({ may: "send" });
      expect([all.as(), all.asked]).toEqual([as, asks]);
      for (const by of asks) {
        for (const [fact, may] of [
          ["no", "hold"],
          ["unknown", "ask_again"],
        ] as const) {
          const one = situation(kind, { [by]: fact });
          expect(await mayPost(one.at)).toEqual({ may, by, as } as never);
          // Nothing past it is asked.
          expect(one.asked).toEqual(asks.slice(0, asks.indexOf(by) + 1));
        }
      }
    });
  }

  test("a line one person alone sees goes whoever shares the channel; no other kind does", async () => {
    const alone = (kind: PostSituation["kind"]) =>
      mayPost({ ...situation(kind, { sharing: "no" }).at, toOnePerson: true });
    expect(await alone("notice")).toEqual({ may: "send" });
    expect((await alone("failure_notice")).may).toBe("hold");
  });

  test("what its asker cannot say is not a yes", async () => {
    const { members_only: _, ...rest } = situation("routine_notice").at;
    expect(await mayPost(rest as PostSituation)).toMatchObject({
      may: "ask_again",
      by: "members_only",
    });
  });
});

describe("mayTellThere", () => {
  const at = (of: Partial<ToldSituation> = {}): ToldSituation => ({
    dm: false,
    person: true,
    channelsKept: true,
    sharing: async () => "internal",
    outsiders: async () => "absent",
    membersAlone: async () => true,
    couldRead: async () => "yes",
    ...of,
  });
  const cases: [string, Partial<ToldSituation>, PostFact][] = [
    ["members alone, who could read it all", {}, "yes"],
    ["shared", { sharing: async () => "external" }, "no"],
    ["sharing unknown", { sharing: async () => null }, "unknown"],
    ["a guest there", { outsiders: async () => "present" }, "no"],
    ["guests unknown", { outsiders: async () => "unknown" }, "unknown"],
    ["someone just joined", { membersAlone: async () => false }, "unknown"],
    ["they could not read it", { couldRead: async () => "no" }, "no"],
    ["channels not kept", { channelsKept: false }, "yes"],
    ["a DM", { dm: true, sharing: async () => "external" }, "yes"],
    ["a DM of nobody known", { dm: true, person: false }, "no"],
    ["a DM, channels not kept", { dm: true, channelsKept: false }, "unknown"],
    [
      "a DM whose person could not read it",
      { dm: true, couldRead: async () => "no" },
      "no",
    ],
  ];
  for (const [name, of, answer] of cases) {
    test(`${name}: ${answer}`, async () => {
      expect(await mayTellThere(at(of))).toBe(answer);
    });
  }
});

describe("where an answer goes", () => {
  const thread = (
    id: string,
    of: { muted?: true; reports?: false; closed?: number } = {},
  ) => ({
    id,
    muted: of.muted ?? false,
    reports: of.reports ?? true,
    closedAt: of.closed === undefined ? null : new Date(of.closed),
    createdAt: new Date(Number(id)),
  });
  const cases: [
    string,
    ReturnType<typeof thread>[],
    reporting: string | undefined,
    throughMute: string | undefined,
    any: string | undefined,
  ][] = [
    ["none", [], undefined, undefined, undefined],
    ["the oldest open", [thread("2"), thread("1")], "1", "1", "1"],
    ["muted", [thread("1", { muted: true })], undefined, "1", "1"],
    ["silent", [thread("1", { reports: false })], undefined, undefined, "1"],
    [
      "the one closed last, once none is open",
      [thread("1", { closed: 5 }), thread("2", { closed: 9 })],
      undefined,
      undefined,
      "2",
    ],
    [
      "open before closed",
      [thread("1", { closed: 9 }), thread("2")],
      "2",
      "2",
      "2",
    ],
  ];
  for (const [name, threads, reporting, throughMute, any] of cases) {
    test(`a session's notice: ${name}`, () => {
      expect([
        sessionThreadOf(threads, "reporting")?.id,
        sessionThreadOf(threads, "through_mute")?.id,
        sessionThreadOf(threads, "any")?.id,
      ]).toEqual([reporting, throughMute, any]);
    });
  }

  test("a routine's line: its thread, but the top for its maker and for a place gone", () => {
    const at = { threadTs: "1.1", pausedForMaker: false };
    const line = (of: object) =>
      routineLineThread({ ...at, placeUnreachable: false, ...of });
    expect([
      line({}),
      line({ threadTs: null }),
      line({ pausedForMaker: true }),
      line({ placeUnreachable: true }),
    ]).toEqual(["1.1", "", "", ""]);
  });

  test("a look-around's post: its routine's channel, the home once it watched others, nowhere without one", () => {
    const at = { routineChannel: "C1", home: "C0" };
    expect([
      lookAroundChannel({ ...at, watchedOthers: false }),
      lookAroundChannel({ ...at, watchedOthers: true }),
      lookAroundChannel({ ...at, watchedOthers: true, home: null }),
    ]).toEqual(["C1", "C0", null]);
  });
});
