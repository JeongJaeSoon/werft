// What a standing notice's post shows once its thing ended, by the one standard
// for every name, and that nothing else redraws one.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import {
  SLACK_NOTICE_MESSAGES,
  SLACK_STANDING_NAMES,
  type SlackStandingName,
  slackNoticeSaid,
  slackNoticeShown,
  slackNoticeUntil,
  slackWerftWord,
} from "@werft-ai/contracts";
import {
  noticeStandingOf,
  STANDING_RULES,
  type StandingFact,
  type SurfaceCardClaim,
  type SurfaceCardSettleStore,
  type SurfaceCardStanding,
} from "@werft-ai/platform";
import { settleSlackCards } from "./slack-card-settle.ts";
import { slackNoticeNow } from "./slack-notice-over.ts";

const NAMES = SLACK_STANDING_NAMES;
const SAID = "What it says";

const claimOf = (
  tells: SlackStandingName,
  over: Partial<SurfaceCardClaim> = {},
): SurfaceCardClaim => ({
  id: crypto.randomUUID(),
  claimToken: crypto.randomUUID(),
  workspaceId: crypto.randomUUID(),
  appId: crypto.randomUUID(),
  sessionId: null,
  channelId: "C0OPS",
  messageTs: "1761300000.000100",
  dedupeKey: "a key",
  rendered: null,
  uncertainRev: 0,
  uncertain: false,
  inherited: false,
  attempts: 0,
  kind: "failure_notice",
  surfaceUserId: null,
  ...over,
  body: {
    tells,
    text: SAID,
    locale: "ko",
    link_url: "https://werft.example/sessions/1",
    blocks: [
      { type: "section", text: { type: "mrkdwn", text: SAID } },
      { type: "actions", elements: [{ type: "button", action_id: "a" }] },
    ],
    ...over.body,
  },
});

test.each(NAMES)(
  "%s: a person's turn keeps its words and says how it came out, and anything else goes",
  async (name) => {
    for (const standing of ["went_on", "over"] as const) {
      const now = await slackNoticeNow(claimOf(name), name, { standing });
      if (now === "keep") throw new Error("left as it was");
      expect(now.rendered).toBe(standing);
      const drawn = JSON.stringify(now);
      // Nothing to press, and no link in place of a result.
      expect(drawn).not.toContain('"button"');
      expect(drawn).not.toContain("werft.example");
      // The account connected, its question takes the place of the asking.
      const asked = name === "account.connect" && standing === "went_on";
      if (slackNoticeShown(name).later === "gone" || asked) {
        expect(now.removed).toBe(true);
        continue;
      }
      expect(now.removed).toBeUndefined();
      expect(now.text).toContain(SAID);
      expect(JSON.stringify(now.blocks)).toContain(SAID);
      expect(now.text.split("\n").at(-1)).not.toBe(SAID);
    }
  },
);

const lapses = (name: SlackStandingName) => {
  const until = slackNoticeUntil(name);
  const rules: readonly (readonly string[])[] = until
    ? STANDING_RULES[until]
    : [];
  return rules.some(([fact]) => fact === "ask_lapsed");
};

test.each(NAMES.filter(lapses))(
  "%s: a day on, its post says what is needed and nothing of what an answer brings, with nothing to press",
  async (name) => {
    const over = "What is needed";
    const claim = claimOf(name);
    const now = await slackNoticeNow(
      { ...claim, body: { ...claim.body, over } },
      name,
      { standing: "lapsed" },
    );
    expect(now).toMatchObject({ rendered: "lapsed", text: over });
    const drawn = JSON.stringify(now);
    expect(drawn).not.toContain(SAID);
    expect(drawn).not.toContain('"button"');
    expect(drawn).not.toContain("werft.example");
  },
);

test("work that goes on reads the same whatever had cut it", async () => {
  const lines = await Promise.all(
    (
      [
        "ownershipLost",
        "turnStalled",
        "model.removed",
        "workStopped",
        "needsPersonInput",
      ] as const
    ).map(async (name) => {
      const now = await slackNoticeNow(claimOf(name), name, {
        standing: "went_on",
      });
      return now === "keep" ? now : now.text.split("\n").at(-1);
    }),
  );
  expect(new Set(lines)).toEqual(new Set([slackWerftWord("ko", "wentOn")]));
});

test.each([
  ["ko", "이어서 했습니다", "이어서 하다가 멈췄습니다"],
  ["en", "Carried on and finished", "Carried on, then stopped partway"],
  ["ja", "続きを終えました", "続きを進めましたが、途中で止まりました"],
] as const)(
  "a cut-off turn's says how what went on came out (%s)",
  async (locale, finished, brokeOff) => {
    const drawn = (now: SurfaceCardStanding) =>
      slackNoticeNow(
        claimOf("workerGone", { body: { text: SAID, locale } }),
        "workerGone",
        now,
      );
    expect(await drawn({ standing: "finished" })).toMatchObject({
      rendered: "finished",
      text: `${SAID}\n${finished}`,
    });
    expect(await drawn({ standing: "broke_off", forNow: true })).toMatchObject({
      rendered: "now:broke_off",
      text: `${SAID}\n${brokeOff}`,
    });
  },
);

test("one that still holds is left alone, and drawn again only where its post may show other words", async () => {
  const name = "mentionLate";
  const now = (over: Partial<SurfaceCardClaim>) =>
    slackNoticeNow(claimOf(name, over), name, { standing: "up" });
  expect(await now({})).toBe("keep");
  expect(await now({ rendered: "said:mentionLate" })).toBe("keep");
  const again = { rendered: "said:mentionLate" };
  expect(await now({ rendered: "said:mentionWaiting" })).toMatchObject(again);
  expect(await now({ uncertain: true })).toMatchObject(again);
  expect(await now({ inherited: true })).toMatchObject(again);
});

test("a muted thread's line on progress says that it stops there", async () => {
  expect(
    await slackNoticeNow(claimOf("mentionLate"), "mentionLate", {
      standing: "muted",
    }),
  ).toMatchObject({
    rendered: "muted",
    text: SLACK_NOTICE_MESSAGES.ko.mentionMuted,
  });
});

test("a thread its session's no more is told how it came out, and not of what", async () => {
  const now = await slackNoticeNow(
    claimOf("ownershipLost", { detached: true }),
    "ownershipLost",
    { standing: "went_on" },
  );
  expect(JSON.stringify(now)).not.toContain(SAID);
  expect(now).toMatchObject({ text: slackWerftWord("ko", "wentOn") });
});

test("an end that may be taken back is drawn as one, with its buttons back once it is, and takes no post down", async () => {
  const name = "ownershipLost";
  const ended = { standing: "went_on", forNow: true } as const;
  const drawn = await slackNoticeNow(claimOf(name), name, ended);
  expect(drawn).toMatchObject({ rendered: "now:went_on" });
  expect(JSON.stringify(drawn)).not.toContain('"button"');

  const claim = claimOf(name, { rendered: "now:went_on" });
  const again = await slackNoticeNow(claim, name, { standing: "up" });
  expect(again).toMatchObject({ rendered: `said:${name}` });
  expect(JSON.stringify(again)).toContain('"button"');
  expect(JSON.stringify(again)).not.toContain(slackWerftWord("ko", "wentOn"));

  for (const gone of NAMES.filter(
    (each) => slackNoticeShown(each).later === "gone",
  )) {
    expect(await slackNoticeNow(claimOf(gone), gone, ended)).toBe("keep");
  }
});

test("the first fact that holds says how it ended, whatever else does", () => {
  const holds =
    (...facts: StandingFact[]) =>
    (fact: StandingFact) =>
      facts.includes(fact);
  expect(noticeStandingOf("ownershipLost", holds())).toBe("up");
  expect(
    noticeStandingOf("ownershipLost", holds("gone_on", "later_turn_open")),
  ).toBe("went_on");
  expect(
    noticeStandingOf("ownershipLost", holds("gone_on", "session_over")),
  ).toBe("over");
  expect(noticeStandingOf("mentionLate", holds("thread_muted"))).toBe("muted");
});

test("one that now says how it ended leads to its session again", async () => {
  const sessionId = crypto.randomUUID();
  const claim = claimOf("mentionLate", {
    sessionId,
    rendered: "said:returnsBudget",
  });
  const due = [
    {
      ...claim,
      body: slackNoticeSaid("en", { message: "returnsGaveUp" }),
    },
  ];
  const edits: string[] = [];
  await settleSlackCards({
    store: {
      expireInflight: async () => 0,
      markDue: async () => 0,
      claim: async () => due.splice(0),
      standing: async () => ({ standing: "up" }),
      beginSend: async () => new Date(),
      finish: async () => true,
    } as unknown as SurfaceCardSettleStore,
    slack: {
      updateMessage: async (_token, edit) => {
        edits.push(JSON.stringify(edit));
      },
    },
    botToken: async () => crypto.randomUUID(),
    logger: { info: () => {}, warn: () => {} },
    consoleOrigin: "https://werft.example",
    batchSize: 1,
    deadline: Date.now() + 1000,
  });
  expect(edits).toHaveLength(1);
  expect(edits[0]).toContain(`https://werft.example/sessions/${sessionId}`);
});

// The restart list's [Set again] changes one line of a list that stays: it is
// no standing notice.
test("only the one redraw edits or takes down a post", () => {
  const callers = readdirSync(import.meta.dir)
    .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
    .filter((file) =>
      /\.(updateMessage|removeMessage)\??\.?\(|host\.edit\(/.test(
        readFileSync(`${import.meta.dir}/${file}`, "utf8"),
      ),
    );
  expect(callers.sort()).toEqual([
    "slack-card-settle.ts",
    "slack-interactions.ts",
    // What is over with its session, whose row is gone.
    "slack-post-removals.ts",
    "slack-restart-notice.ts",
  ]);
});
