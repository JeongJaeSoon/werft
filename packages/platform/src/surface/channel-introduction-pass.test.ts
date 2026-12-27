import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { ConversationTurnId } from "@werft-ai/contracts";
import type { ConversationTurnOutcome } from "../ports/conversation-turn-queue.ts";
import {
  type ChannelIntroductionPassDeps,
  type ChannelIntroductionWoke,
  channelIntroductionLanguage,
  channelIntroductionTurnInput,
  runChannelIntroductionPass,
} from "./channel-introduction-pass.ts";
import type {
  ChannelIntroductionTurnStore,
  DueChannelIntroduction,
} from "./ports/channel-introduction-store.ts";

const HOUR = 60 * 60_000;
const QUEUED_AT = Date.parse("2026-12-18T00:00:00Z");

const turnIdOf = () => randomUUID() as ConversationTurnId;

function introOf(
  over: Partial<DueChannelIntroduction> = {},
): DueChannelIntroduction {
  return {
    installationId: randomUUID(),
    channelId: "C0INTRO",
    workspaceId: randomUUID(),
    agentId: randomUUID(),
    teamId: "T1",
    state: "queued",
    invitedAt: QUEUED_AT,
    invited: true,
    emoji: false,
    quiet: false,
    fixedLanguage: null,
    inviterLanguage: null,
    queuedAt: QUEUED_AT,
    changedAt: QUEUED_AT,
    attempt: 0,
    turnId: null,
    conversationId: null,
    topicId: null,
    ...over,
  };
}

/** One introduction and a pass over it, every step it takes written down. */
function passOver(
  intro: DueChannelIntroduction,
  given: {
    at: number;
    guests?: "absent" | "present" | "unknown";
    channel?: "unread" | "silent" | "korean" | "after a long post";
    woke?: ChannelIntroductionWoke;
    outcome?: ConversationTurnOutcome | "pending" | null;
    turn?: Awaited<ReturnType<ChannelIntroductionTurnStore["turnOf"]>>;
    posting?: "record" | "on";
    greeted?: "greeted" | "withdrawn" | "moved";
    posted?: Awaited<ReturnType<ChannelIntroductionTurnStore["postAtomic"]>>;
  },
) {
  const steps: string[] = [];
  const joinedLimits: number[] = [];
  const woken: Parameters<ChannelIntroductionPassDeps["wake"]>[1][] = [];
  const store: ChannelIntroductionTurnStore = {
    async joined(limit) {
      joinedLimits.push(limit);
    },
    async due(_limit, after) {
      return after === undefined ? [intro] : [];
    },
    async close(_intro, to) {
      steps.push(`close:${to}`);
      return true;
    },
    async requeue() {
      steps.push("requeue");
      return true;
    },
    async placeAtomic() {
      throw new Error("the pass never places");
    },
    async wakeAtomic() {
      throw new Error("the pass never wakes by itself");
    },
    async turnOf() {
      return given.turn ?? null;
    },
    async greetAtomic(_intro, language) {
      steps.push(language === "en" ? "greet" : `greet:${language}`);
      return given.greeted ?? "greeted";
    },
    async postAtomic() {
      steps.push("post");
      return given.posted ?? "posting";
    },
    async placedAtomic() {
      steps.push("placed");
      return "posted";
    },
  };
  const deps: ChannelIntroductionPassDeps = {
    store,
    async guests() {
      steps.push("guests");
      return given.guests ?? "absent";
    },
    async channel() {
      steps.push("channel");
      if (given.channel === "unread") return null;
      return {
        about: { name: "payments", topic: "Card payments", purpose: "" },
        messages:
          given.channel === "silent"
            ? []
            : [
                ...(given.channel === "after a long post"
                  ? [
                      {
                        ts: "1764999900.000100",
                        slackUserId: "U3",
                        text: "x".repeat(40_000),
                      },
                    ]
                  : []),
                {
                  ts: "1765000000.000100",
                  slackUserId: "U1",
                  text:
                    given.channel === "korean" ||
                    given.channel === "after a long post"
                      ? "배포가 또 실패했어요. 다시 돌려도 같은 자리에서 멈춰요. 누가 봐 줄 수 있나요"
                      : "the deploy failed again",
                },
                {
                  ts: "1765000100.000200",
                  slackUserId: "U2",
                  text: "who owns the retry job?",
                },
              ],
      };
    },
    async wake(_intro, how) {
      steps.push(`wake:${how.attempt}`);
      woken.push(how);
      return given.woke ?? { outcome: "queued", turnId: turnIdOf() };
    },
    queue: {
      async outcome() {
        return given.outcome === undefined
          ? { outcome: "failed", reason: "not_taken" }
          : given.outcome;
      },
    },
    async endTurn() {
      steps.push("end");
    },
    claimMs: 10 * 60_000,
    logger: { info() {}, warn() {} },
    ...(given.posting === undefined ? {} : { posting: given.posting }),
    now: () => given.at,
  };
  return {
    steps,
    joinedLimits,
    woken,
    run: () =>
      runChannelIntroductionPass(deps, {
        limit: 10,
        deadline: Number.POSITIVE_INFINITY,
      }),
  };
}

describe("an introduction waiting for its turn", () => {
  test("a channel with no guest is read and its turn written as the first try", async () => {
    const pass = passOver(introOf(), { at: QUEUED_AT + HOUR });
    expect(await pass.run()).toEqual({
      queued: 1,
      closed: 0,
      posted: 0,
      greeted: 0,
      failed: 0,
    });
    expect(pass.steps).toEqual(["guests", "channel", "wake:1"]);
    expect(pass.woken[0]?.sources).toEqual([
      { ts: "1765000000.000100", slackUserId: "U1" },
      { ts: "1765000100.000200", slackUserId: "U2" },
    ]);
  });

  test("a guest or a person of another organization in the channel closes it, before any turn", async () => {
    const pass = passOver(introOf(), {
      at: QUEUED_AT + HOUR,
      guests: "present",
    });
    await pass.run();
    expect(pass.steps).toEqual(["guests", "close:guests_present"]);
  });

  test("members not known yet: nothing written, read again on the next pass", async () => {
    const pass = passOver(introOf(), {
      at: QUEUED_AT + HOUR,
      guests: "unknown",
    });
    expect(await pass.run()).toEqual({
      queued: 0,
      closed: 0,
      posted: 0,
      greeted: 0,
      failed: 0,
    });
    expect(pass.steps).toEqual(["guests"]);
  });

  test("Slack not answering for the channel: no turn, tried again next pass", async () => {
    const pass = passOver(introOf(), {
      at: QUEUED_AT + HOUR,
      channel: "unread",
    });
    await pass.run();
    expect(pass.steps).toEqual(["guests", "channel"]);
  });

  test("a day after it was queued it expires, nothing asked", async () => {
    const pass = passOver(introOf(), { at: QUEUED_AT + 24 * HOUR });
    await pass.run();
    expect(pass.steps).toEqual(["close:expired"]);
  });

  test("its day counts from when it was queued, not from the invite", async () => {
    const pass = passOver(introOf({ invitedAt: QUEUED_AT - 3 * 24 * HOUR }), {
      at: QUEUED_AT + 23 * HOUR,
    });
    await pass.run();
    expect(pass.steps).toEqual(["guests", "channel", "wake:1"]);
  });

  test("a pass moves the introductions awaiting their join before it reads the due ones", async () => {
    const pass = passOver(introOf(), { at: QUEUED_AT + HOUR });
    await pass.run();
    expect(pass.joinedLimits).toEqual([10]);
  });

  test("a later try is written under the next attempt", async () => {
    const pass = passOver(introOf({ attempt: 2 }), { at: QUEUED_AT + HOUR });
    await pass.run();
    expect(pass.steps).toEqual(["guests", "channel", "wake:3"]);
  });
});

describe("an introduction whose turn was queued", () => {
  const queued = (over: Partial<DueChannelIntroduction> = {}) =>
    introOf({ state: "turn_queued", attempt: 1, turnId: turnIdOf(), ...over });

  test("while posting is off, an introduction decided is recorded and nothing goes to Slack", async () => {
    const pass = passOver(queued(), {
      at: QUEUED_AT + HOUR,
      turn: { state: "decided", decision: "introduce" },
      posting: "record",
    });
    await pass.run();
    expect(pass.steps).toEqual(["end", "close:recorded"]);
  });

  test("with posting on, an introduction decided is posted", async () => {
    const pass = passOver(queued(), {
      at: QUEUED_AT + HOUR,
      turn: { state: "decided", decision: "introduce" },
      posting: "on",
    });
    await pass.run();
    expect(pass.steps).toEqual(["end", "post"]);
  });

  describe("a team with no budget", () => {
    // Its wake is judged before any turn is written: the row is still queued.
    const queued = () => introOf();

    test("is greeted once, with no turn asked, however often its pass comes", async () => {
      const pass = passOver(queued(), {
        at: QUEUED_AT + HOUR,
        woke: { outcome: "no_budget" },
        posting: "on",
      });
      expect(await pass.run()).toMatchObject({ greeted: 1, queued: 0 });
      expect(pass.steps).toEqual(["guests", "channel", "wake:1", "greet"]);
    });

    test("is not greeted while posting is off: it is as if its budget made it wait", async () => {
      const pass = passOver(queued(), {
        at: QUEUED_AT + HOUR,
        woke: { outcome: "no_budget" },
        posting: "record",
      });
      expect(await pass.run()).toMatchObject({ greeted: 0, closed: 0 });
      expect(pass.steps).toEqual(["guests", "channel", "wake:1"]);
    });

    test("a channel no longer to introduce is closed, not greeted, and one another pass moved is left to it", async () => {
      const withdrawn = passOver(queued(), {
        at: QUEUED_AT + HOUR,
        woke: { outcome: "no_budget" },
        posting: "on",
        greeted: "withdrawn",
      });
      expect(await withdrawn.run()).toMatchObject({ greeted: 0, closed: 1 });
      const moved = passOver(queued(), {
        at: QUEUED_AT + HOUR,
        woke: { outcome: "no_budget" },
        posting: "on",
        greeted: "moved",
      });
      expect(await moved.run()).toMatchObject({ greeted: 0, closed: 0 });
    });

    test("a guest in the channel closes it before any greeting", async () => {
      const pass = passOver(queued(), {
        at: QUEUED_AT + HOUR,
        guests: "present",
        woke: { outcome: "no_budget" },
        posting: "on",
      });
      await pass.run();
      expect(pass.steps).toEqual(["guests", "close:guests_present"]);
    });

    test("a day after it was queued it expires, with no greeting", async () => {
      const pass = passOver(queued(), {
        at: QUEUED_AT + 25 * HOUR,
        woke: { outcome: "no_budget" },
        posting: "on",
      });
      await pass.run();
      expect(pass.steps).toEqual(["close:expired"]);
    });
  });

  describe("a channel that hears mentions alone", () => {
    test("is greeted with no channel read and no turn asked, budget or not", async () => {
      const pass = passOver(introOf({ quiet: true }), {
        at: QUEUED_AT + HOUR,
      });
      expect(await pass.run()).toEqual({
        queued: 0,
        closed: 0,
        posted: 0,
        greeted: 1,
        failed: 0,
      });
      expect(pass.steps).toEqual(["guests", "greet"]);
    });

    test("a guest in the channel closes it before any greeting", async () => {
      const pass = passOver(introOf({ quiet: true }), {
        at: QUEUED_AT + HOUR,
        guests: "present",
      });
      await pass.run();
      expect(pass.steps).toEqual(["guests", "close:guests_present"]);
    });

    test("members not known yet: not greeted, read again on the next pass", async () => {
      const pass = passOver(introOf({ quiet: true }), {
        at: QUEUED_AT + HOUR,
        guests: "unknown",
      });
      await pass.run();
      expect(pass.steps).toEqual(["guests"]);
    });

    test("is not greeted while posting is off, and no turn is asked either", async () => {
      const pass = passOver(introOf({ quiet: true }), {
        at: QUEUED_AT + HOUR,
        posting: "record",
      });
      expect(await pass.run()).toMatchObject({ greeted: 0, queued: 0 });
      expect(pass.steps).toEqual(["guests"]);
    });

    test("a turn that decided to introduce is greeted for instead when the channel went quiet meanwhile", async () => {
      const pass = passOver(queued(), {
        at: QUEUED_AT + HOUR,
        turn: { state: "decided", decision: "introduce" },
        posted: "quiet",
      });
      expect(await pass.run()).toMatchObject({ greeted: 1, closed: 0 });
      expect(pass.steps).toEqual(["end", "post", "greet"]);
    });
  });

  test("posting is on unless a pass is told otherwise", async () => {
    const pass = passOver(queued(), {
      at: QUEUED_AT + HOUR,
      turn: { state: "decided", decision: "introduce" },
    });
    await pass.run();
    expect(pass.steps).toEqual(["end", "post"]);
  });

  test("a turn that had nothing to say closes it silent: no post", async () => {
    const pass = passOver(queued(), {
      at: QUEUED_AT + HOUR,
      turn: { state: "decided", decision: "no_reply" },
      posting: "on",
    });
    await pass.run();
    expect(pass.steps).toEqual(["end", "close:silent"]);
  });

  test("a turn that ended with no decision is tried again", async () => {
    const pass = passOver(queued({ attempt: 2 }), {
      at: QUEUED_AT + HOUR,
      turn: { state: "no_decision", decision: null },
    });
    await pass.run();
    expect(pass.steps).toEqual(["end", "requeue"]);
  });

  test("the third turn with no decision expires it", async () => {
    const pass = passOver(queued({ attempt: 3 }), {
      at: QUEUED_AT + HOUR,
      turn: { state: "no_decision", decision: null },
    });
    await pass.run();
    expect(pass.steps).toEqual(["end", "close:expired"]);
  });

  test("a turn with no decision past its day expires it, tries left or not", async () => {
    const pass = passOver(queued({ attempt: 1 }), {
      at: QUEUED_AT + 24 * HOUR,
      turn: { state: "no_decision", decision: null },
    });
    await pass.run();
    expect(pass.steps).toEqual(["end", "close:expired"]);
  });

  test("a turn still waiting or running is left alone", async () => {
    const waiting = passOver(queued(), {
      at: QUEUED_AT + HOUR,
      outcome: "pending",
    });
    await waiting.run();
    expect(waiting.steps).toEqual([]);
    const running = passOver(queued(), {
      at: QUEUED_AT + HOUR,
      turn: { state: "running", decision: null },
    });
    await running.run();
    expect(running.steps).toEqual(["end"]);
  });

  test("a turn never queued is its writer's while the claim holds, then ended", async () => {
    const held = passOver(queued({ changedAt: QUEUED_AT }), {
      at: QUEUED_AT + 5 * 60_000,
      outcome: null,
    });
    await held.run();
    expect(held.steps).toEqual([]);
    const gone = passOver(queued({ changedAt: QUEUED_AT }), {
      at: QUEUED_AT + 11 * 60_000,
      outcome: null,
      turn: { state: "no_decision", decision: null },
    });
    await gone.run();
    expect(gone.steps).toEqual(["end", "requeue"]);
  });
});

describe("an introduction being posted", () => {
  test("is placed once its post went out", async () => {
    const pass = passOver(
      introOf({ state: "posting", attempt: 1, turnId: turnIdOf() }),
      { at: QUEUED_AT + HOUR },
    );
    expect((await pass.run()).posted).toBe(1);
    expect(pass.steps).toEqual(["placed"]);
  });
});

describe("an introduction's turn input", () => {
  const BY_INVITE = { invited: true, emoji: false };
  const about = { name: "payments", topic: "Card payments", purpose: "Ops" };

  test("holds the channel and its messages in data blocks, their ts and writers its sources", () => {
    const input = channelIntroductionTurnInput(
      about,
      [
        { ts: "1.000001", slackUserId: "U1", text: "first" },
        { ts: "2.000002", slackUserId: "U2", text: "second" },
      ],
      BY_INVITE,
      null,
    );
    expect(input.sources).toEqual([
      { ts: "1.000001", slackUserId: "U1" },
      { ts: "2.000002", slackUserId: "U2" },
    ]);
    expect(input.text).toContain("name: #payments");
    expect(input.text).toContain("[message] first\n");
    expect(input.text).toContain("[message] second");
  });

  test("drops the oldest messages until it fits", () => {
    const messages = [
      { ts: "1.000001", slackUserId: "U1", text: "a".repeat(400) },
      { ts: "2.000002", slackUserId: "U2", text: "newest" },
    ];
    const whole = channelIntroductionTurnInput(
      about,
      messages,
      BY_INVITE,
      null,
    );
    const fitted = channelIntroductionTurnInput(
      about,
      messages,
      BY_INVITE,
      null,
      whole.text.length - 1,
    );
    expect(fitted.sources).toEqual([{ ts: "2.000002", slackUserId: "U2" }]);
    expect(fitted.text).not.toContain("a".repeat(400));
  });

  test("with no messages says so, and has no sources", () => {
    const input = channelIntroductionTurnInput(about, [], BY_INVITE, "ko");
    expect(input.sources).toEqual([]);
    expect(input.text).toContain(
      "Its people wrote nothing in the week before you joined.",
    );
  });

  test("starts with who connected the agent: a person who invited it, or one who chose the channel in the console", () => {
    const first = (invited: boolean) =>
      channelIntroductionTurnInput(
        about,
        [],
        { invited, emoji: false },
        null,
      ).text.split(",")[0];
    expect(first(true)).toBe("A person just invited you to this Slack channel");
    expect(first(false)).toBe(
      "A person just connected you to this Slack channel in the console",
    );
  });

  test("says a 🤖 calls the agent too, only where its app hears emoji", () => {
    const line = (emoji: boolean) =>
      channelIntroductionTurnInput(about, [], { invited: true, emoji }, null)
        .text;
    expect(line(true)).toContain("a 🤖 put on a message calls you");
    expect(line(false)).not.toContain("🤖");
  });
});

describe("what an introduction is written in", () => {
  const BARE = { name: "proj-handbook-team", topic: "", purpose: "" };
  const follows = { fixedLanguage: null, inviterLanguage: null } as const;
  const said = [{ text: "the deploy failed again" }];

  test("the language the agent's release fixed, whatever the channel is written in", () => {
    const intro = { fixedLanguage: "ja", inviterLanguage: "ko" } as const;
    expect(channelIntroductionLanguage(intro, BARE, said)).toBe("ja");
    expect(channelIntroductionLanguage(intro, BARE, [])).toBe("ja");
  });

  test("the channel's own, as its messages show the agent, once it has any", () => {
    expect(
      channelIntroductionLanguage(
        { ...follows, inviterLanguage: "ko" },
        { ...BARE, topic: "배포 현황을 공유합니다" },
        said,
      ),
    ).toBeNull();
  });

  test.each([
    ["its topic", { topic: "매일 아침 배포 현황" }, "ko"],
    ["its purpose", { purpose: "リリースの相談をする場所" }, "ja"],
    ["an English topic", { topic: "Where we share the deploys" }, "en"],
    ["its name", { name: "배포-알림" }, "ko"],
  ] as const)(
    "with no message, %s before the inviter's",
    (_, about, language) => {
      expect(
        channelIntroductionLanguage(
          { ...follows, inviterLanguage: language === "ja" ? "ko" : "ja" },
          { ...BARE, ...about },
          [],
        ),
      ).toBe(language);
    },
  );

  test("then the inviter's, a name in Latin letters saying nothing, then the default", () => {
    expect(
      channelIntroductionLanguage(
        { ...follows, inviterLanguage: "ko" },
        BARE,
        [],
      ),
    ).toBe("ko");
    expect(channelIntroductionLanguage(follows, BARE, [])).toBe("en");
  });

  test("the turn is told it, or to go by the channel's messages", async () => {
    const at = QUEUED_AT + HOUR;
    const silent = passOver(introOf({ fixedLanguage: "ko" }), {
      at,
      channel: "silent",
    });
    await silent.run();
    expect(silent.woken[0]?.text).toContain("here once: in Korean, say");
    const spoken = passOver(introOf({ inviterLanguage: "ko" }), { at });
    await spoken.run();
    expect(spoken.woken[0]?.text).toContain(
      "here once: in the channel's own language, say",
    );
  });

  test("a greeting: the inviter's where the channel is not read, the channel's where it was", async () => {
    const at = QUEUED_AT + HOUR;
    const quiet = passOver(introOf({ quiet: true, inviterLanguage: "ja" }), {
      at,
    });
    await quiet.run();
    expect(quiet.steps).toEqual(["guests", "greet:ja"]);
    for (const channel of ["korean", "after a long post"] as const) {
      const broke = passOver(introOf({ inviterLanguage: "ja" }), {
        at,
        channel,
        woke: { outcome: "no_budget" },
      });
      await broke.run();
      expect(broke.steps.at(-1)).toBe("greet:ko");
    }
  });
});
