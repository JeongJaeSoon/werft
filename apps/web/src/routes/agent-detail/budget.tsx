import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ApiError, isApiError, unwrap } from "@werft-ai/client";
import type {
  AgentBudgetLimit,
  AgentBudgetLimitResponse,
  AgentBudgetUsage,
  PutAgentBudgetLimitResponse,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { OPERATIONS_MESSAGES } from "@werft-ai/react/components";
import {
  Alert,
  AlertDescription,
  Button,
  FieldError,
  Input,
  Meter,
  RowList,
  SettingRow,
  SettingsSection,
  Skeleton,
  StatusText,
  Text,
  Link as TextLink,
} from "@werft-ai/ui";
import { type FormEvent, useId, useRef, useState } from "react";
import { queryKeysOf } from "../../api/queries.ts";
import { refusalText, useHasPermission, useRole } from "../../auth/guard.tsx";
import { LoadFailure } from "../../components/load-failure.tsx";
import { type Outcome, OutcomeLine } from "../../components/outcome.tsx";
import { type Locale, useI18n } from "../../i18n/i18n.tsx";

export type BudgetPart = "cost_usd" | "tokens";
type Drafts = Partial<Record<BudgetPart, string>>;

const PARTS: readonly BudgetPart[] = ["cost_usd", "tokens"];
// Each key whole, so the catalog check sees it read.
const COPY = {
  cost_usd: {
    spent: "agentBudget.spent.cost",
    title: "agentBudget.cost.title",
    hint: "agentBudget.cost.hint",
    invalid: "agentBudget.cost.invalid",
  },
  tokens: {
    spent: "agentBudget.spent.tokens",
    title: "agentBudget.tokens.title",
    hint: "agentBudget.tokens.hint",
    invalid: "agentBudget.tokens.invalid",
  },
} as const;
// The API's bounds: cost fits the ledger's numeric(14, 6).
export const BUDGET_MAX: Record<BudgetPart, number> = {
  cost_usd: 99_999_999,
  tokens: Number.MAX_SAFE_INTEGER,
};
const PATTERN: Record<BudgetPart, RegExp> = {
  cost_usd: /^\d+(\.\d{1,6})?$/,
  tokens: /^\d+$/,
};

/** Empty is no limit on that part; undefined is text the API would refuse. */
export function budgetPartOf(
  part: BudgetPart,
  text: string,
): number | null | undefined {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  if (!PATTERN[part].test(trimmed)) return undefined;
  const value = Number(trimmed);
  return value <= BUDGET_MAX[part] ? value : undefined;
}

export const budgetTextOf = (value: number | null) =>
  value === null ? "" : `${value}`;

// The ledger's scale: micro-dollars, whole tokens.
const SCALE: Record<BudgetPart, number> = { cost_usd: 1_000_000, tokens: 1 };

/** Floored, so a share short of the stop never reads as it; null: a limit of 0. */
export function budgetPercentOf(
  part: BudgetPart,
  spent: number,
  limit: number,
): number | null {
  const units = (value: number) => BigInt(Math.round(value * SCALE[part]));
  const of = units(limit);
  return of === 0n ? null : Number((units(spent) * 100n) / of);
}

export type BudgetState = "ok" | "own" | "stop" | "none";
const STATE = {
  ok: { key: "agentBudget.state.ok", status: "idle" },
  own: { key: "agentBudget.state.own", status: "wait" },
  stop: { key: "agentBudget.state.stop", status: "failed" },
  none: { key: "agentBudget.state.none", status: "idle" },
} as const;

/**
 * Where the month stands: the server's stop flags read the same way, on
 * spent and reserved together, so the badge never says the agent works
 * while its calls are refused. A limit of 0 is reached by nothing at all.
 */
export function budgetStateOf(
  limit: AgentBudgetLimit,
  usage: AgentBudgetUsage,
): BudgetState {
  const shares = PARTS.flatMap((part) => {
    const of = limit[part];
    if (of === null) return [];
    const held = usage[part].spent + usage[part].reserved;
    return [budgetPercentOf(part, held, of) ?? 100];
  });
  if (shares.length === 0) return "none";
  const top = Math.max(...shares);
  if (top >= 100) return "stop";
  return top >= usage.agent_stop_percent ? "own" : "ok";
}

/** How far this month's spend is toward the nearer limit; null without one. */
export function budgetShareOf(
  limit: AgentBudgetLimit,
  usage: AgentBudgetUsage,
): number | null {
  const shares = PARTS.flatMap((part) => {
    const of = limit[part];
    return of === null
      ? []
      : [budgetPercentOf(part, usage[part].spent, of) ?? 100];
  });
  return shares.length === 0 ? null : Math.max(...shares);
}

const budgetKey = (client: Parameters<typeof queryKeysOf>[0], id: string) =>
  [...queryKeysOf(client).agent(id), "budget-limit"] as const;

/** GET /v1/agents/{id}/budget-limit: workspace managers and the agent's admins. */
export function useAgentBudget(agentId: string) {
  const { client } = useWerft();
  return useQuery({
    queryKey: budgetKey(client, agentId),
    queryFn: () =>
      unwrap(
        client.GET("/v1/agents/{id}/budget-limit", {
          params: { path: { id: agentId } },
        }),
      ),
    retry: false,
  });
}

function amountOf(part: BudgetPart, value: number, locale: Locale) {
  return part === "cost_usd"
    ? OPERATIONS_MESSAGES[locale].format.usd(value)
    : new Intl.NumberFormat(locale, {
        notation: "compact",
        maximumFractionDigits: 1,
      }).format(value);
}

/** The month's first day and the next one's; the dates are the budget time zone's calendar days. */
function periodOf(start: string, locale: Locale) {
  const first = new Date(`${start}T00:00:00Z`);
  const next = new Date(
    Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 1),
  );
  const format = (options: Intl.DateTimeFormatOptions, date: Date) =>
    new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" }).format(
      date,
    );
  return {
    month: format({ month: "long" }, first),
    next: format({ month: "long", day: "numeric" }, next),
  };
}

/** One part's spend this month: a meter toward its limit, then the figures. */
function Spent({
  part,
  usage,
  limit,
}: {
  readonly part: BudgetPart;
  readonly usage: AgentBudgetUsage;
  readonly limit: number | null;
}) {
  const { t, locale } = useI18n();
  const spent = usage[part].spent;
  const percent =
    limit === null ? null : (budgetPercentOf(part, spent, limit) ?? 100);
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1 sm:justify-end">
      {limit === null || percent === null ? null : (
        <span className="inline-flex items-center gap-2">
          <Meter
            className="w-20 sm:w-30"
            value={spent}
            max={limit}
            label={t("agentBudget.spent.meter", { part: t(COPY[part].spent) })}
            tone={percent >= usage.agent_stop_percent ? "caution" : undefined}
          />
          <Text as="span" variant="meta" className="tabular-nums">
            {`${percent}%`}
          </Text>
        </span>
      )}
      <Text as="span" className="whitespace-nowrap tabular-nums">
        {t("agentBudget.spent.of", {
          spent: amountOf(part, spent, locale),
          limit:
            limit === null
              ? t("agentBudget.notSet")
              : amountOf(part, limit, locale),
        })}
      </Text>
    </span>
  );
}

/**
 * What to do about work the budget stopped. Whoever sets budgets sees what is
 * spent of it and the way there; anyone else no amount, and whom to ask.
 */
export function BudgetStopHelp({ agentId }: { readonly agentId: string }) {
  const { t } = useI18n();
  return useHasPermission("agent.budget.manage") ? (
    <BudgetToRaise agentId={agentId} />
  ) : (
    <Text variant="sub">{t("agentBudget.stop.ask")}</Text>
  );
}

function BudgetToRaise({ agentId }: { readonly agentId: string }) {
  const { t } = useI18n();
  const { data } = useAgentBudget(agentId);
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
      {PARTS.map((part) =>
        data === undefined || data.limit[part] === null ? null : (
          <Spent
            key={part}
            part={part}
            usage={data.usage}
            limit={data.limit[part]}
          />
        ),
      )}
      <TextLink asChild>
        <Link
          to="/agents/$id"
          params={{ id: agentId }}
          search={{ tab: "settings" }}
        >
          {t("agentBudget.stop.raise")}
        </Link>
      </TextLink>
    </div>
  );
}

/**
 * The agent's monthly budget: what it spent this month and the two limits.
 * A workspace manager sets them here; the agent's admins see the same rows
 * with the limits as plain values. Anyone else is refused the read, and the
 * section is left out.
 */
export function AgentBudget({ agentId }: { readonly agentId: string }) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const role = useRole();
  const sets = useHasPermission("agent.budget.manage");
  const id = useId();
  const key = budgetKey(client, agentId);
  const read = useAgentBudget(agentId);
  // Untouched, a field follows the server's value as it refreshes.
  const [drafts, setDrafts] = useState<Drafts>({});
  // The revision the draft was typed over, taken at its first edit: a
  // refetch while typing would otherwise replace a change this tab never
  // showed.
  const [draftBase, setDraftBase] = useState<{
    revision: string | null;
  } | null>(null);
  const [errors, setErrors] = useState<Partial<Record<BudgetPart, string>>>({});
  const inputs = useRef<Partial<Record<BudgetPart, HTMLInputElement | null>>>(
    {},
  );

  const save = useMutation<
    PutAgentBudgetLimitResponse,
    ApiError,
    AgentBudgetLimit & { expected_revision: string | null }
  >({
    mutationFn: (body) =>
      unwrap(
        client.PUT("/v1/agents/{id}/budget-limit", {
          params: {
            path: { id: agentId },
            header: { "Idempotency-Key": crypto.randomUUID() },
          },
          body,
        }),
      ),
    onSuccess: async (answer) => {
      queryClient.setQueryData<AgentBudgetLimitResponse>(key, (current) =>
        current === undefined
          ? current
          : { ...current, limit: answer.limit, revision: answer.revision },
      );
      setDrafts({});
      setDraftBase(null);
      setOutcome({
        kind: "notice",
        text: t(
          answer.receipt_id === null
            ? "agentBudget.unchanged"
            : "agentBudget.saved",
        ),
      });
      // Read it back: the stop judgment moves with the limit.
      await queryClient.invalidateQueries({ queryKey: key });
    },
    onError: async (error) => {
      if (isApiError(error, "REVISION_CONFLICT")) {
        // Saved elsewhere since this was read: what was typed is dropped so
        // it is typed again over the new values, not saved over them.
        setDrafts({});
        setDraftBase(null);
        setErrors({});
        await queryClient.invalidateQueries({ queryKey: key });
        setOutcome({ kind: "error", text: t("agentBudget.conflict") });
        return;
      }
      setOutcome({
        kind: "error",
        text: refusalText(t, error, "agent.budget.manage", role),
      });
    },
  });

  const title = t("agentBudget.title");
  if (!read.data) {
    // Not one of its readers, or an API from before agent budgets.
    if (
      isApiError(read.error, "FORBIDDEN") ||
      isApiError(read.error, "NOT_FOUND")
    )
      return null;
    return (
      <SettingsSection title={title} description={t("agentBudget.description")}>
        {read.error ? (
          <LoadFailure error={read.error} onRetry={() => void read.refetch()} />
        ) : (
          <Skeleton width="50%" label={t("status.loading.title")} />
        )}
      </SettingsSection>
    );
  }

  const { limit: saved, revision: revisionNow, usage } = read.data;
  const typed = (part: BudgetPart) => drafts[part] ?? budgetTextOf(saved[part]);
  const parsed = Object.fromEntries(
    PARTS.map((part) => [part, budgetPartOf(part, typed(part))]),
  ) as Record<BudgetPart, number | null | undefined>;
  const changed = PARTS.some((part) => parsed[part] !== saved[part]);
  const state = budgetStateOf(saved, usage);
  const period = periodOf(usage.period_start, locale);
  const reserved = (part: BudgetPart) =>
    saved[part] === null || usage[part].reserved === 0 ? null : (
      <Text as="span" variant="meta">
        {t("agentBudget.spent.reserved", {
          amount: amountOf(part, usage[part].reserved, locale),
        })}
      </Text>
    );
  // Beside the title and badge a phone has no room: the figures go under them.
  const spentSlots = (part: BudgetPart) => {
    const figures = <Spent part={part} usage={usage} limit={saved[part]} />;
    return {
      meta: (
        <>
          <span className="block sm:hidden">{figures}</span>
          {reserved(part)}
        </>
      ),
      actions: <span className="hidden sm:contents">{figures}</span>,
    };
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (save.isPending || !changed) return;
    const invalid = PARTS.filter((part) => parsed[part] === undefined);
    if (invalid.length > 0) {
      setErrors(
        Object.fromEntries(
          invalid.map((part) => [
            part,
            t(COPY[part].invalid, {
              max: new Intl.NumberFormat(locale).format(BUDGET_MAX[part]),
            }),
          ]),
        ),
      );
      inputs.current[invalid[0] as BudgetPart]?.focus();
      return;
    }
    setErrors({});
    setOutcome(null);
    save.mutate({
      cost_usd: parsed.cost_usd ?? null,
      tokens: parsed.tokens ?? null,
      // Null is a revision too: no limit was set when the draft began.
      expected_revision: draftBase === null ? revisionNow : draftBase.revision,
    });
  };

  const limitRow = (part: BudgetPart) => {
    const copy = COPY[part];
    if (!sets) {
      const value = saved[part];
      return (
        <SettingRow
          key={part}
          title={t(copy.title)}
          description={t(copy.hint)}
          actions={
            <Text as="span" className="whitespace-nowrap tabular-nums">
              {value === null
                ? t("agentBudget.notSet")
                : part === "cost_usd"
                  ? amountOf(part, value, locale)
                  : `${new Intl.NumberFormat(locale).format(value)} ${t("agentBudget.tokensUnit")}`}
            </Text>
          }
        />
      );
    }
    const error = errors[part];
    return (
      <SettingRow
        key={part}
        title={t(copy.title)}
        description={t(copy.hint)}
        meta={<FieldError id={`${id}-${part}-error`}>{error}</FieldError>}
        control={
          <Input
            ref={(element) => {
              inputs.current[part] = element;
            }}
            id={`${id}-${part}`}
            className="w-32 text-right tabular-nums sm:w-40"
            name={part}
            inputMode={part === "tokens" ? "numeric" : "decimal"}
            autoComplete="off"
            placeholder={t("agentBudget.notSet")}
            value={typed(part)}
            aria-invalid={error !== undefined || undefined}
            aria-describedby={
              error === undefined ? undefined : `${id}-${part}-error`
            }
            onChange={(event) => {
              const text = event.target.value;
              if (draftBase === null) setDraftBase({ revision: revisionNow });
              setDrafts((current) => ({ ...current, [part]: text }));
              setErrors(({ [part]: _gone, ...rest }) => rest);
            }}
          />
        }
      />
    );
  };

  return (
    <SettingsSection
      title={title}
      description={t("agentBudget.description")}
      onSubmit={sets ? submit : undefined}
      foot={
        sets ? (
          <>
            <Text as="span" variant="meta">
              {changed ? t("agentBudget.pending") : t("agentBudget.clean")}
            </Text>
            {/* aria-disabled, not disabled: Enter on it keeps the focus there. */}
            <Button
              type="submit"
              size="sm"
              aria-disabled={save.isPending || !changed || undefined}
            >
              {save.isPending ? t("settings.saving") : t("settings.save")}
            </Button>
          </>
        ) : undefined
      }
    >
      <OutcomeLine outcome={outcome} live />
      {state === "none" ? (
        <Alert>
          <AlertDescription>{t("agentBudget.none")}</AlertDescription>
        </Alert>
      ) : null}
      {/* Not the section's `rows`: the note goes under them, as in the design. */}
      <RowList variant="joined" aria-label={title}>
        <SettingRow
          title={t(COPY.cost_usd.spent)}
          badge={
            <Text as="span" variant="meta">
              <span className="sr-only">{t("agentBudget.state.label")}: </span>
              <StatusText status={STATE[state].status}>
                {t(STATE[state].key)}
              </StatusText>
            </Text>
          }
          description={t("agentBudget.spent.period", {
            ...period,
            zone: usage.time_zone,
          })}
          {...spentSlots("cost_usd")}
        />
        <SettingRow
          title={t(COPY.tokens.spent)}
          description={t("agentBudget.spent.tokensHint")}
          {...spentSlots("tokens")}
        />
        {PARTS.map(limitRow)}
      </RowList>
      <Text as="p" variant="meta">
        {t("agentBudget.note", { percent: usage.agent_stop_percent })}
      </Text>
    </SettingsSection>
  );
}
