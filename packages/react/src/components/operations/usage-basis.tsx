import type { UsageSummaryScope } from "@werft-ai/contracts";
import { Text } from "@werft-ai/ui";
import type { JSX } from "react";

import type { UsageBasisMessages } from "./messages.ts";
import { Value } from "./placeholders.tsx";
import { useOperationsMessages } from "./use-messages.ts";

const DAY_MS = 86_400_000;

export interface UsageBasisProps {
  readonly scope: UsageSummaryScope;
  /** The half-open period asked for, on UTC midnights. */
  readonly period: { readonly since: string; readonly until: string };
  /** Off where the page behind says which day the figures count on. */
  readonly rule?: boolean | undefined;
  readonly className?: string | undefined;
  readonly messages?: Partial<UsageBasisMessages> | undefined;
}

/** Whose usage, which UTC days, and which day a session's figures count on. */
export function UsageBasis({
  scope,
  period,
  rule = true,
  className,
  messages: override,
}: UsageBasisProps): JSX.Element {
  const { messages } = useOperationsMessages("usageBasis", override);
  const first = period.since.slice(0, 10);
  const last = new Date(Date.parse(period.until) - DAY_MS)
    .toISOString()
    .slice(0, 10);
  return (
    <Text variant="meta" className={className}>
      {`${messages.scope[scope]} · ${first} – ${last} (UTC)${rule ? ` · ${messages.rule}` : ""}`}
    </Text>
  );
}

export interface UsageReadAtProps {
  /** GET /v1/usage/series `refreshed_at`; undefined while it is read. */
  readonly refreshedAt: string | undefined;
  readonly className?: string | undefined;
  readonly messages?: Partial<UsageBasisMessages> | undefined;
}

/** When the figures were read, in UTC, as the mockup's toolbar ends. */
export function UsageReadAt({
  refreshedAt,
  className,
  messages: override,
}: UsageReadAtProps): JSX.Element {
  const { messages } = useOperationsMessages("usageBasis", override);
  return (
    <Text variant="meta" className={className}>
      {refreshedAt ? (
        messages.asOf(refreshedAt)
      ) : (
        <Value loading width="9rem">
          {null}
        </Value>
      )}
    </Text>
  );
}
