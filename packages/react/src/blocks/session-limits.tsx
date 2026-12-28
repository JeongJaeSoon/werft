import type {
  SessionDetail as SessionDetailData,
  SessionUsageResponse,
} from "@werft-ai/contracts";
import {
  BUDGET_ACCOUNT_EVENT_MESSAGES,
  BUDGET_SHORT_EVENT_MESSAGES,
} from "@werft-ai/contracts";
import type { ReactNode } from "react";
import { OPERATIONS_MESSAGES } from "../components/index.ts";
import { useBlockText } from "./text.ts";

/**
 * A running session whose workspace the worker could not checkpoint keeps
 * its worker until a checkpoint lands (the Slack thread is told once).
 */
export function CheckpointHeld({
  session,
}: {
  readonly session: SessionDetailData;
}) {
  const { t } = useBlockText();
  const reason = session.durability.checkpoint_pending_reason;
  const text =
    session.admission_state !== "active"
      ? null
      : reason === "workspace_too_large"
        ? t("session.checkpointHeld.tooLarge")
        : reason === "publish_failed"
          ? t("session.checkpointHeld.failed")
          : null;
  return text === null ? null : (
    <output
      data-slot="session-checkpoint-held"
      className="rounded-control border border-[var(--werft-tone-attention-border)] bg-card px-3 py-2 text-body"
    >
      {text}
    </output>
  );
}

/**
 * The session's own limit, as its usage reads it, else the budget account
 * that refused its last calls (attention.budget_owner), else the session's
 * limit that refused one at its open (attention.session_limit): one only.
 */
export function BudgetExceeded({
  usage,
  attention,
  budgetLink,
  setsBudget,
  budgetZeroSaid,
}: {
  readonly usage: SessionUsageResponse | undefined;
  readonly attention: SessionDetailData["attention"];
  readonly budgetLink: ReactNode;
  readonly setsBudget: boolean;
  readonly budgetZeroSaid: boolean;
}) {
  const { t, locale } = useBlockText();
  const refused = attention?.code === "BUDGET_EXCEEDED" ? attention : undefined;
  const owner = refused?.budget_owner;
  const reserve = refused?.budget_reserve_cost_usd;
  const left = refused?.budget_left_usd;
  const { usd } = OPERATIONS_MESSAGES[locale].format;
  const held = refused?.budget_held === true;
  // An older API answers the cost alone, without budget_short.
  const short =
    !usage?.budget_exceeded &&
    !held &&
    (refused?.budget_short === true || reserve !== undefined);
  // UTC, or none as an older API answers, keeps the UTC words.
  const zone =
    refused?.budget_time_zone === "UTC" ? undefined : refused?.budget_time_zone;
  const date = refused?.budget_lifts_on;
  const words = short
    ? BUDGET_SHORT_EVENT_MESSAGES
    : owner !== undefined && Object.hasOwn(BUDGET_ACCOUNT_EVENT_MESSAGES, owner)
      ? BUDGET_ACCOUNT_EVENT_MESSAGES[owner]
      : undefined;
  const text = usage?.budget_exceeded
    ? t("session.usage.budgetExceeded")
    : refused?.budget_zero
      ? budgetZeroSaid
        ? null
        : t("session.event.error.agentBudgetZero")
      : held
        ? t("session.event.error.budgetHeld")
        : short && reserve !== undefined && left !== undefined
          ? t(
              setsBudget
                ? "session.event.error.budgetReserve"
                : "session.usage.budgetReserveAsk",
              { cost: usd(reserve), left: usd(left) },
            )
          : words !== undefined
            ? date !== undefined
              ? t(words.dated, { date, zone: zone ?? "UTC" })
              : zone === undefined
                ? t(words.plain)
                : t(words.zoned, { zone })
            : refused?.session_limit === "spend"
              ? t("session.event.error.sessionSpend")
              : refused?.session_limit === "unknown_price_tokens"
                ? t("session.event.error.sessionUnknownPriceTokens")
                : null;
  return text === null ? null : (
    <output className="rounded-control border border-[var(--werft-tone-attention-border)] bg-card px-3 py-2 text-body">
      {text}
      {short && reserve !== undefined && budgetLink ? <> {budgetLink}</> : null}
    </output>
  );
}
