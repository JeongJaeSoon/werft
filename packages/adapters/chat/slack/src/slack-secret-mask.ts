import type {
  CompanyMasking,
  HandoffLine,
  SurfaceOutboxBody,
  SurfaceOutboxClaim,
} from "@werft-ai/platform";
import {
  checkedAside,
  checkedWith,
  inOneLimit,
  maskAnswer,
  maskForReader,
  type TextLanguage,
} from "@werft-ai/system";

/** What Slack opens or sends back in a block, never read as text. */
const NOT_WORDS: ReadonlySet<string> = new Set([
  "url",
  "image_url",
  "value",
  "action_id",
  "block_id",
  "callback_id",
  "private_metadata",
]);

/** The parts of a call to Slack that a person reads. */
const READ_PARTS = ["text", "blocks", "view"] as const;

/** Blocks or a view as Slack takes them, with the secrets in their words hidden. */
function maskedBlocks(value: unknown, language?: TextLanguage | null): unknown {
  if (typeof value === "string") return maskForReader(value, language);
  if (Array.isArray(value))
    return value.map((item) => maskedBlocks(item, language));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      NOT_WORDS.has(key) && typeof item === "string"
        ? item
        : maskedBlocks(item, language),
    ]),
  );
}

/**
 * The body of a call to Slack with the secrets a person would read in it
 * hidden: the last check, which every call goes through, whoever makes it. A
 * row and a card are masked before they are cut or rendered as well
 * (`slackMaskedRow`, `slackSettledCard`), since a cut leaves a piece that no
 * rule knows.
 *
 * Throws `SecretFilterError` when a text could not be checked: nothing is sent.
 */
export const slackMaskedCall = (
  body: object,
): Promise<Record<string, unknown>> =>
  checkedAside(() => {
    const masked: Record<string, unknown> = { ...body };
    for (const part of READ_PARTS) {
      if (part in masked) masked[part] = maskedBlocks(masked[part]);
    }
    return masked;
  });

/**
 * `body` with the secrets in its words hidden, in its reader's language.
 * Throws as `slackMaskedCall` does, and the row is tried again. Call it, and
 * whatever else masks a card, in `checkedAside`.
 *
 * What a person approves or starts keeps the marks it has: it reads the same
 * on its card, where it is kept and here. `approved` says so of all the words.
 */
export function slackMaskedBody(
  body: SurfaceOutboxBody,
  approved = body.proposal_id !== undefined,
): SurfaceOutboxBody {
  // The links are Werft's own, and its blocks hold what their buttons send back.
  const {
    link_url,
    not_started,
    blocks,
    routine_proposal,
    routine_card,
    proposals,
    ...words
  } = body;
  const offered = {
    ...(routine_proposal === undefined ? {} : { routine_proposal }),
    ...(routine_card === undefined ? {} : { routine_card }),
    ...(proposals === undefined ? {} : { proposals }),
  };
  return inOneLimit(() => ({
    ...(approved
      ? maskForReader(words, body.locale)
      : maskAnswer(words, body.locale)),
    ...maskForReader(offered, body.locale),
    ...(link_url === undefined ? {} : { link_url }),
    ...(not_started === undefined ? {} : { not_started }),
    ...(blocks === undefined
      ? {}
      : { blocks: maskedBlocks(blocks, body.locale) as unknown[] }),
  }));
}

const isPersonsWords = ({ kind }: Pick<SurfaceOutboxClaim, "kind">): boolean =>
  kind === "instruction" || kind === "input_mirror";

/** The same for a row, but for the kinds whose words are a person's own. */
export const slackMaskedRow = <
  Row extends Pick<SurfaceOutboxClaim, "kind" | "body">,
>(
  row: Row,
): Row =>
  isPersonsWords(row)
    ? row
    : {
        ...row,
        body: slackMaskedBody(
          row.body,
          // `members_only` is on the thread posts no person approved.
          (row.kind === "thread_post" && !row.body.members_only) || undefined,
        ),
      };

/**
 * The parts of a body with words in them. A workspace's rule may match any run
 * of digits: it is kept from the ids and the times Werft reads back.
 */
const HAS_WORDS: Readonly<Record<keyof SurfaceOutboxBody, boolean>> = {
  text: true,
  tail: true,
  facts: true,
  for_members: true,
  blocks: true,
  foot: true,
  progress: true,
  routine_proposal: true,
  proposals: true,
  notice: true,
  over: true,
  publish: true,
  files: true,
  calls: true,
  sender: false,
  requested_by: false,
  requested_with: false,
  channels_read: false,
  receipt_ids: false,
  link_url: false,
  locale: false,
  mention_user_ids: false,
  look: false,
  from: false,
  tells: false,
  under_stop: false,
  unasked: false,
  progress_only: false,
  held_from_ts: false,
  held_turns: false,
  held_kind: false,
  thread_if_refused: false,
  alone_in_channel: false,
  by_dm: false,
  proposal_id: false,
  starts: false,
  looked_at: false,
  members_only: false,
  routine_id: false,
  binding_id: false,
  wait_id: false,
  opens_session: false,
  work_session_id: false,
  docker_agent_id: false,
  channels_agent_id: false,
  resume_routine_id: false,
  stop_follow_up_id: false,
  finished: false,
  approver_as: false,
  session_id: false,
  member_of: false,
  called: false,
  moved_to_dm: false,
  called_in: false,
  own_links: false,
  connects: true,
  in_talk: false,
  look_around_news: true,
  not_started: false,
  continue_run_id: false,
  run_ids: false,
  asked_in_session_id: false,
  routine_card: true,
  address_ask: true,
};

/** Within those parts, what is no words by its name. */
const NO_WORDS_IN_PART: ReadonlySet<string> = new Set([
  ...NOT_WORDS,
  "type",
  "style",
  "id",
  "s",
  "r",
  "as",
  "tells",
  "stage",
  "locale",
  "kind",
  "unread",
  "proposal_id",
  "task_id",
  "user_id",
  "slack_user_id",
  "agent_id",
  "channel_id",
  "usergroup_id",
  "thread_ts",
  "time_zone",
  "next_run_at",
  "schedule",
  "kept_to",
  "found_by_search",
  "account",
  "channelId",
  "reason",
  "act",
  "by",
  "host",
]);

function wordsMasked(value: unknown, mask: (text: string) => string): unknown {
  if (typeof value === "string") return mask(value);
  if (Array.isArray(value)) return value.map((item) => wordsMasked(item, mask));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      NO_WORDS_IN_PART.has(key) ? item : wordsMasked(item, mask),
    ]),
  );
}

/** Where the rules of a row's workspace come from. */
export type SlackCompanyRules = Pick<CompanyMasking, "rulesOf">;

/**
 * What agents wrote each other as people read it, before any of it is cut.
 * Throws as `slackRowByRules` does.
 */
export async function handoffLineByRules(
  company: SlackCompanyRules | undefined,
  workspaceId: string,
  line: HandoffLine,
): Promise<HandoffLine> {
  const rules = await company?.rulesOf({ workspaceId });
  if (!rules) return line;
  const mask = (text: string | null) =>
    text === null ? null : maskForReader(text);
  return checkedWith({ rules }, () => ({
    ...line,
    works: line.works.map((work) => ({
      ...work,
      title: mask(work.title),
      messages: work.messages.map((message) => ({
        ...message,
        text: mask(message.text),
      })),
    })),
  }));
}

/**
 * A row with what its workspace's own rules find in its words hidden, as it is
 * before `slackMaskedRow`. A request that waits on a person still shows them
 * what only the rules that let a push by find: they decide by it.
 *
 * Throws where the rules could not check it: the row is tried again.
 */
export async function slackRowByRules<
  Row extends Pick<SurfaceOutboxClaim, "kind" | "body" | "workspaceId">,
>(company: SlackCompanyRules | undefined, row: Row): Promise<Row> {
  if (company === undefined || isPersonsWords(row)) return row;
  const rules = await company.rulesOf({ workspaceId: row.workspaceId });
  if (rules === null) return row;
  const { locale } = row.body;
  const pushBlockingOnly = row.kind === "input_notice";
  return checkedWith({ rules, pushBlockingOnly }, () => ({
    ...row,
    body: Object.fromEntries(
      Object.entries(row.body).map(([part, value]) => [
        part,
        HAS_WORDS[part as keyof SurfaceOutboxBody] === false
          ? value
          : wordsMasked(value, (text) => maskForReader(text, locale)),
      ]),
    ) as SurfaceOutboxBody,
  }));
}
