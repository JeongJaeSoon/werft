import type { UserLocale } from "../access-control/auth.ts";
import { ACCOUNT_NOTICES } from "./account.ts";
import { AGENT_NOTICES } from "./agent.ts";
import { COMPANY_NOTICES } from "./company.ts";
import { CONVERSATION_NOTICES } from "./conversation.ts";
import type {
  AnyNoticeDefinition,
  ListedNoticeView,
  NoticeTo,
} from "./definition.ts";
import {
  type DrawnNotice,
  type DrawnNoticeRow,
  drawNoticeRow,
  drawNoticeView,
} from "./draw.ts";
import { PEOPLE_NOTICES } from "./people.ts";
import { WORK_NOTICES } from "./work.ts";
import { WORKSPACE_NOTICES } from "./workspace.ts";

export type * from "./definition.ts";
export {
  type DrawnNotice,
  type DrawnNoticeRow,
  type NoticePart,
  noticeText,
} from "./draw.ts";

/** How a session ended, for the console to draw with no other notice's words. */
export const drawEndedSession = (
  facts: Parameters<typeof WORK_NOTICES.session_ended.view>[0],
  locale: UserLocale,
): DrawnNotice =>
  drawNoticeView(WORK_NOTICES.session_ended.view(facts), locale);

/**
 * Every notice Werft sends one person: what it says, to whom, under which
 * name it went before and where it is shown. Slack, the console's inbox, the
 * line above its screens and the documentation all read it here.
 */
export const NOTICES = {
  ...CONVERSATION_NOTICES,
  ...PEOPLE_NOTICES,
  ...COMPANY_NOTICES,
  ...ACCOUNT_NOTICES,
  ...WORKSPACE_NOTICES,
  ...WORK_NOTICES,
  ...AGENT_NOTICES,
} as const;

export type NoticeKind = keyof typeof NOTICES;
export type NoticeFacts<K extends NoticeKind> = Parameters<
  (typeof NOTICES)[K]["view"]
>[0];
/** One notice: its kind, and all it says beyond its fixed words. */
export type Notice = {
  [K in NoticeKind]: { kind: K; facts: NoticeFacts<K> };
}[NoticeKind];

/** The notices the inbox's own tab lists. */
export type ListedNoticeKind = {
  [K in NoticeKind]: (typeof NOTICES)[K] extends { web: "tab" } ? K : never;
}[NoticeKind];
export type ListedNotice = Extract<Notice, { kind: ListedNoticeKind }>;

const definitionOf = (kind: NoticeKind): AnyNoticeDefinition => NOTICES[kind];

export const LISTED_NOTICE_KINDS = (
  Object.keys(NOTICES) as NoticeKind[]
).filter((kind) => definitionOf(kind).web === "tab") as ListedNoticeKind[];

/** What the reader of this one has to be. */
export function noticeTo({ kind, facts }: Notice): NoticeTo {
  const { to } = definitionOf(kind);
  return typeof to === "function" ? to(facts) : to;
}

/** Whether the line above every screen tells it, and if before the others. */
export function noticeBand(kind: NoticeKind): "first" | "rest" | null {
  const definition = definitionOf(kind);
  if (definition.web !== "tab" || !definition.band) return null;
  return definition.first ? "first" : "rest";
}

export const drawNotice = (
  { kind, facts }: Notice,
  locale: UserLocale,
): DrawnNotice => drawNoticeView(definitionOf(kind).view(facts), locale);

export function drawListedNotice(
  { kind, facts }: ListedNotice,
  locale: UserLocale,
): DrawnNotice & { row: DrawnNoticeRow } {
  const view = definitionOf(kind).view(facts) as ListedNoticeView;
  return { ...drawNoticeView(view, locale), row: drawNoticeRow(view, locale) };
}

/** What a place calls the id of the conversation a notice is about. */
export const NOTICE_REF: Readonly<Record<UserLocale, string>> = {
  ko: "세션 ID",
  en: "Session ID",
  ja: "セッション ID",
};
/** What is put beside the name of who can no longer sign in. */
export const NOTICE_PERSON_OFF: Readonly<Record<UserLocale, string>> = {
  ko: "비활성화됨",
  en: "disabled",
  ja: "無効",
};
