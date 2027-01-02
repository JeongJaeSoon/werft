import { describe, expect, test } from "bun:test";
import { EMPTIED_LINES } from "./emptied.ts";
import { type NoticePhase, noticePhase } from "./events.ts";
import {
  anchor,
  answer,
  ask,
  going,
  type LineDefinition,
  type LineForm,
  type LineSaid,
  letter,
  lineSentences,
  result,
  UNDER_WAY,
} from "./line.ts";
import { READERS_BEFORE } from "./slack-lines.readers.fixture.ts";
import {
  filledIn,
  isSlackNoticeName,
  SLACK_LINES,
  SLACK_NOTICE_NAMES,
  slackLineText,
  slackLineWords,
  slackNoticeMayFallToThread,
  slackNoticeShown,
} from "./slack-lines.ts";

const LOCALES = ["ko", "en", "ja"] as const;
const words = (ko: string, en = "It is done.", ja = "終わりました。") => ({
  ko,
  en,
  ja,
});
const SAID = words("끝났습니다.");

const MAY: Readonly<Record<NoticePhase, readonly LineForm[]>> = {
  during: ["going"],
  waits_person: ["ask", "letter"],
  ended: ["result", "letter"],
  opens: ["anchor", "letter"],
  told: ["answer"],
  changed: ["result", "letter"],
};
/** A heading beside its card or thread, which ends in no period. */
const HEADINGS = [
  "routineLabel",
  "routine.card",
  "routine.digest",
  "published.team",
];
/** A whole list of commands, which is what was asked for. */
const LISTS = ["commandHelp", "commandHelpStop"];
/** The longest that is still read at a glance; a cause may take it all. */
const LONGEST = { ko: 130, en: 240, ja: 125 } as const;
const ENDS = {
  ko: /[.?](?=\s|$)/g,
  en: /[.?](?=\s|$)/g,
  ja: /[。？]/g,
} as const;
/** Korean in the casual polite form; "해 주세요" and "할까요?" are not it. */
const CASUAL = /(?<![가-힣]*(?:세|까|필|중|주))(?<=[가-힣])요(?![가-힣])/;

const casual = ({ ko }: { ko: string }) => CASUAL.test(ko);

const casesOf = (said: LineSaid | { of: Record<string, LineSaid> }) =>
  "of" in said ? Object.values(said.of) : [said];

/** What of a definition breaks the standard; nothing for one that meets it. */
function faultsOf(key: string, line: LineDefinition): string[] {
  const faults: string[] = [];
  const phase = noticePhase(line.on);
  if (!MAY[phase].includes(line.form)) {
    faults.push(`${line.form} on what is ${phase}`);
  }
  if (line.form === "going" && !Object.hasOwn(UNDER_WAY, key)) {
    faults.push("one more line on work under way");
  }
  if (line.form === "letter") return faults;
  const all = {
    ...line.says,
    ...("becomes" in line ? line.becomes : {}),
  } as Record<string, LineSaid | { of: Record<string, LineSaid> }>;
  for (const [name, said] of Object.entries(all)) {
    for (const one of casesOf(said)) {
      if ("everyone" in one && one.everyone !== undefined) {
        if (!isSlackNoticeName(one.everyone)) faults.push(`${name}: everyone`);
        else if (slackNoticeShown(one.everyone).to !== "everyone") {
          faults.push(`${name}: everyone is told what is one person's`);
        }
        if (line.to !== "one") faults.push(`${name}: everyone is told twice`);
      }
      const sentences = lineSentences(one);
      if (sentences.length > 2) faults.push(`${name}: over two sentences`);
      for (const locale of LOCALES) {
        const texts = sentences.map((sentence) => sentence[locale]);
        const slots = (at: (typeof LOCALES)[number]) =>
          [
            ...new Set(
              sentences.flatMap((one) => one[at].match(/\{\w+\}/g) ?? []),
            ),
          ]
            .sort()
            .join();
        if (slots(locale) !== slots("ko")) {
          faults.push(`${name}: ${locale} fills in something else`);
        }
        if (texts.some((text) => text.trim() === "")) {
          faults.push(`${name}: ${locale} is empty`);
        }
        if (
          !HEADINGS.includes(name) &&
          !LISTS.includes(name) &&
          texts.some((text) => (text.match(ENDS[locale]) ?? []).length !== 1)
        ) {
          faults.push(`${name}: ${locale} is not one sentence a slot`);
        }
        if (!LISTS.includes(name) && texts.join(" ").length > LONGEST[locale]) {
          faults.push(`${name}: ${locale} is too long`);
        }
      }
      // The line that is its link is no sentence of its own.
      const { link } = one;
      if (link && LOCALES.some((at) => !/\[[^[\]]+\]/.test(link[at]))) {
        faults.push(`${name}: its link line has no words to press`);
      }
      if ([...sentences, ...(link ? [link] : [])].some(casual)) {
        faults.push(`${name}: casual Korean`);
      }
    }
  }
  return faults;
}

describe("the standard of a line", () => {
  test.each(Object.entries(SLACK_LINES) as [string, LineDefinition][])(
    "%s meets it",
    (key, line) => {
      expect(faultsOf(key, line)).toEqual([]);
    },
  );

  test("one event has one line for the same readers, but for what it turns into", () => {
    const seen = new Map<string, string>();
    const twice: string[] = [];
    for (const [key, line] of Object.entries(SLACK_LINES) as [
      string,
      LineDefinition,
    ][]) {
      // The lines under an answer are one post; what stands beside another
      // definition is the other half of one telling.
      if (line.to === "answer" || ("beside" in line && line.beside)) continue;
      const at = `${line.on} to ${line.to}`;
      const other = seen.get(at);
      if (other !== undefined) twice.push(`${other} and ${key}: ${at}`);
      seen.set(at, key);
    }
    expect(twice).toEqual([]);
  });

  test("a line that stands beside another names one that is there", () => {
    for (const line of Object.values(SLACK_LINES) as LineDefinition[])
      if ("beside" in line && line.beside !== undefined)
        expect(Object.keys(SLACK_LINES)).toContain(line.beside);
  });

  const fine = { sign: "note", to: "thread", emptied: "gone" } as const;
  test.each<[string, LineDefinition, string]>([
    [
      "a second line on work under way",
      going({
        on: "call.late",
        sign: "waiting",
        to: "thread",
        until: "mention_over",
        says: { added: { doing: SAID, lasts: SAID } },
      }),
      "one more line on work under way",
    ],
    [
      "a result of work still going on",
      result({ ...fine, on: "wait.armed", says: { added: { done: SAID } } }),
      "result on what is during",
    ],
    [
      "an ask nobody is waited for",
      ask({
        ...fine,
        on: "turn.failed",
        act: "button",
        until: "work_goes_on",
        says: { added: { decide: SAID, effect: SAID } },
      }),
      "ask on what is ended",
    ],
    [
      "two sentences in one slot",
      result({
        ...fine,
        on: "turn.failed",
        says: { added: { done: words("끝났습니다. 확인해 주세요.") } },
      }),
      "added: ko is not one sentence a slot",
    ],
    [
      "casual Korean",
      result({
        ...fine,
        on: "turn.failed",
        says: { added: { done: words("끝났어요.") } },
      }),
      "added: casual Korean",
    ],
    [
      "a value one language leaves out",
      result({
        ...fine,
        on: "turn.failed",
        says: { added: { done: words("{name} 일이 끝났습니다.") } },
      }),
      "added: en fills in something else",
    ],
    [
      "a link line with nothing to press",
      result({
        ...fine,
        on: "turn.failed",
        says: { added: { done: SAID, link: words("웹에서 보기") } },
      }),
      "added: its link line has no words to press",
    ],
    [
      "a language left empty",
      result({
        ...fine,
        on: "turn.failed",
        says: { added: { done: words("끝났습니다.", " ") } },
      }),
      "added: en is empty",
    ],
  ])("%s does not", (_, line, fault) => {
    expect(faultsOf("added", line)).toContain(fault);
  });
});

test("a slot left out of a definition does not compile", () => {
  const thread = { to: "thread", sign: "note", emptied: "gone" } as const;
  const asks = { ...thread, on: "turn.cut", act: "button" } as const;
  ask({
    ...asks,
    until: "work_goes_on",
    // @ts-expect-error an ask says what follows
    says: { added: { decide: SAID } },
  });
  // @ts-expect-error an ask says when it is over
  ask({ ...asks, says: { added: { decide: SAID, effect: SAID } } });
  result({
    ...thread,
    on: "turn.failed",
    // @ts-expect-error a reason says what to do next, or that there is nothing
    says: { added: { reason: SAID } },
  });
  // @ts-expect-error an anchor says where the work goes on
  anchor({ ...thread, on: "thread.moved", says: { added: { what: SAID } } });
  // @ts-expect-error an answer is done, or has its reason
  answer({ on: "press.done", sign: "done", to: "one", says: { added: {} } });
  going({
    on: "call.late",
    sign: "waiting",
    to: "thread",
    until: "mention_over",
    // @ts-expect-error what goes on says how long it does
    says: { added: { doing: SAID } },
  });
  letter({
    on: "session.ended",
    to: "dm",
    // @ts-expect-error a letter's words are those of a notice
    notice: "no_such_notice",
    says: {},
  });
  result({
    ...thread,
    on: "turn.failed",
    // @ts-expect-error each language has its words
    says: { added: { done: { ko: "끝났습니다.", en: "It is done." } } },
  });
  // @ts-expect-error a name that says two things is asked for one of them
  expect(() => slackLineWords("wait.armed")).toThrow();
});

describe("[보안] who reads a line", () => {
  const before = new Map(
    Object.entries(READERS_BEFORE).flatMap(([to, names]) =>
      names.map((name) => [name, to] as const),
    ),
  );

  test("is nobody new: what one person was told is told to no one else", () => {
    const wider = [...before].filter(([name, to]) => {
      const shown = isSlackNoticeName(name) && slackNoticeShown(name);
      return to !== "everyone" && shown && shown.to !== to;
    });
    // It was under the agent's own answer in the thread all along.
    expect(wider.map(([name]) => name)).toEqual(["account.used"]);
  });

  test("only that the writer is not known may fall to the thread", () => {
    expect(
      SLACK_NOTICE_NAMES.filter(
        (name) =>
          slackNoticeShown(name).to !== "everyone" &&
          slackNoticeMayFallToThread(name),
      ),
    ).toEqual(["authorUnconfirmed"]);
    for (const locale of LOCALES)
      expect(slackLineWords("authorUnconfirmed")[locale]).not.toMatch(/[{<]/);
  });

  test("a post an earlier version put up is still known by its name", () => {
    expect([...before.keys()].filter((n) => !isSlackNoticeName(n))).toEqual([]);
  });
});

test("what is left of an emptied line is one sentence in each language", () => {
  for (const line of Object.values(EMPTIED_LINES))
    for (const locale of LOCALES) {
      expect(line[locale].match(ENDS[locale])).toHaveLength(1);
      expect(line.ko).not.toMatch(CASUAL);
    }
});

test("a value is filled in once, and never read for another", () => {
  expect(filledIn("{a} {b} {c}", { a: "{b}", b: 2 })).toBe("{b} 2 {c}");
  expect(
    slackLineText("ko", "wait.armed", { pr: "#1", until: "내일" }, "pr_merged"),
  ).toBe("#1의 병합이 끝나면 이어서 하겠습니다. 내일까지 기다립니다.");
});
