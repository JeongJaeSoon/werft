import { describe, expect, test } from "bun:test";
import {
  SLACK_EMPTIED_LINES,
  type SlackEmptiedNotice,
  slackNoticeEmptied,
} from "./slack-emptied-notice.ts";
import {
  SLACK_NOTICE_KINDS,
  type SlackNoticeName,
  slackNoticeShown,
} from "./slack-notice-kinds.ts";
import { SLACK_NOTICE_MESSAGES } from "./slack-notices.ts";
import { SLACK_PUBLIC_LINES } from "./slack-public-lines.ts";

const LOCALES = ["ko", "ja", "en"] as const;
const NAMES = (Object.keys(SLACK_NOTICE_KINDS) as SlackNoticeName[]).filter(
  (name) => (SLACK_NOTICE_KINDS[name] as { kind: string }).kind !== "part",
);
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

/** The words of the notice `name` as they are written, blanks and all. */
const written = (name: string, locale: (typeof LOCALES)[number]) =>
  (name.startsWith("everyone.")
    ? (SLACK_PUBLIC_LINES[locale] as Record<string, string>)[name.slice(9)]
    : (SLACK_NOTICE_MESSAGES[locale] as Record<string, string>)[name]) ?? "";

/** Words that have the reader go on with the work, or tell of more to come. */
const INVITES =
  /다시 (?:불러|말해|시도해|요청|보내|해 보세요|맡)|이어서|이어 가려|呼んで|もう一度|再度|try again|ask again|call me|mention me|to continue|send it again/i;

describe("what a notice becomes once its session is emptied", () => {
  const asks = NAMES.filter((name) => {
    const { kind, sign } = slackNoticeShown(name);
    return (
      kind === "going" ||
      kind === "own" ||
      sign === "waiting" ||
      sign === "your_turn"
    );
  });
  test("one that waits, or has a person do something, goes", () => {
    expect(asks.length).toBeGreaterThan(50);
    for (const name of asks) {
      expect([name, slackNoticeEmptied(notice(name))]).toEqual([name, "gone"]);
    }
  });

  test.each([
    "workStarted",
    "continuesOnWeb",
    "threadMovedOn",
    "restarted",
    "codeChannelOpened",
    "cleanupDeferredSession",
  ] as const)("%s, which says work goes on, goes", (name) => {
    expect(slackNoticeEmptied(notice(name))).toBe("gone");
  });

  test.each(LOCALES)(
    "what stays holds no word of the session's and invites to nothing (%s)",
    (locale) => {
      for (const name of NAMES) {
        const own = written(name, locale);
        for (const row of [
          notice(name, { locale }),
          notice(name, { locale, text: own, bare: true }),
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
    const text = SLACK_NOTICE_MESSAGES.en.workerGone;
    const row = notice("workerGone", { text, bare: true });
    expect(slackNoticeEmptied(row)).toBe("as_is");
    const words = { tells: "workerGone", text } as const;
    expect(slackNoticeEmptied({ ...row, bare: false })).toEqual(words);
    expect(slackNoticeEmptied({ ...row, text: `${text} ${CONTENT}` })).toEqual(
      words,
    );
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
      for (const locale of LOCALES) {
        expect(
          slackNoticeEmptied(
            notice("request.permission", { locale, settled, request: true }),
          ),
        ).toEqual({ tells, text: SLACK_EMPTIED_LINES[locale][line] });
      }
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
