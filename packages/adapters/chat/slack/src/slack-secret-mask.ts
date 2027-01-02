import type { SurfaceOutboxBody, SurfaceOutboxClaim } from "@werft-ai/platform";
import {
  checkedAside,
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
  "external_id",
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

/** The same for a row, but for the kinds whose words are a person's own. */
export const slackMaskedRow = <
  Row extends Pick<SurfaceOutboxClaim, "kind" | "body">,
>(
  row: Row,
): Row =>
  row.kind === "instruction" || row.kind === "input_mirror"
    ? row
    : {
        ...row,
        body: slackMaskedBody(
          row.body,
          // `members_only` is on the thread posts no person approved.
          (row.kind === "thread_post" && !row.body.members_only) || undefined,
        ),
      };
