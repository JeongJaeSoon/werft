import type { UserLocale } from "../access-control/auth.ts";

/** A text in every language; one left out does not compile. */
export type NoticeText = Readonly<Record<UserLocale, string>>;
export const say = (ko: string, en: string, ja: string): NoticeText => ({
  ko,
  en,
  ja,
});
/** What somebody typed, the same in every language. */
export const typed = (text: string): NoticeText => say(text, text, text);

/**
 * A person as a fact. Stored by their id alone; what they are called now is
 * filled in as the notice is sent or opened. A null `user` is one an earlier
 * release knew by name only.
 */
export type NoticePerson = {
  user: string | null;
  name?: string;
  /** They can no longer sign in here. */
  off?: boolean;
};

/**
 * A member's email as a fact. Stored by the member's id alone; the address is
 * filled in as the notice is sent or opened.
 */
export type NoticeAddress = { holder: string; mail?: string };

/** An agent as a fact. A null `name`: the reader may not see it. */
export type NoticeAgent = { agent: string; name?: string | null };

/**
 * A session as a fact. Its title is filled in only for a notice that may show
 * it, and only for a reader who sees the session then; `opens` likewise.
 */
export type NoticeSession = {
  session: string;
  title?: string | null;
  opens?: boolean;
};

export type NoticeIcon =
  | "ban"
  | "building-2"
  | "clock"
  | "crown"
  | "door-closed"
  | "door-open"
  | "eye-off"
  | "globe"
  | "globe-x"
  | "key-round"
  | "lock-keyhole"
  | "log-in"
  | "package-x"
  | "rectangle-ellipsis"
  | "shield-minus"
  | "trash-2"
  | "undo-2"
  | "unlink"
  | "unplug"
  | "user-round-minus"
  | "user-round-plus"
  | "user-round-x";

/** `{at}` in `said` is where the time goes; without it the time stands alone. */
export type NoticeTime = { at: string; day?: true; said?: NoticeText };
/** A Slack channel, which Slack alone can name. */
export type NoticeChannel = { channel: string };
export type NoticeValue =
  | NoticeText
  | NoticePerson
  | NoticeAgent
  | NoticeTime
  | NoticeChannel;

/** What a list row says of the notice without opening it. */
export type NoticeRow = {
  /** The notice's short name. */
  short: NoticeText;
  /** Null where nobody is named. */
  who: NoticePerson | NoticeAgent | NoticeText | null;
  fact: NoticeValue;
  /** What is left to do, while the server knows that it is not done. */
  todo?: NoticeText;
};

export type NoticeView = {
  /**
   * Who did what, in the notice's own words. What anybody typed is never part
   * of them: `{x}` stands for it, and it is given in `named`.
   */
  title: NoticeText;
  named?: Readonly<Record<string, NoticePerson | NoticeAgent | NoticeText>>;
  /** Never says again what the title said. */
  lines: readonly (readonly [label: NoticeText, value: NoticeValue])[];
  /** What to do, or what the lines cannot say. */
  note?: NoticeText;
  /**
   * Further cases told in the same message, each under its own title and, where
   * it has one, with the way into its own page.
   */
  more?: readonly {
    title: NoticeText;
    note: NoticeText;
    open?: { label: NoticeText; path: string };
  }[];
  /** Places outside the console where its reader can see for themselves. */
  links?: readonly { label: NoticeText; url: string }[];
  /** Where it opens; null for nowhere, which has to be said. */
  open: { label: NoticeText; path: string } | null;
  /** The start of the id of the conversation it is about, for small print. */
  ref?: string;
};
export type ListedNoticeView = NoticeView & {
  icon: NoticeIcon;
  row: NoticeRow;
};

/**
 * What the reader has to be as it is sent, edited or opened: `self`, whom it
 * is about; `approver`, who may approve one of the apps it counts;
 * `agent_manager`, a manager of the agent it is about.
 */
export type NoticeTo =
  | "self"
  | "owner"
  | "primary_owner"
  | "approver"
  | "agent_manager";

type Base<Facts> = {
  to: NoticeTo | ((facts: Facts) => NoticeTo);
  /** Whose app sends the direct message: the workspace's own, or the agent's. */
  app: "werft" | "agent";
  /** Every name it had before, in the order it had them. */
  old: readonly string[];
  /** What the documentation calls it. */
  about: NoticeText;
};

/**
 * One notice, from which every place draws it. `web`: `tab`, a row of the
 * inbox's notices; `inbox`, already a row of another inbox tab; `none`, a
 * message in Slack alone.
 */
export type NoticeDefinition<Facts> = Base<Facts> &
  (
    | {
        web: "tab";
        /** It is told in the line above every screen, too, or while this says so. */
        band?: true | ((facts: Facts) => boolean);
        /** About the reader's own account: before the others in that line. */
        first?: true;
        view(facts: Facts): ListedNoticeView;
      }
    | { web: "inbox" | "none"; view(facts: Facts): NoticeView }
  );

// biome-ignore lint/suspicious/noExplicitAny: the facts are the definition's own, read back through `NoticeFacts`.
export type AnyNoticeDefinition = NoticeDefinition<any>;

/** Keeps what a definition is exactly, while its facts are checked. */
export const notice =
  <Facts>() =>
  <const D extends NoticeDefinition<Facts>>(definition: D): D =>
    definition;
