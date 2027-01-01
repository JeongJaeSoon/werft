import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  type ApiClient,
  type ApiError,
  isApiError,
  unwrap,
} from "@werft-ai/client";
import type {
  Agent,
  AgentBudgetLimit,
  AgentBudgetLimitResponse,
  AgentBudgetUsage,
  PutAgentBudgetLimitResponse,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { OPERATIONS_MESSAGES } from "@werft-ai/react/components";
import {
  Button,
  Code,
  ConfirmDialog,
  EmptyState,
  FieldError,
  Input,
  Meter,
  PageHeadPart,
  RowList,
  SettingRow,
  SettingsSection,
  Skeleton,
  StatusText,
  Text,
} from "@werft-ai/ui";
import { type FormEvent, type ReactNode, useId, useState } from "react";
import { agentSummariesQuery, queryKeysOf } from "../../api/queries.ts";
import { resendHeaders } from "../../api/retry.ts";
import { refusalText, useHasPermission, useRole } from "../../auth/guard.tsx";
import { AgentBudgetLink } from "../../components/budget-zero.tsx";
import { LoadFailure } from "../../components/load-failure.tsx";
import { type Outcome, OutcomeLine } from "../../components/outcome.tsx";
import { type Locale, type Translate, useI18n } from "../../i18n/i18n.tsx";

/** The API's bound: the ledger keeps a cost as numeric(14, 6). */
export const BUDGET_USD_MAX = 99_999_999;

/** What a person typed as an amount; null is text to correct. */
export function budgetUsdOf(text: string): number | null {
  const digits = text.trim().replace(/^\$/, "").replaceAll(",", "");
  if (!/^\d+(\.\d{1,2})?$/.test(digits)) return null;
  const value = Number(digits);
  return value <= BUDGET_USD_MAX ? value : null;
}

/** An amount as the field shows it: cents, or every decimal the API kept. */
export function budgetTextOf(usd: number): string {
  const cents = usd.toFixed(2);
  return Number(cents) === usd ? cents : `${usd}`;
}

/** Floored, so a share short of the stop never reads as it; null at $0. */
export function budgetPercentOf(spent: number, limit: number): number | null {
  const micros = (usd: number) => BigInt(Math.round(usd * 1_000_000));
  const of = micros(limit);
  return of === 0n ? null : Number((micros(spent) * 100n) / of);
}

/** From here the budget is called nearly used, as the home channel is told. */
export const BUDGET_NEAR_PERCENT = 80;

export const BUDGET_STATE = {
  ok: { key: "agentBudget.state.ok", status: "idle" },
  near: { key: "agentBudget.state.near", status: "idle" },
  stop: { key: "agentBudget.state.stop", status: "failed" },
  zero: { key: "budgetZero.state", status: "wait" },
} as const;

/**
 * Where the month stands. Whether the agent is stopped is the server's to
 * say: a share of the budget alone does not tell it. An older server says a
 * stop with some of the budget left in `short_of_percent` only.
 */
export function budgetStateOf(
  limit: AgentBudgetLimit,
  usage: AgentBudgetUsage,
): keyof typeof BUDGET_STATE {
  const percent = budgetPercentOf(usage.cost_usd.spent, limit.cost_usd);
  if (percent === null) return "zero";
  if (usage.cost_usd.stopped || usage.short_of_percent === 100) return "stop";
  return percent >= BUDGET_NEAR_PERCENT ? "near" : "ok";
}

/** Why work has stopped where what was spent does not show it, else null. */
export function budgetStopWhy(
  t: Translate,
  limit: AgentBudgetLimit,
  usage: AgentBudgetUsage,
): string | null {
  if (budgetStateOf(limit, usage) !== "stop") return null;
  if ((budgetPercentOf(usage.cost_usd.spent, limit.cost_usd) ?? 0) >= 100)
    return null;
  return t(
    usage.short_of_percent === 100
      ? "agentBudget.why.shortStop"
      : "agentBudget.why.held",
  );
}

const budgetKey = (client: ApiClient, id: string) =>
  [...queryKeysOf(client).agent(id), "budget-limit"] as const;

/** GET /v1/agents/{id}/budget-limit: workspace owners and the agent's managers. */
export const agentBudgetQuery = (client: ApiClient, agentId: string) => ({
  queryKey: budgetKey(client, agentId),
  queryFn: () =>
    unwrap(
      client.GET("/v1/agents/{id}/budget-limit", {
        params: { path: { id: agentId } },
      }),
    ),
  retry: false as const,
});

export function useAgentBudget(agentId: string) {
  const { client } = useWerft();
  return useQuery(agentBudgetQuery(client, agentId));
}

/** The reader is not one of the budget's, or the API is from before it. */
export const budgetWithheld = (read: ReturnType<typeof useAgentBudget>) =>
  !read.data &&
  (isApiError(read.error, "FORBIDDEN") || isApiError(read.error, "NOT_FOUND"));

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

/** This month's spend: a meter toward the budget, none at $0, then the figures. */
function Spent({
  usage,
  limit,
}: {
  readonly usage: AgentBudgetUsage;
  readonly limit: number;
}) {
  const { t, locale } = useI18n();
  const { usd } = OPERATIONS_MESSAGES[locale].format;
  const { spent } = usage.cost_usd;
  const percent = budgetPercentOf(spent, limit);
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1 sm:justify-end">
      {percent === null ? null : (
        <span className="inline-flex items-center gap-2">
          <Meter
            className="w-20 sm:w-30"
            value={spent}
            max={limit}
            label={t("agentBudget.spent.meter")}
            tone={percent >= BUDGET_NEAR_PERCENT ? "caution" : undefined}
          />
          <Text as="span" variant="meta" className="tabular-nums">
            {`${percent}%`}
          </Text>
        </span>
      )}
      <Text as="span" className="whitespace-nowrap tabular-nums">
        {t("agentBudget.spent.of", { spent: usd(spent), limit: usd(limit) })}
      </Text>
    </span>
  );
}

/**
 * Whether the workspace has converted cost this month, this agent's or
 * another's. An API older than the field tells only this agent's.
 */
export const splitsSpend = ({
  cost_usd: { converted = 0, converted_in_workspace },
}: AgentBudgetUsage) => converted_in_workspace ?? converted > 0;

/** What billed and unbilled calls took apart, $0 included. */
function SpendSplit({ usage }: { readonly usage: AgentBudgetUsage }) {
  const { t, locale } = useI18n();
  const { usd } = OPERATIONS_MESSAGES[locale].format;
  const { spent, billed, converted = 0 } = usage.cost_usd;
  if (!splitsSpend(usage)) return null;
  return (
    <Text as="span" variant="meta" className="tabular-nums">
      {`${t("budgetSpend.billed")} ${usd(billed ?? spent - converted)} · ${t("budgetSpend.converted")} ${usd(converted)}`}
    </Text>
  );
}

/** Asked before a budget goes to $0: what stops, the open sessions counted. */
function ToZeroDialog({
  agent,
  open,
  onClose,
  onConfirm,
}: {
  readonly agent: Pick<Agent, "id" | "name">;
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onConfirm: () => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const summaries = useQuery({
    ...agentSummariesQuery(client, [agent.id]),
    enabled: open,
  });
  const counts = summaries.data?.items.find(
    (item) => item.id === agent.id,
  )?.summary;
  const sessions = counts ? counts.running_count + counts.needs_input_count : 0;
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={t("agentBudget.toZero.title", { agent: agent.name })}
      consequence={
        <>
          <span className="block">{t("agentBudget.toZero.stops")}</span>
          {sessions > 0 ? (
            <span className="block">
              {t("agentBudget.toZero.sessions", { count: sessions })}
            </span>
          ) : null}
          <span className="block">{t("agentBudget.toZero.back")}</span>
        </>
      }
      confirmLabel={t("agentBudget.toZero.confirm")}
      cancelLabel={t("common.cancel")}
      tone="danger"
      onConfirm={onConfirm}
    />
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
  const { data } = useAgentBudget(agentId);
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
      {data ? <Spent usage={data.usage} limit={data.limit.cost_usd} /> : null}
      <AgentBudgetLink agentId={agentId} />
    </div>
  );
}

/**
 * The agent's monthly budget: what it spent this month and the amount. A
 * workspace owner sets it here; the agent's managers see it as a plain value.
 * Anyone else is refused the read, and the section is left out.
 */
export function AgentBudget({
  agent,
  about,
}: {
  readonly agent: Pick<Agent, "id" | "name">;
  /** What the budget pays for and stops, where that is not one agent's own work. */
  readonly about?: string;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const { usd } = OPERATIONS_MESSAGES[locale].format;
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const role = useRole();
  const sets = useHasPermission("agent.budget.manage");
  const key = budgetKey(client, agent.id);
  const read = useAgentBudget(agent.id);
  // Untouched, the field follows the server's value as it refreshes. The
  // revision is the one the draft was typed over: a refetch while typing
  // would otherwise replace a change this tab never showed.
  const [draft, setDraft] = useState<{
    text: string;
    revision: string | null;
  } | null>(null);
  const [error, setError] = useState<string>();
  const [toZero, setToZero] = useState(false);
  const formId = useId();

  const save = useMutation<
    PutAgentBudgetLimitResponse,
    ApiError,
    AgentBudgetLimit & { expected_revision: string | null }
  >({
    mutationFn: (body) =>
      unwrap(
        client.PUT("/v1/agents/{id}/budget-limit", {
          params: { path: { id: agent.id } },
          headers: resendHeaders(),
          body,
        }),
      ),
    onSuccess: async (answer) => {
      queryClient.setQueryData<AgentBudgetLimitResponse>(key, (current) =>
        current === undefined
          ? current
          : { ...current, limit: answer.limit, revision: answer.revision },
      );
      setDraft(null);
      setOutcome({
        kind: "notice",
        text: t(
          answer.receipt_id === null
            ? "agentBudget.unchanged"
            : "agentBudget.saved",
        ),
      });
      // Read back: the stop judgment moves with the budget, and every screen
      // of the agent says whether it still waits for one.
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: key }),
        queryClient.invalidateQueries({ queryKey: queryKeysOf(client).agents }),
      ]);
    },
    onError: async (failure) => {
      if (isApiError(failure, "REVISION_CONFLICT")) {
        // Saved elsewhere since this was read: what was typed is dropped so
        // it is typed again over the new value, not saved over it.
        setDraft(null);
        setError(undefined);
        await queryClient.invalidateQueries({ queryKey: key });
        setOutcome({ kind: "error", text: t("agentBudget.conflict") });
        return;
      }
      setOutcome({
        kind: "error",
        text: refusalText(t, failure, "agent.budget.manage", role),
      });
    },
  });

  const title = t("agentBudget.title");
  // The same while it loads, so the section is not drawn anew after.
  const framed = (section: ReactNode, onSubmit?: (event: FormEvent) => void) =>
    sets ? (
      <form id={formId} onSubmit={onSubmit} noValidate>
        {section}
      </form>
    ) : (
      section
    );
  if (!read.data) {
    if (budgetWithheld(read))
      return <EmptyState framed size="sm" title={t("agent.onlyManagers")} />;
    return framed(
      <SettingsSection title={title} description={about}>
        {read.error ? (
          <LoadFailure error={read.error} onRetry={() => void read.refetch()} />
        ) : (
          <Skeleton width="50%" label={t("status.loading.title")} />
        )}
      </SettingsSection>,
    );
  }

  const { limit, revision, usage, unpriced_model: unpriced } = read.data;
  const saved = limit.cost_usd;
  const typed = draft?.text ?? budgetTextOf(saved);
  // Text left as it stood is no change, whatever its decimals.
  const next = typed === budgetTextOf(saved) ? saved : budgetUsdOf(typed);
  const changed = next !== saved;
  const call = read.data.turn_call_usd ?? null;
  // At most this, not under it: a call that would use up the budget is refused.
  const small = next && call !== null && next <= call ? call : null;
  const standing = budgetStateOf(limit, usage);
  const state = BUDGET_STATE[standing];
  const why = budgetStopWhy(t, limit, usage);
  const { reserved } = usage.cost_usd;
  const figures = <Spent usage={usage} limit={saved} />;

  const store = (cost_usd: number) =>
    save.mutate({
      cost_usd,
      // Null is a revision too: no budget was set when the draft began.
      expected_revision: draft === null ? revision : draft.revision,
    });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (save.isPending || !changed) return;
    if (next === null) {
      setError(
        t("agentBudget.amount.invalid", {
          max: new Intl.NumberFormat(locale).format(BUDGET_USD_MAX),
        }),
      );
      return;
    }
    setError(undefined);
    setOutcome(null);
    if (next === 0) setToZero(true);
    else store(next);
  };

  const saveButton = (
    // aria-disabled, not disabled: Enter on it keeps the focus there.
    <Button
      type="submit"
      form={formId}
      aria-disabled={save.isPending || !changed || undefined}
      busy={save.isPending && t("settings.saving")}
    >
      {t("settings.save")}
    </Button>
  );

  return framed(
    <SettingsSection title={title} description={about}>
      <OutcomeLine outcome={outcome} live />
      {/* Not the section's `rows`: the notes go under them, as in the design. */}
      <RowList variant="joined" aria-label={title}>
        <SettingRow
          title={t("agentBudget.spent")}
          badge={
            standing === "ok" ? null : (
              <Text as="span" variant="meta">
                <span className="sr-only">
                  {t("agentBudget.state.label")}:{" "}
                </span>
                <StatusText status={state.status}>{t(state.key)}</StatusText>
              </Text>
            )
          }
          description={t("agentBudget.spent.period", {
            ...periodOf(usage.period_start, locale),
            zone: usage.time_zone,
          })}
          meta={
            <>
              {/* Beside the title and state a phone has no room. */}
              <span className="block sm:hidden">{figures}</span>
              {why === null ? null : (
                <Text as="span" variant="sub">
                  {why}
                </Text>
              )}
              <SpendSplit usage={usage} />
              {reserved === 0 ? null : (
                <Text as="span" variant="meta">
                  {t("agentBudget.spent.reserved", { amount: usd(reserved) })}
                </Text>
              )}
            </>
          }
          actions={<span className="hidden sm:contents">{figures}</span>}
        />
        {sets ? (
          <SettingRow
            title={t("agentBudget.amount")}
            description={t("agentBudget.amount.hint")}
            meta={
              <>
                <FieldError>{error}</FieldError>
                {/* Mounted before it speaks, or a screen reader misses it. */}
                <Text as="span" variant="sub" role="status">
                  {small === null
                    ? null
                    : t("agentBudget.amount.small", { amount: usd(small) })}
                </Text>
              </>
            }
            control={
              <Input
                className="w-32 text-right tabular-nums sm:w-40"
                name="cost_usd"
                inputMode="decimal"
                autoComplete="off"
                value={typed}
                onChange={(event) => {
                  const text = event.target.value;
                  setDraft((current) => ({
                    text,
                    revision: current === null ? revision : current.revision,
                  }));
                  setError(undefined);
                }}
              />
            }
            actions={
              // On a page of other settings too, it stays by what it saves.
              about === undefined ? (
                <PageHeadPart at="actions">{saveButton}</PageHeadPart>
              ) : (
                saveButton
              )
            }
          />
        ) : (
          <SettingRow
            title={t("agentBudget.amount")}
            description={t("agentBudget.amount.hint")}
            actions={
              <Text as="span" className="whitespace-nowrap tabular-nums">
                {usd(saved)}
              </Text>
            }
          />
        )}
        {unpriced ? (
          <SettingRow
            title={<Code className="[overflow-wrap:anywhere]">{unpriced}</Code>}
            description={t("budgetSpend.unpriced")}
            actions={
              sets ? (
                <Button asChild variant="outline" size="sm">
                  <Link
                    to="/settings/workspace/model-connections"
                    hash="unpriced-models"
                  >
                    {t("budgetSpend.setRates")}
                  </Link>
                </Button>
              ) : undefined
            }
          />
        ) : null}
      </RowList>
      {about === undefined ? (
        <Text as="p" variant="meta">
          {t("agentBudget.note")}
        </Text>
      ) : null}
      {splitsSpend(usage) ? (
        <Text as="p" variant="meta">
          {t("budgetSpend.convertedNote")}
        </Text>
      ) : null}
      <ToZeroDialog
        agent={agent}
        open={toZero}
        onClose={() => setToZero(false)}
        onConfirm={() => {
          setToZero(false);
          store(0);
        }}
      />
    </SettingsSection>,
    submit,
  );
}
