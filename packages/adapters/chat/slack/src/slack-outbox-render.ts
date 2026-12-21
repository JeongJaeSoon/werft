import {
  DEFAULT_USER_LOCALE,
  type RoutineRunOutcome,
  SLACK_NOTICE_MESSAGES,
  type SlackNoticeMessage,
  type UserLocale,
} from "@werft-ai/contracts";
import type {
  SurfaceAiLabel,
  SurfaceOutboxClaim,
  SurfaceOutboxEntry,
  SurfaceOutboxPostedAs,
  SurfaceUnpostedInstruction,
} from "@werft-ai/platform";
import {
  SURFACE_OUTBOX_KIND_TABLE,
  surfaceOutboxLook,
} from "@werft-ai/platform";
import { slackAiLabelBlock, slackAiLabelMrkdwn } from "./slack-ai-label.ts";
import { markdownToSlackMrkdwn, markdownToSlackParts } from "./slack-mrkdwn.ts";
import {
  escapeSlackControls,
  isSafeLink,
  mapCodeAndText,
} from "./slack-presentation.ts";
import { slackRoutineRunBlocks } from "./slack-routine-notice.ts";
import { slackContextLine, slackTextSections } from "./slack-sections.ts";
import { slackTaskProposalMessage } from "./slack-task-proposal.ts";

/** chat.postMessage truncates `text` past this many characters. */
export const SLACK_TEXT_MAX = 40_000;

/**
 * The most of a row's text the guard reads: more than the 50 sections of
 * 3,000 characters a post's blocks can show, so whatever goes out whole now
 * is read whole, while a longer text costs the guard no more.
 */
export const SLACK_GUARD_TEXT_MAX = SLACK_TEXT_MAX * 4;

/** The text cut to what the guard reads, never between a surrogate pair. */
export function slackGuardSource(text: string): string {
  if (text.length <= SLACK_GUARD_TEXT_MAX) return text;
  const last = text.charCodeAt(SLACK_GUARD_TEXT_MAX - 1);
  const pair = last >= 0xd800 && last <= 0xdbff;
  return text.slice(0, SLACK_GUARD_TEXT_MAX - (pair ? 1 : 0));
}

export const SLACK_OUTBOX_MESSAGES: Readonly<
  Record<
    UserLocale,
    Readonly<
      Record<
        | "emptyReply"
        | "uncertain"
        | "link"
        | "web"
        | "api"
        | "afterTurn"
        | "notice",
        string
      >
    >
  >
> = {
  ko: {
    emptyReply: "답변을 마쳤어요. 내용은 웹에서 확인해 주세요",
    uncertain: "답을 보냈는지 확인하지 못했어요. 웹에서 확인해 주세요",
    link: "웹에서 열기",
    web: "웹 콘솔",
    api: "API",
    afterTurn: "배경 작업이 끝나 이어서 알려 드립니다.",
    notice: "ℹ️ Werft 안내 · ",
  },
  ja: {
    emptyReply: "回答が完了しました。内容はWebで確認してください",
    uncertain: "回答を送信できたか確認できませんでした。Webで確認してください",
    link: "Webで開く",
    web: "Webコンソール",
    api: "API",
    afterTurn: "バックグラウンド作業が終わったので、続きをお知らせします。",
    notice: "ℹ️ Werft のお知らせ · ",
  },
  en: {
    emptyReply: "The answer is done. See it on the web",
    uncertain: "We couldn't confirm the answer was sent. Check it on the web",
    link: "Open on the web",
    web: "Web console",
    api: "API",
    afterTurn: "The background work finished; here is what followed.",
    notice: "ℹ️ Werft notice · ",
  },
};

/** Slack cuts a `username` past this many characters. */
const SLACK_USERNAME_MAX = 80;

/**
 * Who an instruction came from, as its `username`; an app that cannot set
 * the name puts it on the text's first line instead.
 */
export function slackInstructionSender(
  channel: SurfaceUnpostedInstruction["channel"],
  senderName: string | null,
  locale: UserLocale,
): string {
  const via = SLACK_OUTBOX_MESSAGES[locale][channel];
  const name = senderName?.replace(/\s+/g, " ").trim();
  if (!name) return via;
  const suffix = ` (${via})`;
  return `${[...name].slice(0, SLACK_USERNAME_MAX - suffix.length).join("")}${suffix}`;
}

/**
 * The name the agent's own row goes out under: "agent [task]" for a task,
 * the agent alone otherwise. A title too long to fit is cut inside its
 * brackets; a name too long for one is cut alone. Null with no name.
 */
export function slackAgentSender(
  postedAs: SurfaceOutboxPostedAs | null | undefined,
): string | null {
  const oneLine = (value: string | null | undefined) => [
    ...(value?.replace(/\s+/g, " ").trim() ?? ""),
  ];
  const name = oneLine(postedAs?.agentName);
  if (name.length === 0) return null;
  const title = oneLine(postedAs?.taskTitle);
  // " [" and "]" around the title, and "…" when it is cut.
  const room = SLACK_USERNAME_MAX - name.length - 3;
  // A cut title needs room for one character and its "…".
  if (title.length === 0 || (title.length > room && room < 2)) {
    return name.slice(0, SLACK_USERNAME_MAX).join("");
  }
  const shown =
    title.length <= room ? title : [...title.slice(0, room - 1), "…"];
  return `${name.join("")} [${shown.join("")}]`;
}

/**
 * What goes to Slack: the body's Markdown as mrkdwn with every control
 * escaped, cut to fit with its link kept whole after it.
 */
function outboxLink(body: SurfaceOutboxEntry["body"]): string {
  return body.link_url !== undefined && isSafeLink(body.link_url)
    ? `<${body.link_url}|${SLACK_OUTBOX_MESSAGES[body.locale ?? DEFAULT_USER_LOCALE].link}>`
    : "";
}

/** A last pass over the text as Slack will read it, before escaping. */
export type SlackTextGuard = (text: string) => string;

function outboxEscaper(
  body: SurfaceOutboxEntry["body"],
  guard: SlackTextGuard = (text) => text,
) {
  return (value: string) =>
    escapeSlackControls(guard(value), {
      maskedLinks: "expand",
      ...(body.mention_user_ids === undefined
        ? {}
        : { userIds: body.mention_user_ids }),
    });
}

/**
 * The reply as Slack blocks when it holds a table that fits a table block:
 * the text around it in sections, the table, then the link. Null when the
 * reply has no such table or too many blocks; the plain text then carries
 * the table as one line per row.
 */
export function slackReplyBlocks(
  body: SurfaceOutboxEntry["body"],
  guard: SlackTextGuard = (text) => text,
): unknown[] | null {
  const parts = markdownToSlackParts(body.text);
  if (parts === null) return null;
  const escaped = outboxEscaper(body, guard);
  const blocks: unknown[] = [];
  for (const part of parts) {
    if ("table" in part) {
      blocks.push({
        type: "table",
        column_settings: part.table.rows[0]?.map(() => ({ is_wrapped: true })),
        rows: part.table.rows.map((row) =>
          row.map((text) => ({ type: "raw_text", text: guard(text) })),
        ),
      });
      continue;
    }
    // The text after a table opens with the break that closed the table.
    const sections = slackTextSections(escaped(part.text).replace(/^\n+/, ""));
    if (sections === null) return null;
    blocks.push(...sections);
  }
  const link = outboxLink(body);
  if (link !== "") {
    blocks.push({ type: "section", text: { type: "mrkdwn", text: link } });
  }
  return blocks.length <= 50 ? blocks : null;
}

export function slackOutboxText(
  body: SurfaceOutboxEntry["body"],
  guard?: SlackTextGuard,
  // Room kept for what the caller adds after, so the cut never drops it.
  reserve = 0,
): string {
  const link = outboxLink(body) === "" ? "" : `\n\n${outboxLink(body)}`;
  const escaped = outboxEscaper(body, guard);
  // Converted before the cut: the loop below re-escapes pieces of this text.
  const text = escaped(markdownToSlackMrkdwn(body.text));
  const room = SLACK_TEXT_MAX - link.length - 1 - reserve;
  if (text.length <= room + 1) return text + link;
  let piece = text;
  let cut = room;
  while (piece.length > room) {
    // Not inside an escape such as `&lt;`, nor between a surrogate pair.
    const amp = text.lastIndexOf("&", cut);
    if (amp !== -1 && amp > cut - 6 && !text.slice(amp, cut).includes(";")) {
      cut = amp;
    }
    const code = text.charCodeAt(cut - 1);
    if (code >= 0xd800 && code <= 0xdbff) cut -= 1;
    // A cut can open a code fence whose close fell away, and Slack shows an
    // unclosed fence as plain text: what it held must be escaped too.
    piece = escaped(text.slice(0, cut));
    cut -= piece.length - room;
  }
  return `${piece}…${link}`;
}

export function sessionUrl(consoleOrigin: string | null, sessionId: string) {
  return consoleOrigin === null
    ? undefined
    : new URL(`/sessions/${sessionId}`, consoleOrigin).toString();
}

export function routineUrl(
  consoleOrigin: string,
  agentId: string,
  routineId: string,
) {
  return new URL(
    `/agents/${agentId}/routines/${routineId}`,
    consoleOrigin,
  ).toString();
}

/**
 * The line a row ends with. `read` is what the store read for it, absent
 * while the agent's rollout is not `on`; a conversation's answer, which only
 * exists under `on`, always has one and carries its own name.
 */
export function slackOutboxAiLabel(
  claim: Pick<SurfaceOutboxClaim, "kind" | "body">,
  read?: SurfaceAiLabel,
): SurfaceAiLabel | undefined {
  if (slackNoticeLook(claim)) return undefined;
  if (claim.kind === "conversation_reply") {
    return { requestedBy: claim.body.requested_by ?? null };
  }
  return SURFACE_OUTBOX_KIND_TABLE[claim.kind].aiLabelled ? read : undefined;
}

/**
 * Shown as Werft's own grey line: a notice look with no card of its own, whose
 * buttons a context block could not hold.
 */
function slackNoticeLook(claim: Pick<SurfaceOutboxClaim, "kind" | "body">) {
  return (
    claim.body.blocks === undefined && surfaceOutboxLook(claim) === "notice"
  );
}

/**
 * Escaped mrkdwn Werft says, as its grey line under the notice prefix; the
 * guard reads the line again, as the render joined it. Null past one line.
 */
export function slackWerftNoticeLine(
  mrkdwn: string,
  locale: UserLocale | undefined,
  guard: SlackTextGuard = (text) => text,
): unknown | null {
  const prefix = SLACK_OUTBOX_MESSAGES[locale ?? DEFAULT_USER_LOCALE].notice;
  return slackContextLine(guard(`${prefix}${mrkdwn}`));
}

/**
 * A line Werft tells one person straight, not through the outbox, shown as
 * the outbox shows a notice: the grey line, its text the notification.
 */
export function slackWerftNoticeEphemeral(
  body: SurfaceOutboxEntry["body"],
  channelId: string,
): { text: string; blocks?: unknown[] } {
  const { guard } = slackOutboxGuard({ kind: "notice", channelId });
  const text = slackOutboxText(body, guard);
  const line = slackWerftNoticeLine(text, body.locale, guard);
  return line === null ? { text } : { text, blocks: [line] };
}

const ROUTINE_RUN_LINES = {
  ended: "routineRunEnded",
  stopped: "routineRunStopped",
  failed: "routineRunFailed",
  skipped: "routineRunSkipped",
} as const satisfies Record<RoutineRunOutcome, SlackNoticeMessage>;

/**
 * A run's first line as it reads once the run is over: how it came out where
 * [Pause] was. Null for words too long for blocks, which went up without it.
 */
export function slackRoutineRunOver(input: {
  channelId: string;
  body: Pick<SurfaceOutboxEntry["body"], "text" | "locale">;
  outcome: RoutineRunOutcome;
}): { text: string; blocks: unknown[] } | null {
  const locale = input.body.locale ?? DEFAULT_USER_LOCALE;
  const { guard } = slackOutboxGuard({
    kind: "routine_notice",
    channelId: input.channelId,
  });
  const text = slackOutboxText(input.body, guard);
  const line = slackWerftNoticeLine(text, locale, guard);
  const said = line === null ? slackTextSections(text) : [line];
  if (said === null) return null;
  const outcome = slackContextLine(
    SLACK_NOTICE_MESSAGES[locale][ROUTINE_RUN_LINES[input.outcome]],
  );
  return { text, blocks: [...said, outcome] };
}

/** The blocks with the AI line last; as they are without one. */
export function withSlackAiLabel(
  blocks: unknown[],
  locale: UserLocale | undefined,
  label: SurfaceAiLabel | undefined,
): unknown[] {
  return label === undefined
    ? blocks
    : [...blocks, slackAiLabelBlock(locale, label.requestedBy ?? undefined)];
}

/** The line as a post's text takes it after its own words; "" without one. */
export function slackAiLabelSuffix(
  locale: UserLocale | undefined,
  label: SurfaceAiLabel | undefined,
): string {
  return label === undefined ? "" : `\n\n${slackAiLabelMrkdwn(locale)}`;
}

export function slackOutboxPresentation(
  claim: Pick<SurfaceOutboxClaim, "kind" | "body">,
  guard?: SlackTextGuard,
  label?: SurfaceAiLabel,
):
  | {
      kind: "instruction";
      sender: NonNullable<SurfaceOutboxEntry["body"]["sender"]>;
    }
  | { kind: "blocks"; blocks: unknown[]; fallback: boolean }
  | { kind: "text" } {
  const sender = claim.body.sender;
  if (
    (claim.kind === "instruction" || claim.kind === "input_mirror") &&
    sender !== undefined
  ) {
    return { kind: "instruction", sender };
  }
  const { locale } = claim.body;
  // A proposal's words over its [Start], as plain text that mentions no one.
  // Without the button it is no proposal, so it never goes as text alone.
  if (claim.kind === "task_proposal" && claim.body.proposal_id !== undefined) {
    const { blocks } = slackTaskProposalMessage({
      locale: locale ?? DEFAULT_USER_LOCALE,
      proposalId: claim.body.proposal_id,
      text: claim.body.text,
    });
    return {
      kind: "blocks",
      blocks: withSlackAiLabel(blocks, locale, label),
      fallback: false,
    };
  }
  // A routine run's first line, as Werft's line with its [Pause].
  if (claim.kind === "routine_notice" && claim.body.routine_id !== undefined) {
    const text = slackOutboxText(claim.body, guard);
    const line = slackWerftNoticeLine(text, locale, guard);
    const said = line === null ? slackTextSections(text) : [line];
    if (said !== null) {
      const routineId = claim.body.routine_id;
      const blocks = slackRoutineRunBlocks({
        locale: locale ?? DEFAULT_USER_LOCALE,
        routineId,
        said,
      });
      return { kind: "blocks", blocks, fallback: false };
    }
  }
  // A card's own blocks are far under a message's 50, the line included.
  if (claim.body.blocks !== undefined) {
    return {
      kind: "blocks",
      blocks: withSlackAiLabel(claim.body.blocks, locale, label),
      fallback: false,
    };
  }
  if (slackNoticeLook(claim)) {
    const line = slackWerftNoticeLine(
      slackOutboxText(claim.body, guard),
      locale,
      guard,
    );
    // Longer than one element holds, it goes as plain text.
    return line === null
      ? { kind: "text" }
      : { kind: "blocks", blocks: [line], fallback: true };
  }
  const table =
    claim.kind === "reply" || claim.kind === "conversation_reply"
      ? slackReplyBlocks(claim.body, guard)
      : null;
  if (label === undefined) {
    return table === null
      ? { kind: "text" }
      : { kind: "blocks", blocks: table, fallback: true };
  }
  // The text, then the AI line; too big for blocks, the text carries both.
  const said = table ?? slackTextSections(slackOutboxText(claim.body, guard));
  return said === null || said.length >= 50
    ? { kind: "text" }
    : {
        kind: "blocks",
        blocks: withSlackAiLabel(said, locale, label),
        fallback: true,
      };
}

// Group notifications as Slack controls, and the bare words an app could
// have Slack turn into them. The agent never calls a whole channel or group.
const GROUP_CONTROL =
  /(^|(?<![ \t])[ \t]+)?(?:<!(?:here|channel|everyone)(?:\|[^<>\n]*)?>|<!subteam\^[^<>\n]*>)([ \t]+)?/gim;
const GROUP_WORD =
  /(^|(?<![ \t])[ \t]+)?(?<![A-Za-z0-9@.])@(?:here|channel|everyone)(?![A-Za-z0-9])([ \t]+)?/gim;

// One space stays where the mention stood between two words.
const dropSpaced = (_: string, before?: string, after?: string) =>
  before && after ? " " : "";

/**
 * The text without group mentions, outside code: code shows them as written and
 * escaped, so they notify no one there.
 */
export function stripSlackGroupMentions(text: string): string {
  return mapCodeAndText(
    text,
    (part) =>
      part.replace(GROUP_CONTROL, dropSpaced).replace(GROUP_WORD, dropSpaced),
    (code) => code,
  );
}

/** The one channel, in its team, a row's text may link to or name. */
export type SlackOutboxScope = { teamId: string; channelId: string };

/**
 * The parent conversation's channel; a DM's is the row's own DM channel. A
 * row with no conversation, or one sent outside it, has none.
 */
export function slackOutboxScope(
  claim: Pick<SurfaceOutboxClaim, "channelId" | "conversationScope">,
): SlackOutboxScope | null {
  const scope = claim.conversationScope;
  if (scope == null) return null;
  const channelId =
    scope.kind === "channel"
      ? scope.channelId
      : claim.channelId.startsWith("D")
        ? claim.channelId
        : null;
  return channelId === null ? null : { teamId: scope.teamId, channelId };
}

function isSlackUrl(url: URL): boolean {
  return (
    url.protocol === "slack:" ||
    url.hostname === "slack.com" ||
    url.hostname.endsWith(".slack.com")
  );
}

const CHANNEL_ID_IN_TEXT =
  /(?<![A-Za-z0-9])[CGD](?=[A-Z0-9]*\d)[A-Z0-9]{8,11}(?![A-Za-z0-9])/g;

// A Slack id as Slack makes them: its kind's capital, then capitals and
// digits with a digit among them. Links may write it in either case.
const channelIdOf = (value: string) =>
  /^[CGD](?=[A-Z0-9]*\d)[A-Z0-9]+$/i.test(value) ? value.toUpperCase() : null;
const teamIdOf = (value: string) =>
  /^[TE](?=[A-Z0-9]*\d)[A-Z0-9]+$/i.test(value) ? value.toUpperCase() : null;

function parsedUrl(raw: string): URL | null {
  for (const candidate of raw.includes("://") ? [raw] : [`https://${raw}`]) {
    try {
      return new URL(candidate);
    } catch {}
  }
  return null;
}

// Each well-formed %XX, as often as it was encoded; a malformed one stays
// as written and keeps none of the others from decoding.
function decoded(value: string): string {
  let text = value;
  for (let pass = 0; pass < 5; pass += 1) {
    const next = text.replace(/%([0-9A-Fa-f]{2})/g, (_, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    );
    if (next === text) break;
    text = next;
  }
  return text;
}

/**
 * The channel and team ids a Slack URL names in its path or query
 * (`/archives/C…`, `/client/T…/C…`, `?team=T…&id=C…`), percent-encoded
 * or not; empty for any other URL.
 */
function slackUrlRefs(raw: string): { channels: string[]; teams: string[] } {
  const refs = { channels: [] as string[], teams: [] as string[] };
  // Any link, a fragment included, can carry an id as bare text would, and
  // one that does not parse still shows it.
  refs.channels = decoded(raw).match(CHANNEL_ID_IN_TEXT) ?? [];
  const url = parsedUrl(raw);
  if (url === null) return refs;
  const values = [
    ...url.pathname.split("/").map(decoded),
    ...url.searchParams.values(),
  ];
  if (!isSlackUrl(url)) return refs;
  for (const value of values) {
    const channel = channelIdOf(value);
    const team = channel === null ? teamIdOf(value) : null;
    if (channel !== null) refs.channels.push(channel);
    if (team !== null) refs.teams.push(team);
  }
  refs.channels = [...new Set(refs.channels)];
  return refs;
}

const MARKDOWN_LINK = /\[([^\]\n]*)\]\(\s*<?([^()\s<>]+)>?\s*\)/y;
const LINK_TARGET = /\(\s*<?([^()\s<>]+)>?\s*\)/y;
const SLACK_CONTROL = /<([^<>\n]+)>/y;
const BARE_CHANNEL_ID =
  /(?<![A-Za-z0-9])[CGD](?=[A-Z0-9]*\d)[A-Z0-9]{8,11}(?![A-Za-z0-9])/iy;
const URL_STOP = /[\s<>()[\]|"'`]/;
// What a group control holds between its brackets.
const GROUP_CONTROL_BODY =
  /^!(?:(?:here|channel|everyone)(?:\|[^<>\n]*)?|subteam\^[^<>\n]*)$/i;
const GROUP_WORDS = ["here", "channel", "everyone"];

const isAlnum = (code: number) =>
  (code >= 48 && code <= 57) ||
  (code >= 65 && code <= 90) ||
  (code >= 97 && code <= 122);
const isLetter = (code: number) => isAlnum(code) && code > 57;
const isBlank = (code: number) => code === 32 || code === 9;
const isSpaceCode = (code: number) => /\s/.test(String.fromCharCode(code));
// What a Markdown link's target is made of: [^()\s<>].
const isTargetChar = (code: number) =>
  code !== 40 &&
  code !== 41 &&
  code !== LT &&
  code !== GT &&
  !isSpaceCode(code);
// What a group word may not follow: the regex's (?<![A-Za-z0-9@.]).
const holdsWord = (code: number) =>
  isAlnum(code) || code === 64 || code === DOT;
const DOT = 46;
const DASH = 45;
const LT = 60;
const GT = 62;
const AT_SIGN = 64;
const NEWLINE = 10;
const OPEN_BRACKET = 91;
const CLOSE_BRACKET = 93;

export type SlackReferenceReplacer = (
  whole: string,
  markdownLabel?: string,
  markdownUrl?: string,
  control?: string,
  bare?: string,
  id?: string,
) => string;

type SlackReference = [
  whole: string,
  markdownLabel?: string | undefined,
  markdownUrl?: string | undefined,
  control?: string | undefined,
  bare?: string | undefined,
  id?: string | undefined,
];

// The run tables of each text being read, kept between calls: one set for
// each depth, since a link's label is read while its text still is.
const runTablePool: Int32Array[][] = [];
let runTableDepth = 0;

function runTables(n: number): Int32Array[] {
  const held = runTablePool[runTableDepth];
  const size = held?.[0]?.length ?? 0;
  if (held !== undefined && size > n) return held;
  const made = Array.from(
    { length: 6 },
    () => new Int32Array(Math.max(n + 1, size * 2, 256)),
  );
  runTablePool[runTableDepth] = made;
  return made;
}

/**
 * The reference that starts at a place in the text, trying in turn: a
 * Markdown link, a Slack control, a URL (any scheme, or a Slack host Slack
 * links without one), a bare channel id. The URL kinds are read off tables of
 * where each run of their characters ends, so a long word costs its length
 * once, not once per letter. Called with runTableDepth raised for this text.
 */
function slackReferenceReader(text: string) {
  const n = text.length;
  const [schemeEnd, hostEnd, urlEnd, labelEnd, doubleDot, angleAt] = runTables(
    n,
  ) as [Int32Array, Int32Array, Int32Array, Int32Array, Int32Array, Int32Array];
  schemeEnd[n] = n;
  hostEnd[n] = n;
  urlEnd[n] = n;
  labelEnd[n] = n;
  doubleDot[n] = n;
  angleAt[n] = n;
  for (let i = n - 1; i >= 0; i -= 1) {
    const code = text.charCodeAt(i);
    const alnum = isAlnum(code);
    schemeEnd[i] =
      alnum || code === 43 || code === DOT || code === DASH
        ? (schemeEnd[i + 1] as number)
        : i;
    hostEnd[i] =
      alnum || code === DOT || code === DASH ? (hostEnd[i + 1] as number) : i;
    urlEnd[i] = URL_STOP.test(text.charAt(i)) ? i : (urlEnd[i + 1] as number);
    // A link's text ends at its first "]" or line break.
    labelEnd[i] =
      code !== CLOSE_BRACKET && code !== NEWLINE
        ? (labelEnd[i + 1] as number)
        : i;
    // The first ".." at or after each place.
    doubleDot[i] =
      code === DOT && text.charCodeAt(i + 1) === DOT
        ? i
        : (doubleDot[i + 1] as number);
    // The first bracket or line break, where a control can end.
    angleAt[i] =
      code === LT || code === GT || code === NEWLINE
        ? i
        : (angleAt[i + 1] as number);
  }
  const isWord = (i: number) => {
    const code = text.charCodeAt(i);
    return isAlnum(code) || code === 95;
  };
  // A scheme's letters, digits, "+", "." and "-" run on to "://".
  const schemeAt = (at: number) =>
    isLetter(text.charCodeAt(at)) &&
    text.startsWith("://", schemeEnd[at + 1] as number);
  // Labels each ending in ".", then "slack.com/".
  const slackHostAt = (at: number) => {
    if (isWord(at - 1) === isWord(at)) return false;
    const end = hostEnd[at] as number;
    const name = end - 9;
    if (
      name < at ||
      text.charCodeAt(end) !== 47 ||
      text.slice(name, end).toLowerCase() !== "slack.com"
    ) {
      return false;
    }
    return (
      name === at ||
      (text.charCodeAt(at) !== DOT &&
        text.charCodeAt(name - 1) === DOT &&
        (doubleDot[at] as number) >= name - 1)
    );
  };
  const sticky = (pattern: RegExp, at: number) => {
    pattern.lastIndex = at;
    return pattern.exec(text);
  };
  // Every "[" whose text ends at the same place is a link or not alike.
  let notLinkUntil = -1;
  const referenceAt = (at: number): SlackReference | null => {
    const code = text.charCodeAt(at);
    if (code === OPEN_BRACKET) {
      const end = labelEnd[at + 1] as number;
      const link = end === notLinkUntil ? null : sticky(MARKDOWN_LINK, at);
      if (link === null) {
        notLinkUntil = end;
        return null;
      }
      return [link[0], link[1], link[2]];
    }
    if (code === LT) {
      const control = sticky(SLACK_CONTROL, at);
      return control === null
        ? null
        : [control[0], undefined, undefined, control[1]];
    }
    if (schemeAt(at) || slackHostAt(at)) {
      const whole = text.slice(at, urlEnd[at]);
      return [whole, undefined, undefined, undefined, whole];
    }
    const id = sticky(BARE_CHANNEL_ID, at);
    return id === null
      ? null
      : [id[0], undefined, undefined, undefined, undefined, id[0]];
  };
  return { referenceAt, labelEnd, angleAt, urlEnd };
}

/**
 * The text with each Slack reference replaced, leftmost first, trying at
 * each place in turn: a Markdown link, a Slack control, a URL (any scheme,
 * or a Slack host Slack links without one), a bare channel id.
 */
export function replaceSlackReferences(
  text: string,
  replace: SlackReferenceReplacer,
): string {
  runTableDepth += 1;
  try {
    const { referenceAt } = slackReferenceReader(text);
    let out = "";
    let from = 0;
    for (let at = 0; at < text.length; ) {
      const found = referenceAt(at);
      if (found === null) {
        at += 1;
        continue;
      }
      out += text.slice(from, at) + replace(...found);
      at += found[0].length;
      from = at;
    }
    return out + text.slice(from);
  } finally {
    runTableDepth -= 1;
  }
}

// What a reference becomes when it names a channel or team outside the
// scope: nothing, or a bare URL's closing punctuation. Each id outside goes
// to dropped.
function outOfScopeReplacer(
  scope: SlackOutboxScope | null,
  dropped: string[],
): SlackReferenceReplacer {
  const outside = (channels: string[], teams: string[]) => {
    const out = [
      ...channels.filter((id) => id !== scope?.channelId),
      ...teams.filter((id) => id !== scope?.teamId),
    ];
    dropped.push(...out);
    return out.length > 0;
  };
  const outsideUrl = (url: string) => {
    const { channels, teams } = slackUrlRefs(url);
    return outside(channels, teams);
  };
  const outsideLabel = (label: string) => {
    const inner = dropOutOfScopeSlackRefs(label, scope).dropped;
    dropped.push(...inner);
    return inner.length > 0;
  };
  return (whole, markdownLabel, markdownUrl, control, bare, id) => {
    if (markdownUrl !== undefined) {
      const out = outsideUrl(markdownUrl);
      return outsideLabel(markdownLabel ?? "") || out ? "" : whole;
    }
    if (control !== undefined) {
      const bar = control.indexOf("|");
      const target = bar === -1 ? control : control.slice(0, bar);
      // Anything else in brackets is read as text: a bare id there too.
      const out = target.startsWith("#")
        ? outside([target.slice(1).toUpperCase()], [])
        : target.includes("://")
          ? outsideUrl(target)
          : outsideLabel(target);
      const label = bar === -1 ? "" : control.slice(bar + 1);
      return outsideLabel(label) || out ? "" : whole;
    }
    if (bare !== undefined) {
      // A sentence's full stop is not the URL's.
      const url = bare.replace(/[.,;:!?]+$/, "");
      return outsideUrl(url) ? bare.slice(url.length) : whole;
    }
    // The pattern's i flag reads a lower-case word too; a bare id is
    // Slack's own capitals only.
    return id !== undefined && id === id.toUpperCase() && outside([id], [])
      ? ""
      : whole;
  };
}

/**
 * The text without the Slack links and channel ids outside its scope, and the
 * ids that were outside. A link goes whole when its label holds one too. A
 * stopgap only: a leak written out in words passes; the scope's isolation is
 * what keeps a conversation's own.
 */
export function dropOutOfScopeSlackRefs(
  text: string,
  scope: SlackOutboxScope | null,
): { text: string; dropped: string[] } {
  const dropped: string[] = [];
  const kept = replaceSlackReferences(text, outOfScopeReplacer(scope, dropped));
  return { text: kept, dropped };
}

// The text parts mapCodeAndText hands its text callback, numbered in order;
// code is -1.
function textPartsOf(text: string): Int32Array {
  const parts = new Int32Array(text.length);
  let at = 0;
  let next = 0;
  mapCodeAndText(
    text,
    (part) => {
      parts.fill(next, at, at + part.length);
      next += 1;
      at += part.length;
      return part;
    },
    (code) => {
      parts.fill(-1, at, at + code.length);
      at += code.length;
      return code;
    },
  );
  return parts;
}

/**
 * The text kept so far by a left-to-right read, as a stack a removal pops.
 * Each place also holds the "<" a control ending there would open with, and
 * the first "[" a link's text ending there would open with: -1 for none.
 */
class KeptText {
  readonly codes: Uint16Array;
  readonly parts: Int32Array;
  readonly openAngle: Int32Array;
  readonly openBracket: Int32Array;
  // Whether the place is inside a reference read whole, which no later
  // reference can start inside of.
  readonly inside: Uint8Array;
  // Where the URL read whole that holds the place starts; -1 for none.
  readonly urlFrom: Int32Array;
  // The place's index in the text being read; -1 for a space a removal left.
  readonly origin: Int32Array;
  length = 0;

  constructor(size: number) {
    this.codes = new Uint16Array(size);
    this.parts = new Int32Array(size);
    this.openAngle = new Int32Array(size);
    this.openBracket = new Int32Array(size);
    this.inside = new Uint8Array(size);
    this.urlFrom = new Int32Array(size);
    this.origin = new Int32Array(size);
  }

  push(
    code: number,
    part: number,
    origin: number,
    inside = false,
    urlFrom = -1,
  ) {
    const at = this.length;
    const angle = at === 0 ? -1 : (this.openAngle[at - 1] as number);
    const bracket = at === 0 ? -1 : (this.openBracket[at - 1] as number);
    this.codes[at] = code;
    this.parts[at] = part;
    this.inside[at] = inside ? 1 : 0;
    this.urlFrom[at] = urlFrom;
    this.origin[at] = origin;
    this.openAngle[at] =
      code === LT
        ? inside
          ? -1
          : at
        : code === GT || code === NEWLINE
          ? -1
          : angle;
    this.openBracket[at] =
      code === OPEN_BRACKET && !inside && bracket === -1
        ? at
        : code === CLOSE_BRACKET || code === NEWLINE
          ? -1
          : bracket;
    this.length += 1;
  }

  text(from: number, to: number): string {
    let out = "";
    for (let at = from; at < to; at += 8192) {
      out += String.fromCharCode(
        ...this.codes.subarray(at, Math.min(to, at + 8192)),
      );
    }
    return out;
  }

  /**
   * Takes a group mention out from a place on, with the blanks of its part
   * before it; one space stays when blanks stood on both sides.
   */
  dropMention(start: number, part: number, blanksAfter: number) {
    let from = start;
    while (
      from > 0 &&
      this.parts[from - 1] === part &&
      isBlank(this.codes[from - 1] as number)
    ) {
      from -= 1;
    }
    const blanksBefore = from < start;
    this.length = from;
    if (blanksBefore && blanksAfter > 0) this.push(32, part, -1);
  }
}

/**
 * Whether the character before a group word holds it in a word, so it is no
 * mention: the last kept one, or with a kept text of null the one before the
 * word's own place in the text it was read from. A pass reads a word against
 * the text as that pass found it, so a word in a chain is a mention when
 * either says so.
 */
function holdsWordBefore(
  kept: KeptText | null,
  part: number,
  text = "",
  parts?: Int32Array,
  origin = -1,
): boolean {
  if (kept !== null) {
    const before = kept.length - 1;
    return (
      before >= 0 &&
      kept.parts[before] === part &&
      holdsWord(kept.codes[before] as number)
    );
  }
  return (
    origin > 0 &&
    parts?.[origin - 1] === part &&
    holdsWord(text.charCodeAt(origin - 1))
  );
}

/**
 * Group mentions one read of the text leaves behind, each one's removal
 * joining the text around it into the next ("@here@here", "<!he<!here>re>"):
 * read once left to right, a mention checked against the text kept before it.
 * On a text with no mention left it keeps every character.
 */
function closeGroupMentions(text: string): string {
  const n = text.length;
  const parts = textPartsOf(text);
  const kept = new KeptText(n);
  // Characters given back to be read again, last first.
  const backCodes: number[] = [];
  const backParts: number[] = [];
  const backOrigins: number[] = [];
  let next = 0;
  const originAt = (j: number) => {
    if (j < backOrigins.length) {
      return backOrigins[backOrigins.length - 1 - j] as number;
    }
    return next + j - backOrigins.length;
  };
  const codeAt = (j: number) => {
    if (j < backCodes.length) {
      return backCodes[backCodes.length - 1 - j] as number;
    }
    const at = next + j - backCodes.length;
    return at < n ? text.charCodeAt(at) : -1;
  };
  const partAt = (j: number) => {
    if (j < backParts.length) {
      return backParts[backParts.length - 1 - j] as number;
    }
    const at = next + j - backParts.length;
    return at < n ? (parts[at] as number) : -2;
  };
  const skip = (count: number) => {
    for (let k = 0; k < count; k += 1) {
      if (backCodes.length > 0) {
        backCodes.pop();
        backParts.pop();
        backOrigins.pop();
      } else {
        next += 1;
      }
    }
  };
  const blanksFrom = (from: number, part: number) => {
    let j = from;
    while (partAt(j) === part && isBlank(codeAt(j))) j += 1;
    return j - from;
  };
  // The character a word ending here is followed by once a pass has taken
  // out the controls after it, as the pass does before it reads words: -1
  // for a space it leaves.
  const nextAfterControls = (from: number, part: number) => {
    let j = from;
    for (;;) {
      const blanks = blanksFrom(j, part);
      if (partAt(j + blanks) !== part || codeAt(j + blanks) !== LT) {
        return codeAt(j);
      }
      let close = j + blanks + 1;
      while (
        partAt(close) === part &&
        codeAt(close) !== GT &&
        codeAt(close) !== LT &&
        codeAt(close) !== NEWLINE &&
        codeAt(close) !== -1
      ) {
        close += 1;
      }
      if (partAt(close) !== part || codeAt(close) !== GT) return codeAt(j);
      let body = "";
      for (let k = j + blanks + 1; k < close; k += 1) {
        body += String.fromCharCode(codeAt(k));
      }
      if (!GROUP_CONTROL_BODY.test(body)) return codeAt(j);
      const after = blanksFrom(close + 1, part);
      if (blanks > 0 && after > 0) return -1;
      j = close + 1 + after;
    }
  };
  // The length of the group word "@" starts here, or 0.
  const wordAt = (part: number) => {
    if (
      holdsWordBefore(kept, part) &&
      holdsWordBefore(null, part, text, parts, originAt(0))
    ) {
      return 0;
    }
    for (const word of GROUP_WORDS) {
      let j = 1;
      while (
        j <= word.length &&
        partAt(j) === part &&
        (codeAt(j) | 32) === word.charCodeAt(j - 1)
      ) {
        j += 1;
      }
      if (j <= word.length) continue;
      return partAt(j) === part && isAlnum(nextAfterControls(j, part)) ? 0 : j;
    }
    return 0;
  };
  for (;;) {
    const code = codeAt(0);
    if (code === -1) break;
    const part = partAt(0);
    if (part >= 0 && code === GT && kept.length > 0) {
      const open = kept.openAngle[kept.length - 1] as number;
      if (
        open >= 0 &&
        open + 1 < kept.length &&
        kept.parts[open] === part &&
        kept.codes[open + 1] === 33 &&
        GROUP_CONTROL_BODY.test(kept.text(open + 1, kept.length))
      ) {
        skip(1);
        const after = blanksFrom(0, part);
        skip(after);
        kept.dropMention(open, part, after);
        // A control taken out of a word can join it back: "@he<!here>re".
        for (let k = 0; k < 8 && kept.length > 0; k += 1) {
          kept.length -= 1;
          backCodes.push(kept.codes[kept.length] as number);
          backParts.push(kept.parts[kept.length] as number);
          backOrigins.push(kept.origin[kept.length] as number);
        }
        continue;
      }
    }
    if (part >= 0 && code === AT_SIGN) {
      const length = wordAt(part);
      if (length > 0) {
        skip(length);
        const after = blanksFrom(0, part);
        skip(after);
        kept.dropMention(kept.length, part, after);
        continue;
      }
    }
    kept.push(code, part, originAt(0));
    skip(1);
  }
  return kept.text(0, kept.length);
}

/**
 * References one read of the text leaves behind, each one's removal joining
 * the text around it into the next ("<#C08AW<#C09...>AY222>"), read once
 * left to right: after each removal, the control, link, group mention or bare
 * id the join makes is read where it now starts. On a text with nothing left
 * to drop it keeps every character.
 */
function closeOutOfScopeRefs(
  text: string,
  replace: SlackReferenceReplacer,
): string {
  const n = text.length;
  runTableDepth += 1;
  try {
    const { referenceAt, labelEnd, angleAt, urlEnd } =
      slackReferenceReader(text);
    const parts = textPartsOf(text);
    const kept = new KeptText(n);
    // Set when a closing read a reference whole: the join is then done.
    let settled = false;
    const keep = (from: number, to: number, inside: boolean, url = -1) => {
      for (let at = from; at < to; at += 1) {
        kept.push(text.charCodeAt(at), parts[at] as number, at, inside, url);
      }
    };
    // A link from an earlier "[" that the join completes, dropped whole.
    // Null when none does; the link's end, or -1 when it stays.
    const closeLink = (bracket: number, at: number) => {
      const end = labelEnd[at] as number;
      if (end >= n || text.charCodeAt(end) !== CLOSE_BRACKET) return null;
      LINK_TARGET.lastIndex = end + 1;
      const target = LINK_TARGET.exec(text);
      if (target === null) return null;
      const label = kept.text(bracket + 1, kept.length) + text.slice(at, end);
      const whole = `[${label}]${target[0]}`;
      const linkEnd = end + 1 + target[0].length;
      if (replace(whole, label, target[1]) === whole) {
        keep(at, linkEnd, true);
        settled = true;
        return linkEnd;
      }
      kept.length = bracket;
      return linkEnd;
    };
    // A link whose target the join completes: "[a](slack.com/C<#..>2)".
    const closeLinkTarget = (at: number) => {
      let open = kept.length;
      while (open > 0 && isTargetChar(kept.codes[open - 1] as number)) {
        open -= 1;
      }
      if (open > 0 && kept.codes[open - 1] === LT) open -= 1;
      while (open > 0 && isSpaceCode(kept.codes[open - 1] as number)) {
        open -= 1;
      }
      if (
        open < 3 ||
        kept.codes[open - 1] !== 40 ||
        kept.codes[open - 2] !== CLOSE_BRACKET
      ) {
        return null;
      }
      const bracket = kept.openBracket[open - 3] as number;
      if (bracket < 0) return null;
      // A control from an earlier "<" is read first.
      const angle = kept.openAngle[kept.length - 1] as number;
      if (
        angle >= 0 &&
        angle < bracket &&
        text.charCodeAt(angleAt[at] as number) === GT
      ) {
        return null;
      }
      let end = at;
      while (end < n && isTargetChar(text.charCodeAt(end))) end += 1;
      if (text.charCodeAt(end) === GT) end += 1;
      while (end < n && isSpaceCode(text.charCodeAt(end))) end += 1;
      if (text.charCodeAt(end) !== 41) return null;
      end += 1;
      const whole = kept.text(bracket, kept.length) + text.slice(at, end);
      MARKDOWN_LINK.lastIndex = 0;
      const link = MARKDOWN_LINK.exec(whole);
      if (link === null || link[0] !== whole) return null;
      if (replace(whole, link[1], link[2]) === whole) {
        keep(at, end, true);
        settled = true;
        return end;
      }
      kept.length = bracket;
      return end;
    };
    const closeAngle = (at: number) => {
      const open =
        kept.length === 0 ? -1 : (kept.openAngle[kept.length - 1] as number);
      const close = angleAt[at] as number;
      if (open < 0 || close >= n || text.charCodeAt(close) !== GT) return null;
      const body = kept.text(open + 1, kept.length) + text.slice(at, close);
      if (body === "") return null;
      const part = parts[close] as number;
      // A pass takes group mentions out before it reads references.
      if (
        part >= 0 &&
        kept.parts[open] === part &&
        GROUP_CONTROL_BODY.test(body)
      ) {
        let after = 0;
        while (
          parts[close + 1 + after] === part &&
          isBlank(text.charCodeAt(close + 1 + after))
        ) {
          after += 1;
        }
        kept.dropMention(open, part, after);
        return close + 1 + after;
      }
      const bracket = kept.openBracket[kept.length - 1] as number;
      if (bracket >= 0 && bracket < open) {
        const linked = closeLink(bracket, at);
        if (linked !== null) return linked;
      }
      const whole = `<${body}>`;
      if (replace(whole, undefined, undefined, body) === whole) {
        // Read whole, it holds whatever else the join made.
        keep(at, close + 1, true);
        settled = true;
        return close + 1;
      }
      kept.length = open;
      return close + 1;
    };
    // A group word the join completes, or one whose neighbour it changed.
    const closeWord = (at: number) => {
      const joined = kept.length;
      const codeAt = (j: number) =>
        j < joined
          ? (kept.codes[j] as number)
          : text.charCodeAt(at + j - joined);
      const partAt = (j: number) =>
        j < joined
          ? (kept.parts[j] as number)
          : at + j - joined < n
            ? (parts[at + j - joined] as number)
            : -2;
      for (let start = Math.max(0, joined - 8); start <= joined; start += 1) {
        const part = partAt(start);
        if (codeAt(start) !== AT_SIGN || part < 0) continue;
        const origin =
          start < joined ? (kept.origin[start] as number) : at + start - joined;
        if (
          start > 0 &&
          partAt(start - 1) === part &&
          holdsWord(codeAt(start - 1)) &&
          holdsWordBefore(null, part, text, parts, origin)
        ) {
          continue;
        }
        for (const word of GROUP_WORDS) {
          let j = 1;
          while (
            j <= word.length &&
            partAt(start + j) === part &&
            (codeAt(start + j) | 32) === word.charCodeAt(j - 1)
          ) {
            j += 1;
          }
          const end = start + j;
          if (
            j <= word.length ||
            end < joined ||
            (partAt(end) === part && isAlnum(codeAt(end)))
          ) {
            continue;
          }
          let after = 0;
          while (partAt(end + after) === part && isBlank(codeAt(end + after))) {
            after += 1;
          }
          kept.dropMention(start, part, after);
          return at + (end + after - joined);
        }
      }
      return null;
    };
    // A URL kept whole that the join runs on, read again to its new end.
    const closeUrl = (at: number) => {
      const urlStart =
        kept.length === 0 ? -1 : (kept.urlFrom[kept.length - 1] as number);
      if (urlStart < 0) return null;
      const urlTail = kept.length;
      const end = urlEnd[at] as number;
      if (end === at) return null;
      const whole = kept.text(urlStart, urlTail) + text.slice(at, end);
      const replaced = replace(whole, undefined, undefined, undefined, whole);
      if (replaced === whole) {
        keep(at, end, true, urlStart);
        return end;
      }
      if (replaced.length > end - at) return null;
      kept.length = urlStart;
      keep(end - replaced.length, end, false);
      return end;
    };
    // A URL or bare channel id the join makes of two runs of letters and
    // digits, read as the next pass would read it there.
    const closeId = (at: number) => {
      const joined = kept.length;
      if (
        joined === 0 ||
        at >= n ||
        !isAlnum(kept.codes[joined - 1] as number) ||
        !isAlnum(text.charCodeAt(at))
      ) {
        return null;
      }
      let start = joined;
      while (start > 0 && isAlnum(kept.codes[start - 1] as number)) start -= 1;
      // Inside a reference read whole, which the next pass reads first.
      if (kept.inside[start] === 1) return null;
      const before = start > 0 ? 1 : 0;
      const local =
        kept.text(start - before, joined) +
        text.slice(at, Math.min(n, (urlEnd[at] as number) + 1));
      runTableDepth += 1;
      let found: SlackReference | null;
      try {
        found = slackReferenceReader(local).referenceAt(before);
      } finally {
        runTableDepth -= 1;
      }
      if (found === null) return null;
      const end = at + found[0].length - (joined - start);
      if (end <= at) return null;
      const replaced = replace(...found);
      if (replaced === found[0]) {
        keep(at, end, true, found[4] === undefined ? -1 : start);
        settled = true;
        return end;
      }
      if (replaced.length > end - at) return null;
      kept.length = start;
      keep(end - replaced.length, end, false);
      return end;
    };
    // A link from an earlier "[" whose text the join runs on.
    const closeLabel = (at: number) => {
      const bracket =
        kept.length === 0 ? -1 : (kept.openBracket[kept.length - 1] as number);
      return bracket < 0 ? null : closeLink(bracket, at);
    };
    const closeJoin = (from: number) => {
      let at = from;
      for (;;) {
        const moved =
          closeWord(at) ??
          closeLinkTarget(at) ??
          closeAngle(at) ??
          closeLabel(at) ??
          closeUrl(at) ??
          closeId(at);
        if (moved === null) return at;
        at = moved;
        if (settled) {
          settled = false;
          return at;
        }
      }
    };
    let at = 0;
    while (at < n) {
      const found = referenceAt(at);
      if (found === null) {
        keep(at, at + 1, false);
        at += 1;
        continue;
      }
      const whole = found[0];
      const end = at + whole.length;
      const replaced = replace(...found);
      if (replaced === whole) {
        keep(at, end, true, found[4] === undefined ? -1 : kept.length);
        at = end;
        continue;
      }
      keep(end - replaced.length, end, false);
      at = closeJoin(end);
    }
    return kept.text(0, kept.length);
  } finally {
    runTableDepth -= 1;
  }
}

/**
 * The chains one guard pass leaves behind, closed in one more read each: the
 * group mentions, then (past a person's own words) the references outside
 * the scope, the ids taken out going to dropped. A text with nothing left to
 * take out comes back as it was.
 */
export function closeSlackOutboxChains(
  text: string,
  own: boolean,
  scope: SlackOutboxScope | null,
  dropped: string[],
): string {
  // A mention taken out from between backticks can make a fence of them,
  // and so code of what follows: read once more if it did.
  const once = closeGroupMentions(text);
  const mentions =
    codeLength(once) === codeLength(text) ? once : closeGroupMentions(once);
  if (own) return mentions;
  const replace = outOfScopeReplacer(scope, dropped);
  const closed = closeOutOfScopeRefs(mentions, replace);
  // A reference taken out with a backtick in it changes what is code, and
  // so where group mentions may stand: read both once more.
  return backticks(closed) === backticks(mentions)
    ? closed
    : closeOutOfScopeRefs(closeGroupMentions(closed), replace);
}

const backticks = (text: string) => text.split("`").length;

// How much of the text Slack shows as code. Taking mentions out never
// touches code, so a change here means the removal made new code.
function codeLength(text: string): number {
  let length = 0;
  mapCodeAndText(
    text,
    (part) => part,
    (code) => {
      length += code.length;
      return code;
    },
  );
  return length;
}

/** The most closing reads the guard gives one text. */
export const SLACK_GUARD_CLOSES_MAX = 4;

/**
 * What a row's text may say: no group mention, and, past a person's own words
 * (an instruction or its mirror), no Slack reference outside the row's
 * conversation. A removal can join the text around it into a new one, which
 * the next pass would find, and a text built of such chains would take a pass
 * per link. So the chains a pass left are closed in one read, and since that
 * read can leave one too, this repeats until a pass changes nothing: the guard
 * given its own result changes nothing. The cap on the repeats keeps the time
 * linear however the text is built; a text a pass would still change there
 * comes out empty. `dropped` gathers the ids taken out, over every text the
 * guard is given.
 */
export function slackOutboxGuard(
  claim: Pick<SurfaceOutboxClaim, "kind" | "channelId" | "conversationScope">,
): { guard: SlackTextGuard; dropped: Set<string> } {
  const own = claim.kind === "instruction" || claim.kind === "input_mirror";
  const scope = slackOutboxScope(claim);
  const dropped = new Set<string>();
  const pass = (text: string) => {
    const stripped = stripSlackGroupMentions(text);
    if (own) return stripped;
    const scoped = dropOutOfScopeSlackRefs(stripped, scope);
    for (const id of scoped.dropped) dropped.add(id);
    return scoped.text;
  };
  const settle = (value: string) => {
    let text = value;
    for (let closes = 0; ; closes += 1) {
      const next = pass(text);
      if (next === text) return text;
      if (closes === SLACK_GUARD_CLOSES_MAX) return "";
      const closedDropped: string[] = [];
      text = closeSlackOutboxChains(next, own, scope, closedDropped);
      for (const id of closedDropped) dropped.add(id);
    }
  };
  // One send renders the same text more than once (its text, its blocks,
  // its fallback): each is worked out once.
  const guarded = new Map<string, string>();
  const guard = (value: string) => {
    const known = guarded.get(value);
    if (known !== undefined) return known;
    const text = settle(value);
    guarded.set(value, text);
    return text;
  };
  return { guard, dropped };
}

/**
 * The body with its Markdown guarded. A card's blocks and text are its own,
 * escaped already; its model text is left to the card's own renderer.
 */
export function guardSlackOutboxBody(
  claim: Pick<
    SurfaceOutboxClaim,
    "kind" | "body" | "channelId" | "conversationScope"
  >,
): { body: SurfaceOutboxEntry["body"]; dropped: string[] } {
  const { body } = claim;
  if (body.blocks !== undefined) return { body, dropped: [] };
  const { guard, dropped } = slackOutboxGuard(claim);
  return { body: { ...body, text: guard(body.text) }, dropped: [...dropped] };
}

export function slackInstructionFallbackText(
  body: SurfaceOutboxEntry["body"],
  text: string,
  username: string,
  guard?: SlackTextGuard,
): string {
  const named = `${username}\n`;
  return body.text.startsWith(named)
    ? text
    : slackOutboxText({ ...body, text: named + body.text }, guard);
}
