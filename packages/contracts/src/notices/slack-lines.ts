import type { UserLocale } from "../access-control/auth.ts";
import type { NoticeText } from "./definition.ts";
import {
  type Emptied,
  LINE_LOOK,
  type LineDefinition,
  type LineForm,
  type LineSaid,
  lineSentences,
  lineText,
  type SlackNoticeSign,
  type Until,
} from "./line.ts";
import { ANSWER_LINES } from "./lines/answers.ts";
import { CALL_LINES } from "./lines/calls.ts";
import { CHANNEL_LINES } from "./lines/channels.ts";
import { ENDING_LINES } from "./lines/endings.ts";
import { LETTER_LINES } from "./lines/letters.ts";
import { PRESS_LINES } from "./lines/presses.ts";
import { REQUEST_LINES } from "./lines/requests.ts";
import { SCHEDULE_LINES } from "./lines/schedules.ts";
import { WORK_LINES } from "./lines/work.ts";
import { RETIRED_LINES } from "./retired.ts";

/**
 * Every line Werft posts in Slack, each written once. Who reads it, how it
 * looks, when it comes down, what is left of it and its words in each language
 * are all read off its definition; nothing else may say any of them.
 */
export const SLACK_LINES = {
  ...CALL_LINES,
  ...WORK_LINES,
  ...ANSWER_LINES,
  ...ENDING_LINES,
  ...REQUEST_LINES,
  ...PRESS_LINES,
  ...SCHEDULE_LINES,
  ...CHANNEL_LINES,
  ...LETTER_LINES,
} as const;

type Lines = typeof SLACK_LINES;
type Said<D> = D extends { says: infer S } ? S : never;
type Became<D> = D extends { becomes: infer B } ? B : never;
type Merged<U> = (U extends unknown ? (given: U) => void : never) extends (
  given: infer I,
) => void
  ? I
  : never;
type Worded = Exclude<Lines[keyof Lines], { form: "letter" }>;
/** What each name says, or each of its cases does. */
type Words = Merged<Said<Worded>> & Merged<Became<Worded>>;
type Letters = Merged<Said<Extract<Lines[keyof Lines], { form: "letter" }>>>;

/** A name a line of today is posted under. */
export type SlackLineName = (keyof Words | keyof Letters) & string;
/** What a post of Werft's says it is, by this version or an earlier one. */
export type SlackNoticeName = SlackLineName | keyof typeof RETIRED_LINES;

/** The cases a name's words tell apart; none for one that says one thing. */
export type SlackLineCase<N extends keyof Words> = Words[N] extends {
  of: infer O;
}
  ? keyof O & string
  : never;
/** The names with one wording. */
export type SlackNoticeMessage = {
  [N in keyof Words]: Words[N] extends { of: unknown } ? never : N;
}[keyof Words] &
  string;

type Retired = typeof RETIRED_LINES;
/** A name that is up only while what it says still holds. */
export type SlackStandingName =
  | StandingToday
  | {
      [N in keyof Retired]: Retired[N] extends { until: Until } ? N : never;
    }[keyof Retired];
type StandingToday = {
  [K in keyof Lines]: Lines[K] extends { until: "redrawn" }
    ? never
    : Lines[K] extends { form: "anchor"; until: Until }
      ? keyof Said<Lines[K]> | keyof Became<Lines[K]>
      : Lines[K] extends { until: Until }
        ? keyof Said<Lines[K]>
        : {
            [N in keyof Said<Lines[K]>]: Said<Lines[K]>[N] extends {
              until: Until;
            }
              ? N
              : never;
          }[keyof Said<Lines[K]>];
}[keyof Lines] &
  string;
export type SlackStandingRule = Exclude<Until, "redrawn">;

/**
 * What a line is to its readers. `turn`: the work goes on only once a person
 * acts. `going`: it holds for a while, and goes with that. `own`: for one
 * person, on what they just did. `log`: everything else.
 */
export type SlackNoticeKind = "turn" | "going" | "own" | "log";

export type SlackNoticeShown = {
  kind: SlackNoticeKind;
  sign: SlackNoticeSign;
  to: "everyone" | "one" | "dm";
  look: "message" | "grey";
  /** `result`: it says how it was settled, and its buttons go. */
  later: "result" | "gone" | "stays";
  /** What everyone in the thread is told where one person is told this. */
  everyone: SlackNoticeMessage | null;
};

type Entry = SlackNoticeShown & {
  until: SlackStandingRule | null;
  emptied: Emptied;
  /** The thread may read it where Slack does not show it to its person. */
  falls: boolean;
  /** What it asks is done in its session on the web. */
  opensSession: boolean;
  said: LineSaid | { of: Readonly<Record<string, LineSaid>> } | null;
};

const KIND = {
  ask: "turn",
  result: "log",
  anchor: "log",
  answer: "own",
  going: "going",
} as const satisfies Record<Exclude<LineForm, "letter">, SlackNoticeKind>;
const LATER = {
  turn: "result",
  going: "gone",
  own: "gone",
  log: "stays",
} as const;

type OneSaid = {
  sign?: SlackNoticeSign;
  emptied?: Emptied;
  everyone?: string;
  until?: Until;
  link?: NoticeText;
  act?: unknown;
};
type Named = { of: Readonly<Record<string, LineSaid>>; until?: Until };

function entryOf(
  line: Exclude<LineDefinition, { form: "letter" }>,
  words: LineSaid | Named,
  form: Exclude<LineForm, "letter">,
  became: boolean,
): Entry {
  // Cases of one name share how it stands; only their words differ.
  const own: OneSaid = "of" in words ? firstOf(words.of) : words;
  const held =
    (words as OneSaid).until ??
    own.until ??
    (became && line.form !== "anchor" ? undefined : lineUntil(line));
  const until = held === undefined || held === "redrawn" ? null : held;
  const goes = "goes" in line && line.goes === true;
  const redrawn = held === "redrawn";
  const kind =
    redrawn || became
      ? until === null
        ? line.to === "one"
          ? "own"
          : "log"
        : "going"
      : form === "anchor" && until !== null
        ? "going"
        : form === "result" && goes
          ? "going"
          : KIND[form];
  const to =
    line.to === "one" || line.to === "dm" ? line.to : ("everyone" as const);
  return {
    kind,
    sign: own.sign ?? line.sign,
    to,
    look: to === "dm" ? "message" : redrawn ? "grey" : LINE_LOOK[form],
    later: goes
      ? "gone"
      : until !== null && form !== "going"
        ? "result"
        : LATER[kind],
    everyone: (own.everyone as SlackNoticeMessage | undefined) ?? null,
    until,
    emptied: own.emptied ?? ("emptied" in line ? line.emptied : "gone"),
    falls: to === "everyone" || ("unseen" in line && line.unseen === "thread"),
    opensSession:
      !became &&
      line.on.startsWith("session.") &&
      (own.act ?? ("act" in line ? line.act : undefined)) === "open",
    said: words,
  };
}

const lineUntil = (line: LineDefinition) =>
  "until" in line ? line.until : undefined;

function firstOf(cases: Readonly<Record<string, LineSaid>>): OneSaid {
  const [first] = Object.values(cases);
  if (first === undefined) throw new Error("a line has to say something");
  return first;
}

function entries(): Map<string, Entry> {
  const all = new Map<string, Entry>();
  const put = (name: string, entry: Entry) => {
    if (all.has(name)) throw new Error(`two lines are named ${name}`);
    all.set(name, entry);
  };
  for (const line of Object.values(SLACK_LINES) as LineDefinition[]) {
    if (line.form === "letter") {
      for (const [name, said] of Object.entries(line.says)) {
        const until = (said.until as SlackStandingRule | undefined) ?? null;
        put(name, {
          kind: said.form === "ask" ? "turn" : "log",
          sign: said.sign,
          to: "dm",
          look: "message",
          later: until === null ? "stays" : "result",
          everyone: null,
          until,
          emptied: said.emptied,
          falls: false,
          opensSession: false,
          said: null,
        });
      }
      continue;
    }
    for (const [name, words] of Object.entries(line.says)) {
      put(name, entryOf(line, words, line.form, false));
    }
    if (!("becomes" in line)) continue;
    for (const [name, words] of Object.entries(line.becomes ?? {})) {
      put(
        name,
        entryOf(line, words, line.to === "one" ? "answer" : "result", true),
      );
    }
  }
  for (const [name, old] of Object.entries(RETIRED_LINES)) {
    const to = old.kind === "own" ? "one" : "everyone";
    put(name, {
      kind: old.kind,
      sign: old.sign,
      to,
      look: old.kind === "turn" ? "message" : "grey",
      later: LATER[old.kind],
      everyone: null,
      until: "until" in old ? old.until : null,
      emptied: old.emptied,
      falls: to === "everyone",
      opensSession: false,
      said: null,
    });
  }
  return all;
}
const ENTRIES = entries();

const entryNamed = (name: SlackNoticeName): Entry => {
  const entry = ENTRIES.get(name);
  if (entry === undefined) throw new Error(`no line is named ${name}`);
  return entry;
};

/** Every name a post may be stored under, those of earlier versions too. */
export const SLACK_NOTICE_NAMES = [
  ...ENTRIES.keys(),
] as readonly SlackNoticeName[];

export const isSlackNoticeName = (name: string): name is SlackNoticeName =>
  ENTRIES.has(name);

export const SLACK_STANDING_NAMES = SLACK_NOTICE_NAMES.filter(
  (name) => entryNamed(name).until !== null,
) as readonly SlackStandingName[];

export const slackNoticeShown = (name: SlackNoticeName): SlackNoticeShown =>
  entryNamed(name);

/** When it comes down or is marked; null for one that stays as it is. */
export const slackNoticeUntil = (name: SlackNoticeName) =>
  entryNamed(name).until;

/** What is left of it once its session is emptied. */
export const slackNoticeLeft = (name: SlackNoticeName): Emptied =>
  entryNamed(name).emptied;

/** Whether the thread may read it where Slack does not show it to its person. */
export const slackNoticeMayFallToThread = (name: SlackNoticeName): boolean =>
  entryNamed(name).falls;

/** Whether its post ends in the link to its session. */
export const slackNoticeOpensSession = (name: SlackNoticeName): boolean =>
  entryNamed(name).opensSession;

/** A name that has words here; those of a letter are in `NOTICES`. */
export type SlackWordedName = keyof Words & string;
/** The case to say, asked for only where the name has cases. */
export type SlackSaidOf<N extends SlackWordedName> = [
  SlackLineCase<N>,
] extends [never]
  ? []
  : [of: SlackLineCase<N>];

function saidOf(name: string, of: string | undefined): LineSaid {
  const { said } = entryNamed(name as SlackNoticeName);
  if (said === null) throw new Error(`${name} has no words of its own`);
  if (!("of" in said)) return said;
  const one = said.of[of ?? ""];
  if (one === undefined) throw new Error(`${name} has no case ${of}`);
  return one;
}

/** A line's words in every language, before anything is filled in. */
export const slackLineWords = <N extends SlackWordedName>(
  name: N,
  ...of: SlackSaidOf<N>
): NoticeText => lineText(saidOf(name, of[0]));

/** The same a sentence at a time, for a card that sets them apart. */
export const slackLineSentences = <N extends SlackWordedName>(
  name: N,
  ...of: SlackSaidOf<N>
): NoticeText[] => lineSentences(saidOf(name, of[0]));

/** The line that is its link, its `[bracketed]` words still in brackets; null for one with none. */
export function slackLineLink(
  name: SlackNoticeName,
  of?: string,
): NoticeText | null {
  const { said } = entryNamed(name);
  if (said === null) return null;
  const one = "of" in said && of === undefined ? firstOf(said.of) : said;
  return ("of" in one ? saidOf(name, of) : one).link ?? null;
}

/** `[bracketed]` words as the link they are; as plain words where there is none. */
export const linkedWords = (text: string, url: string | null): string =>
  text.replace(/\[([^\]]+)\]/g, (_, words: string) =>
    url === null ? words : `<${url}|${words}>`,
  );

/** What the name may say, one for each of its cases; none for an old name. */
export function slackLineWordings(name: SlackNoticeName): NoticeText[] {
  const { said } = entryNamed(name);
  if (said === null) return [];
  return ("of" in said ? Object.values(said.of) : [said]).map(lineText);
}

/** The names with one wording, which need no case to be said. */
export const SLACK_MESSAGE_NAMES = SLACK_NOTICE_NAMES.filter((name) => {
  const { said } = entryNamed(name);
  return said !== null && !("of" in said);
}) as readonly SlackNoticeMessage[];

/** The words given for each `{slot}`, in one pass: what is filled in is never read for another. */
export const filledIn = (
  text: string,
  values: Readonly<Record<string, string | number>>,
): string =>
  text.replace(/\{(\w+)\}/g, (slot, name: string) =>
    Object.hasOwn(values, name) ? String(values[name]) : slot,
  );

/** A line in one language with its values in. */
export const slackLineText = <N extends SlackWordedName>(
  locale: UserLocale,
  name: N,
  values: Readonly<Record<string, string | number>>,
  ...of: SlackSaidOf<N>
): string => filledIn(slackLineWords(name, ...of)[locale], values);
