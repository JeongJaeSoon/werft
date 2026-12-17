import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ApiError, isApiError, unwrap } from "@werft-ai/client";
import type {
  PutTeamBudgetLimitResponse,
  TeamBudgetLimit,
  TeamBudgetLimitResponse,
  TeamBudgetUsage,
} from "@werft-ai/contracts";
import { useKeptFailure, useWerft } from "@werft-ai/react";
import { OPERATIONS_MESSAGES } from "@werft-ai/react/components";
import {
  Alert,
  AlertDescription,
  Button,
  FieldError,
  Input,
  SettingsSection,
  Skeleton,
  StatusText,
  Text,
} from "@werft-ai/ui";
import { type FormEvent, type ReactNode, useId, useRef, useState } from "react";
import { queryKeysOf } from "../api/queries.ts";
import { permissionReason, refusalText, useRole } from "../auth/guard.tsx";
import { FormRow } from "../components/form-row.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { useNotify } from "../components/toast.tsx";
import { useI18n } from "../i18n/i18n.tsx";

type Part = keyof TeamBudgetLimit;
type Drafts = Partial<Record<Part, string>>;

const PARTS: readonly Part[] = ["cost_usd", "tokens"];
// Each key whole, so the catalog check sees it read.
const COPY = {
  cost_usd: {
    title: "teamBudget.cost.title",
    hint: "teamBudget.cost.hint",
    label: "teamBudget.cost.label",
    unit: "teamBudget.cost.unit",
    invalid: "teamBudget.cost.invalid",
  },
  tokens: {
    title: "teamBudget.tokens.title",
    hint: "teamBudget.tokens.hint",
    label: "teamBudget.tokens.label",
    unit: "teamBudget.tokens.unit",
    invalid: "teamBudget.tokens.invalid",
  },
} as const;
const STATE = {
  none: "teamBudget.state.none",
  cost: "teamBudget.state.cost",
  tokens: "teamBudget.state.tokens",
  both: "teamBudget.state.both",
} as const;
// The API's bounds: cost fits the ledger's numeric(14, 6).
const MAX: Record<Part, number> = {
  cost_usd: 99_999_999,
  tokens: Number.MAX_SAFE_INTEGER,
};
const PATTERN: Record<Part, RegExp> = {
  cost_usd: /^\d+(\.\d{1,6})?$/,
  tokens: /^\d+$/,
};

/** Empty is no limit on that part; undefined is text the API would refuse. */
export function budgetPartOf(
  part: Part,
  text: string,
): number | null | undefined {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  if (!PATTERN[part].test(trimmed)) return undefined;
  const value = Number(trimmed);
  return value <= MAX[part] ? value : undefined;
}

const textOf = (value: number | null) => (value === null ? "" : `${value}`);

// The ledger's scale: micro-dollars, whole tokens.
const SCALE: Record<Part, number> = { cost_usd: 1_000_000, tokens: 1 };

/** Floored, so a share short of the stop never reads as it; null: a limit of 0. */
export function budgetPercentOf(
  part: Part,
  spent: number,
  limit: number,
): number | null {
  const units = (value: number) => BigInt(Math.round(value * SCALE[part]));
  const of = units(limit);
  return of === 0n ? null : Number((units(spent) * 100n) / of);
}

/**
 * What one part spent this month and its share of the limit. Whether the
 * agent's own work stopped is the server's judgment, on spent and reserved
 * together; shown in words beside the dot, never by colour alone.
 */
function PartUsage({
  part,
  usage,
  limit,
}: {
  readonly part: Part;
  readonly usage: TeamBudgetUsage;
  readonly limit: number | null;
}) {
  const { t, locale } = useI18n();
  const figures = usage[part];
  const amount = (value: number) =>
    part === "cost_usd"
      ? OPERATIONS_MESSAGES[locale].format.usd(value)
      : `${new Intl.NumberFormat(locale).format(value)} ${t(COPY.tokens.unit)}`;
  const percent =
    limit === null ? null : budgetPercentOf(part, figures.spent, limit);
  return (
    <div
      data-slot="team-budget-usage"
      data-part={part}
      className="mt-1 flex flex-col gap-1"
    >
      <Text as="p" variant="meta">
        {t("teamBudget.usage.spent", { amount: amount(figures.spent) })}
        {percent === null
          ? null
          : ` · ${t("teamBudget.usage.percent", { percent })}`}
      </Text>
      {figures.agent_stopped ? (
        <Text as="p" variant="meta">
          <StatusText status="failed" className="items-start whitespace-normal">
            {t("teamBudget.usage.stopped", {
              percent: usage.agent_stop_percent,
            })}
          </StatusText>
        </Text>
      ) : null}
      {figures.agent_stopped !== null && figures.reserved > 0 ? (
        <Text as="p" variant="meta">
          {t("teamBudget.usage.reserved", {
            amount: amount(figures.reserved),
          })}
        </Text>
      ) : null}
    </div>
  );
}

function stateOf(limit: TeamBudgetLimit): keyof typeof STATE {
  if (limit.cost_usd === null) return limit.tokens === null ? "none" : "tokens";
  return limit.tokens === null ? "cost" : "both";
}

const budgetKey = (client: Parameters<typeof queryKeysOf>[0], teamId: string) =>
  [...queryKeysOf(client).team(teamId), "budget-limit"] as const;

/**
 * A team's monthly budget limit, for those who manage teams: the API lets no
 * one else read it, the team's own members included.
 */
export function TeamBudget({ teamId }: { readonly teamId: string }) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const notify = useNotify();
  const role = useRole();
  const id = useId();
  const key = budgetKey(client, teamId);
  const read = useQuery({
    queryKey: key,
    queryFn: () =>
      unwrap(
        client.GET("/v1/teams/{team_id}/budget-limit", {
          params: { path: { team_id: teamId } },
        }),
      ),
    retry: false,
  });
  const failure = useKeptFailure(read, teamId);
  // Untouched, a field follows the server's value as it refreshes.
  const [drafts, setDrafts] = useState<Drafts>({});
  // The revision the draft was typed over, taken at its first edit: a
  // refetch while typing (a tab coming back into focus) moves the read's
  // revision, and sending that would replace a change this tab never showed.
  const [draftBase, setDraftBase] = useState<{
    revision: string | null | undefined;
  } | null>(null);
  const [errors, setErrors] = useState<Partial<Record<Part, string>>>({});
  const inputs = useRef<Partial<Record<Part, HTMLInputElement | null>>>({});

  const save = useMutation<
    PutTeamBudgetLimitResponse,
    ApiError,
    TeamBudgetLimit & { expected_revision?: string | null }
  >({
    mutationFn: (body) =>
      unwrap(
        client.PUT("/v1/teams/{team_id}/budget-limit", {
          params: {
            path: { team_id: teamId },
            header: { "Idempotency-Key": crypto.randomUUID() },
          },
          body,
        }),
      ),
    onSuccess: async (answer) => {
      queryClient.setQueryData<TeamBudgetLimitResponse>(key, (current) =>
        current === undefined
          ? current
          : { ...current, limit: answer.limit, revision: answer.revision },
      );
      setDrafts({});
      setDraftBase(null);
      notify(
        t(
          answer.receipt_id === null
            ? "teamBudget.unchanged"
            : "teamBudget.saved",
        ),
      );
      // Read it back: the form shows what the server now holds.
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
        notify(t("teamBudget.conflict"), { tone: "error", persistent: true });
        return;
      }
      notify(refusalText(t, error, "team.manage", role), {
        tone: "error",
        persistent: true,
      });
    },
  });

  const usage = read.data?.usage;
  const zone =
    usage?.time_zone === undefined || usage.time_zone === "UTC"
      ? undefined
      : usage.time_zone;
  const monthText =
    zone === undefined
      ? t("teamBudget.description")
      : t("teamBudget.descriptionZoned", { zone });
  const description =
    usage === undefined
      ? monthText
      : [
          monthText,
          t("teamBudget.stopAt", { percent: usage.agent_stop_percent }),
        ].join(locale === "ja" ? "" : " ");
  const section = (
    body: ReactNode,
    foot?: ReactNode,
    submit?: (event: FormEvent) => void,
  ) => (
    <SettingsSection
      title={t("teamBudget.title")}
      titleAs="h3"
      description={description}
      onSubmit={submit}
      foot={foot}
    >
      {body}
    </SettingsSection>
  );

  if (!read.data) {
    if (isApiError(failure, "FORBIDDEN")) {
      return section(
        <Alert variant="red" role="alert">
          <AlertDescription>
            {permissionReason(t, "team.manage", role)}
          </AlertDescription>
        </Alert>,
      );
    }
    if (failure)
      return section(
        <LoadFailure error={failure} onRetry={() => void read.refetch()} />,
      );
    return section(<Skeleton width="50%" label={t("status.loading.title")} />);
  }

  const saved = read.data.limit;
  const revisionNow = read.data.revision;
  const typed = (part: Part) => drafts[part] ?? textOf(saved[part]);
  const parsed = Object.fromEntries(
    PARTS.map((part) => [part, budgetPartOf(part, typed(part))]),
  ) as Record<Part, number | null | undefined>;
  const changed = PARTS.some((part) => parsed[part] !== saved[part]);
  const state = stateOf(saved);
  const maxText = (part: Part) =>
    new Intl.NumberFormat(locale).format(MAX[part]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (save.isPending || !changed) return;
    const invalid = PARTS.filter((part) => parsed[part] === undefined);
    if (invalid.length > 0) {
      setErrors(
        Object.fromEntries(
          invalid.map((part) => [
            part,
            t(COPY[part].invalid, { max: maxText(part) }),
          ]),
        ),
      );
      inputs.current[invalid[0] as Part]?.focus();
      return;
    }
    setErrors({});
    const revision = draftBase?.revision;
    save.mutate({
      cost_usd: parsed.cost_usd ?? null,
      tokens: parsed.tokens ?? null,
      // An older API reads no revision: the save then replaces as before.
      ...(revision === undefined ? {} : { expected_revision: revision }),
    });
  };

  return section(
    <>
      <div className="flex flex-col gap-1">
        <Text as="div" variant="meta">
          <span className="sr-only">{t("teamBudget.state.label")}: </span>
          <StatusText status={state === "none" ? "wait" : "done"}>
            {t(STATE[state])}
          </StatusText>
        </Text>
        {state === "none" ? (
          <Alert variant="amber">
            <AlertDescription>{t("teamBudget.noneWarning")}</AlertDescription>
          </Alert>
        ) : null}
        {usage === undefined ? null : (
          <Text as="p" variant="meta">
            {zone === undefined
              ? t("teamBudget.usage.period", { date: usage.period_start })
              : t("teamBudget.usage.periodZoned", {
                  date: usage.period_start,
                  zone,
                })}
          </Text>
        )}
        {usage === undefined || usage.estimated_call_count === 0 ? null : (
          <Text as="p" variant="meta">
            {t("teamBudget.usage.estimated", {
              count: usage.estimated_call_count,
            })}
          </Text>
        )}
      </div>
      {/* One block: the form's gap would otherwise add to each row's rule. */}
      <div>
        {PARTS.map((part) => {
          const copy = COPY[part];
          const error = errors[part];
          return (
            <FormRow key={part} label={t(copy.title)} hint={t(copy.hint)}>
              <div className="flex items-center gap-2">
                <Input
                  ref={(element) => {
                    inputs.current[part] = element;
                  }}
                  className="max-w-50"
                  name={part}
                  inputMode={part === "tokens" ? "numeric" : "decimal"}
                  autoComplete="off"
                  placeholder={t("teamBudget.unlimited")}
                  value={typed(part)}
                  aria-label={t(copy.label)}
                  aria-invalid={error !== undefined || undefined}
                  aria-describedby={
                    error === undefined ? undefined : `${id}-${part}-error`
                  }
                  onChange={(event) => {
                    const text = event.target.value;
                    if (draftBase === null)
                      setDraftBase({ revision: revisionNow });
                    setDrafts((current) => ({ ...current, [part]: text }));
                    setErrors(({ [part]: _gone, ...rest }) => rest);
                  }}
                />
                {/* The label already says the unit; this is for sighted readers. */}
                <Text as="span" variant="sub" aria-hidden="true">
                  {t(copy.unit)}
                </Text>
              </div>
              <FieldError id={`${id}-${part}-error`}>{error}</FieldError>
              {usage === undefined ? null : (
                <PartUsage part={part} usage={usage} limit={saved[part]} />
              )}
            </FormRow>
          );
        })}
      </div>
    </>,
    <>
      <Text as="span" variant="meta">
        {changed ? t("teamBudget.pending") : t("teamBudget.clean")}
      </Text>
      {/* aria-disabled, not disabled: Enter on it keeps the focus there. */}
      <Button
        type="submit"
        size="sm"
        aria-disabled={save.isPending || !changed || undefined}
      >
        {save.isPending ? t("settings.saving") : t("settings.save")}
      </Button>
    </>,
    submit,
  );
}
