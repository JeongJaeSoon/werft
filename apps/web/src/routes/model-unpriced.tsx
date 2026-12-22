import { useQuery } from "@tanstack/react-query";
import { Link as RouterLink } from "@tanstack/react-router";
import { unwrap } from "@werft-ai/client";
import type {
  AgentListItem,
  SettingsConnection,
  SettingsModelBilling,
} from "@werft-ai/contracts";
import {
  MODEL_RATE_DECIMALS,
  MODEL_RATE_MAX_USD_PER_MTOK,
} from "@werft-ai/core/forms";
import { useWerft } from "@werft-ai/react";
import {
  Button,
  Code,
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  GridTable,
  GridTableCell,
  GridTableColumnHeader,
  GridTableHeader,
  GridTableRow,
  Input,
  Link,
  SettingsSection,
  Text,
} from "@werft-ai/ui";
import { useState } from "react";
import { agentsQuery } from "../api/queries.ts";
import type { Outcome } from "../components/outcome.tsx";
import { type MessageKey, useI18n } from "../i18n/i18n.tsx";
import { LandOnHash } from "./agent-detail/placement.tsx";
import {
  RATE_PARTS,
  type RateErrors,
  type RatePart,
  type RateTexts,
  ratesToSend,
  type SentRates,
} from "./model-billing.tsx";
import { FormDialog, useSettingsWrite } from "./settings-entries.tsx";

// The section's id: an agent's budget links to it.
const ANCHOR = "unpriced-models";

/** How many agents a row names before it counts the rest. */
const NAMED_AGENTS = 2;

const RATE_LABEL: Record<RatePart, MessageKey> = {
  input: "settings.prices.input",
  output: "settings.prices.output",
  cache_read: "settings.prices.cacheRead",
  cache_write: "settings.prices.cacheWrite",
  cache_write_long: "settings.prices.cacheWriteLong",
};
const RATE_HINT: Partial<Record<RatePart, MessageKey>> = {
  input: "settings.unpriced.unit",
  cache_read: "settings.unpriced.cacheFill",
};

type Unpriced = {
  readonly connectionId: string;
  readonly entry: SettingsModelBilling;
};

/** The models agents may run on that take nothing from a budget, for want of a price. */
export function unpricedModels(
  connections: readonly SettingsConnection[],
): Unpriced[] {
  return connections
    .filter((connection) => connection.state !== "disabled")
    .flatMap((connection) =>
      (connection.model_billing ?? [])
        .filter((entry) => entry.priced === false)
        .map((entry) => ({ connectionId: connection.id, entry })),
    );
}

/**
 * The models no price table names and no admin priced, the agents that run on
 * them and the way to enter a price. Left out while every model has one.
 */
export function UnpricedModels({
  connections,
  onOutcome,
}: {
  readonly connections: readonly SettingsConnection[];
  readonly onOutcome: (outcome: Outcome | null) => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const rows = unpricedModels(connections);
  const agents = useQuery({
    ...agentsQuery(client),
    enabled: rows.length > 0,
  });
  const [entering, setEntering] = useState<Unpriced | null>(null);
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  if (rows.length === 0) return null;
  const title = t("settings.unpriced.title");
  return (
    <SettingsSection
      id={ANCHOR}
      title={title}
      description={t("settings.unpriced.description")}
    >
      {/* Drawn only once the connections are read, after the browser's own scroll. */}
      <LandOnHash />
      <GridTable
        aria-label={title}
        columns="minmax(0,1.4fr) minmax(0,1fr) minmax(0,1.4fr) max-content"
        align={["start", "start", "start", "action"]}
        narrowAt={640}
        narrowColumns="minmax(0,1fr) max-content"
        framed
      >
        <GridTableHeader>
          <GridTableColumnHeader>
            {t("settings.prices.model")}
          </GridTableColumnHeader>
          <GridTableColumnHeader hideNarrow>
            {t("settings.models.connection")}
          </GridTableColumnHeader>
          <GridTableColumnHeader hideNarrow>
            {t("settings.unpriced.agents")}
          </GridTableColumnHeader>
          <GridTableColumnHeader>
            {t("settings.column.actions")}
          </GridTableColumnHeader>
        </GridTableHeader>
        {rows.map((row) => (
          <GridTableRow key={`${row.connectionId}:${row.entry.model}`}>
            <GridTableCell>
              <Code className="min-w-0 [overflow-wrap:anywhere]">
                {row.entry.model}
              </Code>
            </GridTableCell>
            <GridTableCell hideNarrow>
              <Text as="span" variant="meta" truncate>
                {row.connectionId}
              </Text>
            </GridTableCell>
            <GridTableCell hideNarrow>
              <UsedBy
                agents={agents.data?.items.filter(
                  ({ summary }) =>
                    summary?.release_model === row.entry.model &&
                    summary.connection_id === row.connectionId,
                )}
              />
            </GridTableCell>
            <GridTableCell>
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-label={t("settings.unpriced.setFor", {
                  model: row.entry.model,
                })}
                onClick={(event) => {
                  onOutcome(null);
                  setOpener(event.currentTarget);
                  setEntering(row);
                }}
              >
                {t("budgetSpend.setRates")}
              </Button>
            </GridTableCell>
          </GridTableRow>
        ))}
      </GridTable>
      <RatesDialog
        // Keyed so each opening starts empty.
        key={entering ? `${entering.connectionId}:${entering.entry.model}` : ""}
        row={entering}
        opener={opener}
        onClose={() => setEntering(null)}
        onOutcome={onOutcome}
      />
    </SettingsSection>
  );
}

/** Undefined while the agents are not read: nothing is claimed about them. */
function UsedBy({
  agents,
}: {
  readonly agents: readonly AgentListItem[] | undefined;
}) {
  const { t } = useI18n();
  if (agents === undefined) return null;
  if (agents.length === 0)
    return (
      <Text as="span" variant="meta">
        {t("settings.unpriced.noAgents")}
      </Text>
    );
  const more = agents.length - NAMED_AGENTS;
  return (
    <span className="flex min-w-0 flex-wrap gap-x-2">
      {agents.slice(0, NAMED_AGENTS).map((agent) => (
        <Link key={agent.id} asChild>
          <RouterLink to="/agents/$id" params={{ id: agent.id }}>
            {agent.name}
          </RouterLink>
        </Link>
      ))}
      {more > 0 ? (
        <Text as="span" variant="meta">
          {t("settings.unpriced.moreAgents", { count: more })}
        </Text>
      ) : null}
    </span>
  );
}

/** Enters one model's rates. Whether its calls are billed stays as it is. */
function RatesDialog({
  row,
  opener,
  onClose,
  onOutcome,
}: {
  /** Null while closed. */
  readonly row: Unpriced | null;
  readonly opener: HTMLElement | null;
  readonly onClose: () => void;
  readonly onOutcome: (outcome: Outcome) => void;
}) {
  const { t } = useI18n();
  const [typed, setTyped] = useState<RateTexts>({});
  const [errors, setErrors] = useState<RateErrors>({});
  const [refused, setRefused] = useState<string | null>(null);
  const save = useSettingsWrite(
    "connection",
    (client, { row: of, rates }: { row: Unpriced; rates: SentRates }) =>
      unwrap(
        client.POST(
          "/v1/installation/settings/connections/{id}/model-billing",
          {
            params: { path: { id: of.connectionId } },
            body: { model: of.entry.model, billing: of.entry.billing, rates },
          },
        ),
      ),
    {
      onDone: (_, { row: of }) => {
        onClose();
        onOutcome({
          kind: "notice",
          text: t("settings.unpriced.saved", { model: of.entry.model }),
        });
      },
      onRefused: setRefused,
    },
  );
  return (
    <FormDialog
      open={row !== null}
      opener={opener}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      pending={save.isPending}
      title={row?.entry.model ?? ""}
      description={t("settings.unpriced.dialog")}
      error={refused}
      submitLabel={t("settings.save")}
      pendingLabel={t("settings.saving")}
      onSubmit={() => {
        if (row === null) return;
        setRefused(null);
        const sent = ratesToSend(row.entry, typed);
        if ("errors" in sent) {
          setErrors(sent.errors);
          return;
        }
        if (sent.rates) save.mutate({ row, rates: sent.rates });
      }}
    >
      {RATE_PARTS.map((part) => {
        const hint = RATE_HINT[part];
        const error = errors[part];
        return (
          <Field key={part}>
            <FieldLabel>{t(RATE_LABEL[part])}</FieldLabel>
            <Input
              inputMode="decimal"
              autoComplete="off"
              value={typed[part] ?? ""}
              aria-invalid={error !== undefined || undefined}
              onChange={(event) => {
                const text = event.target.value;
                setTyped((current) => ({ ...current, [part]: text }));
                setErrors(({ [part]: _gone, ...rest }) => rest);
              }}
            />
            {hint ? <FieldDescription>{t(hint)}</FieldDescription> : null}
            <FieldError>
              {error === "required"
                ? t("settings.billing.rates.required")
                : error === "invalid"
                  ? t("settings.billing.rates.invalid", {
                      max: MODEL_RATE_MAX_USD_PER_MTOK,
                      decimals: MODEL_RATE_DECIMALS,
                    })
                  : null}
            </FieldError>
          </Field>
        );
      })}
    </FormDialog>
  );
}
