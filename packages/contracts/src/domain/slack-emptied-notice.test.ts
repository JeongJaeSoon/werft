import { describe, expect, test } from "bun:test";
import { EMPTIED_LINES } from "../notices/emptied.ts";
import { slackLineWordings } from "../notices/slack-lines.ts";
import {
  type SlackEmptiedNotice,
  slackNoticeEmptied,
} from "./slack-emptied-notice.ts";
import {
  SLACK_NOTICE_NAMES,
  type SlackNoticeName,
  slackNoticeShown,
} from "./slack-notice-kinds.ts";
import { SLACK_NOTICE_MESSAGES } from "./slack-notices.ts";

const LOCALES = ["ko", "ja", "en"] as const;
const CONTENT = "deploy the site";

const notice = (
  tells: SlackNoticeName,
  over: Partial<SlackEmptiedNotice> = {},
): SlackEmptiedNotice => ({
  tells,
  locale: "en",
  text: CONTENT,
  bare: false,
  settled: null,
  request: false,
  run: null,
  ...over,
});

/** Words that have the reader go on with the work, or tell of more to come. */
const INVITES =
  /다시 (?:불러|멘션|말해|시도해|요청|부탁|보내|맡)|이어서|이어 가려|呼んで|もう一度|再度|try again|ask again|call me|mention me|to continue|send it again/i;

describe("what a notice becomes once its session is emptied", () => {
  test("one that waits, or has a person do something, goes", () => {
    const asks = SLACK_NOTICE_NAMES.filter((name) => {
      const { kind, sign } = slackNoticeShown(name);
      return (
        kind === "going" ||
        kind === "own" ||
        sign === "waiting" ||
        sign === "your_turn"
      );
    });
    expect(asks.length).toBeGreaterThan(50);
    for (const name of asks)
      expect([name, slackNoticeEmptied(notice(name))]).toEqual([name, "gone"]);
  });

  test.each([
    "workStarted",
    "continuesOnWeb",
    "threadMovedOn",
    "restarted",
    "codeChannelOpened",
    "replyUndelivered",
    "returnsBudget",
    "routine.digest",
    "botTalkWaitsForPerson",
    "outsidePauseBlocked",
    "channelSharedAdmin",
  ] as const)("%s, which says work goes on or is left to do, goes", (name) => {
    expect(slackNoticeEmptied(notice(name))).toBe("gone");
  });

  test.each([
    ["routineServerDown", "runSkipped"],
    ["workStopped", "stopped"],
    ["turnStopped", "turnStopped"],
    ["failed", "notDone"],
    ["mentionFailed", "unanswered"],
    ["save.unsaved_by_shutdown", "notSaved"],
    ["wait.expired", "waitOver"],
    // Names of an earlier version, whose posts may still be up.
    ["toolCallLimit", "turnStopped"],
    ["noCapacity", "notStarted"],
    ["routineRunTokenMax", "runStopped"],
  ] as const)("%s leaves the one line of what it told: %s", (name, line) => {
    for (const locale of LOCALES)
      expect(slackNoticeEmptied(notice(name, { locale }))).toEqual({
        tells: name,
        text: EMPTIED_LINES[line][locale],
      });
  });

  test.each(["muteOn", "muteOff", "agentAccountGuestPaused"] as const)(
    "%s, the record of a setting, stays in its own words",
    (name) => {
      for (const locale of LOCALES) {
        const text = SLACK_NOTICE_MESSAGES[locale][name];
        expect(
          slackNoticeEmptied(notice(name, { locale, text, bare: true })),
        ).toBe("as_is");
        expect(slackNoticeEmptied(notice(name, { locale, text }))).toEqual({
          tells: name,
          text,
        });
      }
    },
  );

  test.each(LOCALES)(
    "[보안] what stays holds no word of the session's and invites to nothing (%s)",
    (locale) => {
      for (const name of SLACK_NOTICE_NAMES) {
        const own = slackLineWordings(name).map((words) => words[locale]);
        for (const row of [
          notice(name, { locale }),
          ...own.map((text) => notice(name, { locale, text, bare: true })),
        ]) {
          const next = slackNoticeEmptied(row);
          if (next === "gone") continue;
          const text = next === "as_is" ? row.text : next.text;
          expect([name, text]).not.toEqual([name, CONTENT]);
          expect(`${name}: ${text}`).not.toMatch(/https?:|<|\{(?!count\})/);
          expect(`${name}: ${text}`).not.toMatch(INVITES);
        }
      }
    },
  );

  test("its own words stay only where they are all it shows", () => {
    const text = SLACK_NOTICE_MESSAGES.en.muteOn;
    const words = { tells: "muteOn", text } as const;
    expect(
      slackNoticeEmptied(notice("muteOn", { text: `${text} ${CONTENT}` })),
    ).toEqual(words);
  });

  test.each([
    ["allowed", "request.granted", "allowed"],
    ["allowedSession", "request.granted", "allowed"],
    ["approved", "request.granted", "allowed"],
    ["answered", "request.granted", "answered"],
    ["denied", "request.refused", "refused"],
    ["rejected", "request.refused", "refused"],
    ["expired", "request.over", "over"],
  ] as const)(
    "the card of a request that was %s says so and no more",
    (settled, tells, line) => {
      for (const locale of LOCALES)
        expect(
          slackNoticeEmptied(
            notice("request.permission", { locale, settled, request: true }),
          ),
        ).toEqual({ tells, text: EMPTIED_LINES[line][locale] });
    },
  );

  test("the card of a request that still waits goes", () => {
    expect(
      slackNoticeEmptied(notice("request.permission", { request: true })),
    ).toBe("gone");
  });

  test.each([
    ["ended", "routineRunEnded"],
    ["stopped", "routineRunStopped"],
    ["failed", "routineRunFailed"],
    ["skipped", "routineRunSkipped"],
  ] as const)(
    "the first line of a routine's run that %s says so",
    (run, tells) => {
      expect(slackNoticeEmptied(notice("routineLabel", { run }))).toEqual({
        tells,
        text: SLACK_NOTICE_MESSAGES.en[tells],
      });
    },
  );

  test("the first line of a run that goes on goes", () => {
    expect(slackNoticeEmptied(notice("routineLabel"))).toBe("gone");
  });
});
