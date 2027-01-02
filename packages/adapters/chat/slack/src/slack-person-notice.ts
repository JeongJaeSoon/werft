import { DEFAULT_USER_LOCALE, type UserLocale } from "@werft-ai/contracts";
import {
  drawNotice,
  NOTICE_PERSON_OFF,
  NOTICE_REF,
  type Notice,
  type NoticePart,
  noticeText,
  noticeWhy,
} from "@werft-ai/contracts/notices";
import type { SurfaceOutboxBody } from "@werft-ai/platform";
import { withDockerActions } from "./slack-docker-block.ts";
import { isSafeLink } from "./slack-presentation.ts";
import { slackDate } from "./slack-prompt-expiry.ts";
import { escapeMrkdwn, mention, plain } from "./slack-prompts.ts";

/** What a post needs besides the notice. */
export type SlackNoticeAbout = {
  locale: UserLocale;
  workspaceName: string | null;
  /** The Slack account of each person it names, by their id here. */
  accounts: Readonly<Record<string, string>>;
  /** The console; null where it has no address, and no link then. */
  consoleOrigin: string | null;
  /** Whom its reader is told as, where the notice itself does not say. */
  as?: SurfaceOutboxBody["approver_as"];
  /** A last pass over each piece of text. */
  guard?: ((text: string) => string) | undefined;
};

type Style = { style?: { bold: true } };
const BOLD: Style = { style: { bold: true } };

const same = (said: string) => said;
const text = (said: string, style: Style = {}) => ({
  type: "text",
  text: said,
  ...style,
});
const section = (...elements: unknown[]) => ({
  type: "rich_text_section",
  elements,
});

/** The account to mention a person by; none for who can no longer sign in. */
const accountOf = (
  { user, off }: Extract<NoticePart, { person: unknown }>["person"],
  { accounts }: SlackNoticeAbout,
) => (user === null || off ? undefined : accounts[user]);

function element(part: NoticePart, about: SlackNoticeAbout, bold: boolean) {
  const style = bold ? BOLD : {};
  const { guard = same } = about;
  if ("text" in part) return text(guard(part.text), style);
  if ("channel" in part) return { type: "channel", channel_id: part.channel };
  if ("at" in part) {
    return {
      type: "date",
      timestamp: Math.floor(Date.parse(part.at) / 1000),
      format: "{date_short_pretty} {time}",
      fallback: part.at,
    };
  }
  const { person } = part;
  const account = accountOf(person, about);
  if (account !== undefined) {
    return { type: "user", user_id: account, ...style };
  }
  const name = guard(person.name);
  return text(
    person.off && !bold ? `${name} (${NOTICE_PERSON_OFF[about.locale]})` : name,
    style,
  );
}

/** As mrkdwn, for notifications and screen readers. */
const mrkdwn = (about: SlackNoticeAbout) => (part: NoticePart) => {
  const { guard = same } = about;
  if ("text" in part) return escapeMrkdwn(guard(part.text));
  if ("at" in part) return slackDate(part.at);
  if ("channel" in part) return `<#${part.channel}>`;
  const account = accountOf(part.person, about);
  return (
    (account === undefined ? "" : mention(account)) ||
    escapeMrkdwn(guard(part.person.name))
  );
};

/** The body of a row as it is sent or drawn again: its notice opens the console. */
export const withNoticeOrigin = <
  T extends Pick<SurfaceOutboxBody, "person_notice">,
>(
  body: T,
  consoleOrigin: string | null,
): T =>
  body.person_notice === undefined || consoleOrigin === null
    ? body
    : {
        ...body,
        person_notice: { ...body.person_notice, origin: consoleOrigin },
      };

/** The blocks of an outbox row that is a notice to one person. */
export function slackPersonNoticeRowBlocks(
  body: SurfaceOutboxBody,
  guard: SlackNoticeAbout["guard"],
): unknown[] | undefined {
  const { person_notice: notice, locale } = body;
  if (notice === undefined) return undefined;
  const { blocks } = slackPersonNotice(notice.said, {
    locale: locale ?? DEFAULT_USER_LOCALE,
    workspaceName: notice.workspace ?? null,
    accounts: notice.accounts ?? {},
    consoleOrigin: notice.origin ?? null,
    as: body.approver_as,
    guard,
  });
  return withDockerActions(blocks, body, locale);
}

/**
 * A notice to one person as its direct message. Its blocks are rich text,
 * whose parts Slack never reads as markup, so a name shows as it was typed.
 */
export function slackPersonNotice(
  notice: Notice,
  about: SlackNoticeAbout,
): { text: string; blocks: unknown[] } {
  const drawn = drawNotice(notice, about.locale);
  const { consoleOrigin } = about;
  const all = (parts: readonly NoticePart[], bold: boolean) =>
    parts.map((part) => element(part, about, bold));
  const links = [
    ...drawn.links.filter(({ url }) => isSafeLink(url)),
    ...(drawn.open === null || consoleOrigin === null
      ? []
      : [
          {
            label: drawn.open.label,
            url: new URL(drawn.open.path, consoleOrigin).toString(),
          },
        ]),
  ];
  const groups = [
    [section(...all(drawn.title, true))],
    drawn.lines.map(({ label, value }) =>
      section(text(`${label}  `, BOLD), ...all(value, false)),
    ),
    drawn.note === null ? [] : [section(text(drawn.note))],
    ...drawn.more.map(({ title, note, open }) => [
      section(text(title, BOLD)),
      section(text(note)),
      ...(open === undefined || consoleOrigin === null
        ? []
        : [
            section({
              type: "link",
              url: new URL(open.path, consoleOrigin).toString(),
              text: open.label,
            }),
          ]),
    ]),
    links.map(({ label, url }) => section({ type: "link", url, text: label })),
  ].filter((group) => group.length > 0);
  const foot = [
    noticeWhy(notice, about.locale, about.as),
    about.workspaceName,
    consoleOrigin && new URL(consoleOrigin).host,
    drawn.ref && `${NOTICE_REF[about.locale]} ${drawn.ref}`,
  ].filter(Boolean);
  return {
    text: noticeText(drawn, mrkdwn(about)),
    blocks: [
      {
        type: "rich_text",
        elements: groups.flatMap((group, index) =>
          index === 0 ? group : [section(text("\n")), ...group],
        ),
      },
      { type: "context", elements: [plain(foot.join(" · "))] },
    ],
  };
}
