import type { NoticeText } from "./definition.ts";
import type { EmptiedLine } from "./emptied.ts";
import type { NoticeEvent } from "./events.ts";
import type { NoticeKind } from "./index.ts";

/** The signs a line opens with, and the one thing each says. */
export const SLACK_NOTICE_SIGNS = {
  your_turn: "👉",
  waiting: "⏳",
  done: "✅",
  not_done: "🚫",
  stopped: "🛑",
  note: "ℹ️",
  /** It was done, but what came of it did not get where it should. */
  not_passed_on: "⚠️",
  not_started: "➖",
  failed: "❌",
} as const;
export type SlackNoticeSign = keyof typeof SLACK_NOTICE_SIGNS;

/**
 * The form of a line: what it is to who reads it, and so which slots it has to
 * fill. `ask`: work goes on once a person acts. `result`: something is done,
 * or is not. `anchor`: a thread's first line, or where it goes on. `answer`:
 * to one person, on what they just did. `letter`: a direct message, whose
 * words are in `NOTICES`. `going`: the two that tell of work under way
 * (`UNDER_WAY`).
 */
export type LineForm =
  | "ask"
  | "result"
  | "anchor"
  | "answer"
  | "letter"
  | "going";

/** How each form looks. A message is for who has to act; the rest is grey. */
export const LINE_LOOK = {
  ask: "message",
  result: "grey",
  anchor: "grey",
  answer: "grey",
  letter: "message",
  going: "grey",
} as const satisfies Record<LineForm, "message" | "grey">;

/**
 * Lines on work under way that may still be posted, and why the emoji on the
 * message or the progress message does not say them. No third one.
 */
export const UNDER_WAY = {
  late: "Two minutes with nothing to read look like no answer at all; it goes once the answer comes.",
  "wait.armed":
    "It outlives the turn it was made in, so no progress message is left to say it, and it holds [Turn off].",
} as const;

/** What is said without its reason, and why the reason is left out. */
export type Untold = {
  said: NoticeText;
  /** `withheld`: not for all who read it. `unknown`: the code cannot tell. */
  why: "withheld" | "unknown";
  because: string;
};
export type Why = NoticeText | Untold;

/** What a person does to answer an ask. */
export type Act =
  /** Buttons on this very post; each changes the request it belongs to. */
  | "button"
  /** The request this post points at. */
  | "request"
  /** Words written in this thread. */
  | "write"
  /** A page of the console, linked from the post. */
  | "open"
  /** Something only somebody else can do. */
  | { by: "owner" | "agent_manager" | "operator" };

/**
 * When a line comes down or says how its thing came out. The rules themselves
 * read the database (`STANDING_RULES` in `@werft-ai/platform`).
 */
export type Until =
  | "cut_turn_goes_on"
  | "work_goes_on"
  | "session_goes_on"
  | "session_over"
  | "request_settled"
  | "turn_answered"
  | "account_settled"
  | "account_asked_over"
  | "address_settled"
  | "mention_over"
  | "start_over"
  | "saved"
  | "saved_or_over"
  | "wait_over"
  | "held_wait_goes_on"
  | "run_over"
  | "run_continued"
  | "routine_on"
  | "reminder_over"
  | "listening_changed"
  | "guest_pause_over"
  | "channel_unshared"
  | "docker_settled"
  | "cleanup_over"
  | "handed_work_over"
  | "returns_told"
  | "wrapped_up"
  | "retry_goes_on"
  /** A card, drawn again from its own row and by no rule. */
  | "redrawn";

/** What is left of a line once its session is emptied. */
export type Emptied = "gone" | "own" | EmptiedLine;

/** What one case of a definition says in its own way. */
type Own = {
  sign?: SlackNoticeSign;
  emptied?: Emptied;
  /** What everyone in the thread is told where one person is told this. */
  everyone?: string;
  /** How long after its event it is said, in milliseconds. */
  after?: number;
  /**
   * Its last line, whose `[bracketed]` words open the post's link. The line
   * goes where the console has no address.
   */
  link?: NoticeText;
  /** Each sentence is on a line of its own. */
  apart?: true;
};

// Each slot is a whole sentence; the post is the slots in this order.
export type AskSaid = Own & {
  /** What stands still, or what is asked. */
  decide: Why;
  /** What follows; `on_button` where the button's own words say it. */
  effect: NoticeText | "on_button";
  act?: Act;
  until?: Until;
};
export type ResultSaid = Own & { until?: Until } & (
    | { done: NoticeText; next?: NoticeText }
    | {
        reason: Why;
        /** `none`: there is nothing to do. `waits`: it goes on by itself. */
        next: NoticeText | "none" | "waits";
      }
  );
export type AnchorSaid = Own & {
  what: NoticeText;
  /** `link`: the post links it beside its words. */
  where: NoticeText | "here" | "link";
};
export type AnswerSaid = Own &
  (
    | { done: NoticeText; next?: NoticeText }
    | { reason: Why; next?: NoticeText }
  );
export type GoingSaid = Own & {
  doing: NoticeText;
  lasts: NoticeText;
  until?: Until;
};
export type LetterSaid = Own & {
  form: "ask" | "result";
  sign: SlackNoticeSign;
  emptied: Emptied;
  until?: Until;
};

/** One name's words, or those of each case its caller tells apart. */
type Cases<S> = Readonly<
  Record<string, S | { until?: Until; of: Readonly<Record<string, S>> }>
>;

type Base<S> = {
  /** Which event it is told at; what the event is decides which forms may. */
  on: NoticeEvent;
  sign: SlackNoticeSign;
  /**
   * What it says, by the name its posts are stored under. A name is never
   * taken out while a post of it may be up: it goes to `RETIRED_LINES`.
   */
  says: Cases<S>;
};

export type AskDefinition = Base<AskSaid> & {
  /** Who reads it; `one` where nobody else could act on it. */
  to: "thread" | "one";
  act: Act;
  until: Until;
  emptied: Emptied;
  /** What its post turns into once it is answered, by the name it then has. */
  becomes?: Cases<ResultSaid | AnswerSaid>;
  /** It goes once it is answered, and says nothing of how. */
  goes?: true;
};
export type ResultDefinition = Base<ResultSaid> & {
  /** `answer`: a grey line under the agent's own answer, and no post. */
  to: "thread" | "answer" | "dm";
  emptied: Emptied;
  until?: Until;
  /** The definition one person is told beside it, of the same event. */
  beside?: string;
  /** What it says holds only for a while: it goes once that is over. */
  goes?: true;
};
export type AnchorDefinition = Base<AnchorSaid> & {
  to: "thread";
  emptied: Emptied;
  until?: Until;
  becomes?: Cases<ResultSaid>;
};
export type AnswerDefinition = Base<AnswerSaid> & {
  to: "one";
  /** Said in the thread when Slack will not show it to its person alone. */
  unseen?: "thread";
};
export type GoingDefinition = Base<GoingSaid> & {
  to: "thread";
  until: Until;
};
export type LetterDefinition = {
  on: NoticeEvent;
  to: "dm";
  /** The notice of `NOTICES` that has its words, reader and link. */
  notice: NoticeKind;
  says: Readonly<Record<string, LetterSaid>>;
};

export type LineDefinition =
  | ({ form: "ask" } & AskDefinition)
  | ({ form: "result" } & ResultDefinition)
  | ({ form: "anchor" } & AnchorDefinition)
  | ({ form: "answer" } & AnswerDefinition)
  | ({ form: "letter" } & LetterDefinition)
  | ({ form: "going" } & GoingDefinition);

// One function a form, so a definition that leaves a slot out does not
// compile, and nothing but the form says who reads it and how it looks.
export const ask = <const D extends AskDefinition>(definition: D) =>
  ({ form: "ask", ...definition }) as const;
export const result = <const D extends ResultDefinition>(definition: D) =>
  ({ form: "result", ...definition }) as const;
export const anchor = <const D extends AnchorDefinition>(definition: D) =>
  ({ form: "anchor", ...definition }) as const;
export const answer = <const D extends AnswerDefinition>(definition: D) =>
  ({ form: "answer", ...definition }) as const;
export const letter = <const D extends LetterDefinition>(definition: D) =>
  ({ form: "letter", ...definition }) as const;
export const going = <const D extends GoingDefinition>(definition: D) =>
  ({ form: "going", ...definition }) as const;

export const withheld = (said: NoticeText, because: string): Untold => ({
  said,
  why: "withheld",
  because,
});
export const unknown = (said: NoticeText, because: string): Untold => ({
  said,
  why: "unknown",
  because,
});

export type LineSaid =
  | AskSaid
  | ResultSaid
  | AnchorSaid
  | AnswerSaid
  | GoingSaid;

const whyText = (why: Why): NoticeText => ("said" in why ? why.said : why);

/** The sentences of a line, in the order they are read. */
export function lineSentences(said: LineSaid): NoticeText[] {
  const slots: (NoticeText | string | undefined)[] =
    "decide" in said
      ? [whyText(said.decide), said.effect]
      : "what" in said
        ? [said.what, said.where]
        : "doing" in said
          ? [said.doing, said.lasts]
          : "done" in said
            ? [said.done, said.next]
            : [whyText(said.reason), said.next];
  return slots.filter((slot) => typeof slot === "object");
}

/** The whole line in every language, but for the line that is its link. */
export function lineText(said: LineSaid): NoticeText {
  const sentences = lineSentences(said);
  const joined = (locale: keyof NoticeText, between: string) =>
    sentences
      .map((sentence) => sentence[locale])
      .join(said.apart ? "\n" : between);
  return { ko: joined("ko", " "), en: joined("en", " "), ja: joined("ja", "") };
}
