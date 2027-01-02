import { z } from "zod";
import type { UserLocale } from "../access-control/auth.ts";

/**
 * Whose request a provider call serves, read from the root of the chain that
 * led to it, never from who queued the turn: a person (their own turn and
 * every turn that follows from it), a key or an allowed Slack bot (outside
 * requests, kept apart so a bot's spend can be read on its own), or nobody
 * (the agent on its own).
 */
export const BUDGET_ROOT_KIND_VALUES = [
  "user",
  "key",
  "slack_bot",
  "none",
] as const;
export type BudgetRootKind = (typeof BUDGET_ROOT_KIND_VALUES)[number];

/** Who started a call's chain, as the usage screen splits its total. */
export const INITIATOR_VALUES = ["person", "agent"] as const;
export type Initiator = (typeof INITIATOR_VALUES)[number];

/**
 * Each root kind on exactly one side, so the two sides add up to the total:
 * a key is one a person made, and an allowed Slack bot is no person.
 */
export const INITIATOR_ROOT_KINDS = {
  person: ["user", "key"],
  agent: ["none", "slack_bot"],
} as const satisfies Record<Initiator, readonly BudgetRootKind[]>;

/**
 * A budget refusal's text naming the time zone its month lifts in: as it
 * stands in UTC, which is also how a refusal written before the zone was
 * kept reads, else each "(UTC)" naming the zone. With `liftsOn`, the day
 * it lifts on in that zone (YYYY-MM-DD) stands for "the 1st of next month":
 * the zone's name alone counts that 1st from the zone's date now, which
 * after a change to a zone further west can still be in the month before.
 */
export function inBudgetTimeZone(
  text: string,
  timeZone: string | null | undefined,
  liftsOn?: string | null,
): string {
  const dated = liftsOn
    ? text
        .replaceAll("the 1st of next month (UTC)", `${liftsOn} (UTC)`)
        .replaceAll("다음 달 1일(UTC)", `${liftsOn}(UTC)`)
        .replaceAll("来月1日（UTC）", `${liftsOn}（UTC）`)
    : text;
  if (timeZone === null || timeZone === undefined || timeZone === "UTC") {
    return dated;
  }
  return dated
    .replaceAll("(UTC)", `(${timeZone})`)
    .replaceAll("（UTC）", `（${timeZone}）`);
}

/** The most an agent's monthly budget may be: it fits the ledger's numeric(14, 6). */
export const AGENT_BUDGET_COST_USD_MAX = 99_999_999;

/** The first workspace owners by name, and how many more there are. */
export type NamedAdmins = { owners: readonly string[]; more_owners: number };

/** What a member of the workspace who called an agent with no budget is to it. */
export type BudgetZeroReader = NamedAdmins & {
  role: "owner" | "agent_manager" | "member";
};

/** The owners to ask, as one phrase; "" when there is none to name. */
export function namedAdminsText(
  locale: UserLocale,
  named: NamedAdmins | null | undefined,
): string {
  if (!named || named.owners.length === 0) return "";
  const names = named.owners.join(locale === "ja" ? "、" : ", ");
  const more = named.more_owners;
  if (more === 0) return names;
  return {
    ko: `${names} 외 ${more}명`,
    en: `${names} +${more}`,
    ja: `${names} ほか${more}`,
  }[locale];
}

/** `text` with its bracketed `{admins}` filled in, or left out for "". */
export function withNamedAdmins(text: string, admins: string): string {
  return admins === ""
    ? text.replace(/ ?[(（]\{admins\}[)）]/, "")
    : text.replace("{admins}", () => admins);
}

/** A person's account, an agent team's, or one agent's own. */
export const BUDGET_OWNER_KIND_VALUES = ["user", "team", "agent"] as const;
export type BudgetOwnerKind = (typeof BUDGET_OWNER_KIND_VALUES)[number];

/** What a session's record of a call over its owner's monthly limit says. */
export const BUDGET_ACCOUNT_EVENT_MESSAGE: Readonly<
  Record<BudgetOwnerKind, string>
> = {
  user: "The requester's monthly budget limit was reached, so the model could not be called. It lifts on the 1st of next month (UTC)",
  team: "The agent team's monthly budget limit was reached, so the model could not be called. It lifts on the 1st of next month (UTC), or sooner when a workspace owner raises the limit",
  agent:
    "The agent's monthly budget limit was reached, so the model could not be called. It lifts on the 1st of next month (UTC), or sooner when a workspace owner raises the limit",
};
/** And of one larger than what is left, in words without the amounts. */
export const BUDGET_SHORT_EVENT_MESSAGE =
  "This agent has a little of this month's budget left, but too little for one call, so the model was not called. It lifts on the 1st of next month (UTC), or sooner when a workspace owner raises the monthly budget";
/** And of one other calls held the budget from. */
export const BUDGET_HELD_EVENT_MESSAGE =
  "Other work this agent is doing is holding what is left of its budget for this month, so the model could not be called. Try again once that work ends";

/**
 * The owners the ledger keeps accounts for: an owner above, or an agent.
 * Apart from BUDGET_OWNER_KIND_VALUES so the ledger widens without the API.
 */
export const BUDGET_ACCOUNT_KIND_VALUES = ["user", "team", "agent"] as const;
export type BudgetAccountKind = (typeof BUDGET_ACCOUNT_KIND_VALUES)[number];

/**
 * What a budget limit row sets: the workspace's limit for every person, one
 * person's own limit in its place, one team's, or one agent's.
 */
export const BUDGET_LIMIT_SUBJECT_VALUES = [
  "person_default",
  "user",
  "team",
  "agent",
] as const;
export type BudgetLimitSubject = (typeof BUDGET_LIMIT_SUBJECT_VALUES)[number];

/**
 * The lines of an agent's monthly budget, in percent, that are told once a
 * month each: 80 ahead of time, 100 as all its work stops. That stop comes
 * before 100 when no call fits in what is left (`short`), which is told once
 * too.
 */
export const AGENT_BUDGET_ALERT_LINE_VALUES = [80, 100] as const;
export type AgentBudgetAlertLine =
  (typeof AGENT_BUDGET_ALERT_LINE_VALUES)[number];

/**
 * `resolved`: a reservation whose end was unknown was closed by the
 * reconciler as estimated, or by an operator's command of an earlier release
 * as spent or refunded (BudgetUnknownResolution). A late report then adds a
 * budget adjustment and leaves the row as it is.
 */
export const BUDGET_RESERVATION_STATE_VALUES = [
  "reserved",
  "settled",
  "released",
  "resolved",
] as const;
export type BudgetReservationState =
  (typeof BUDGET_RESERVATION_STATE_VALUES)[number];

/**
 * A provider call that serves no session (a conversation call): held on a
 * budget account when its token is issued, `in_flight` once the proxy used
 * the token, `settled` by the usage report. An unused token's reservation
 * is `released` when it expires. A call in flight whose end was unknown is
 * `resolved` when the reconciler closes its reservation. A call of no turn in
 * flight that its caller gave up on, or that outlived the provider exchange
 * lease, is `timed_out`: it holds no place under the call limits, and its
 * reservation stays held, of unknown end, until a late report settles it
 * or the reconciler closes it.
 */
export const CONVERSATION_CALL_STATE_VALUES = [
  "reserved",
  "in_flight",
  "settled",
  "released",
  "resolved",
  "timed_out",
] as const;
export type ConversationCallState =
  (typeof CONVERSATION_CALL_STATE_VALUES)[number];

/**
 * How a reservation of unknown end was closed: an operator charged what it
 * held (the default, never charging an unknown call less) or gave it back,
 * or the reconciler charged what it held as an estimate, once its turn ended
 * and the call could no longer run (PROVIDER_CALL_MAX_MS).
 */
export const BUDGET_UNKNOWN_RESOLUTION_VALUES = [
  "spent",
  "refunded",
  "estimated",
] as const;
export type BudgetUnknownResolution =
  (typeof BUDGET_UNKNOWN_RESOLUTION_VALUES)[number];

/**
 * Why a conversation turn's permit was refused a call, as its row keeps it:
 * the account could not hold it, a call limit was full, or the turn had
 * made as many calls as a turn may.
 */
export const CONVERSATION_TURN_CALL_REFUSAL_VALUES = [
  "budget",
  "concurrency",
  "turn_limit",
] as const;
export type ConversationTurnCallRefusal =
  (typeof CONVERSATION_TURN_CALL_REFUSAL_VALUES)[number];

/**
 * What refused a call's reserve: its account's limit, or a model of unknown
 * price (the call's own, or one that answered a call of its account, with
 * none of its agent, that month), kept under the name older rows have, or
 * an agent with no budget at all (`budget_zero`). A turn's permit keeps it
 * beside a `budget` refusal; null there is an older image's, read as
 * `budget`.
 */
export const CONVERSATION_CALL_REFUSED_BY_VALUES = [
  "budget",
  "unknown_price_tokens",
  "budget_zero",
] as const;
export type ConversationCallRefusedBy =
  (typeof CONVERSATION_CALL_REFUSED_BY_VALUES)[number];

/**
 * Why a session refused a provider call's reserve: its cost or token limit
 * (`spend`), or a model of unknown price, the call's or an earlier answer's,
 * kept under the name older rows have (`unknown_price_tokens`).
 */
export const SESSION_REFUSED_LIMIT_VALUES = [
  "spend",
  "unknown_price_tokens",
] as const;
export type SessionRefusedLimit = (typeof SESSION_REFUSED_LIMIT_VALUES)[number];

export const conversationCallIdSchema = z.uuid().brand<"ConversationCallId">();
export type ConversationCallId = z.infer<typeof conversationCallIdSchema>;

/**
 * What a conversation call does: M1's judgment of whether to step in, a
 * call of an M2 conversation turn, or a channel summary's.
 */
export const CONVERSATION_CALL_CLASS_VALUES = ["m1", "m2", "summary"] as const;
export type ConversationCallClass =
  (typeof CONVERSATION_CALL_CLASS_VALUES)[number];

/**
 * One conversation call's key in its agent, `{input or batch id}:{class}`.
 * A retry of the call keeps the key and takes the next attempt number.
 */
export const conversationCallKeySchema = z
  .string()
  .regex(
    new RegExp(
      `^[A-Za-z0-9_-]{1,128}:(${CONVERSATION_CALL_CLASS_VALUES.join("|")})$`,
    ),
  )
  .brand<"ConversationCallKey">();
export type ConversationCallKey = z.infer<typeof conversationCallKeySchema>;

export const budgetAccountIdSchema = z.uuid().brand<"BudgetAccountId">();
export type BudgetAccountId = z.infer<typeof budgetAccountIdSchema>;
