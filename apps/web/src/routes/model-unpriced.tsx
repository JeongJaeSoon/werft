import { useQuery, useQueryClient } from "@tanstack/react-query";
import { unwrap } from "@werft-ai/client";
import type { SettingsConnection } from "@werft-ai/contracts";
import {
  MODEL_RATE_DECIMALS,
  MODEL_RATE_MAX_USD_PER_MTOK,
} from "@werft-ai/core/forms";
import { useWerft } from "@werft-ai/react";
import {
  Button,
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  Input,
  SettingsSection,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableFacts,
  TableHead,
  TableHeader,
  TableRow,
  Text,
} from "@werft-ai/ui";
import { Fragment, useState } from "react";
import { agentsQuery } from "../api/queries.ts";
import { useRole } from "../auth/guard.tsx";
import { settingsChanged } from "../components/agent-settings-conflict.tsx";
import { ModelId } from "../components/model-id.tsx";
import type { Outcome } from "../components/outcome.tsx";
import { SettingsConflict } from "../components/settings-conflict.tsx";
import { AgentNames } from "../components/using-agents.tsx";
import { type MessageKey, useI18n } from "../i18n/i18n.tsx";
import { LandOnHash } from "./agent-detail/placement.tsx";
import {
  BillingNow,
  type ChargedModel,
  chargedModels,
  RATE_PARTS,
  type RateErrors,
  type RatePart,
  type RateTexts,
  ratesToSend,
  type SentRates,
  seenBilling,
} from "./model-billing.tsx";
import { sectionTarget } from "./section-target.ts";
import {
  FormDialog,
  settingsConnectionsQuery,
  settingsRefusal,
  useSettingsWrite,
} from "./settings-entries.tsx";

/** The section's id: an agent's budget links to it. */
export const UNPRICED_SECTION = "unpriced-models";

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
  readonly entry: ChargedModel;
};

/** The models agents may run on that take nothing from a budget, for want of a price. */
export function unpricedModels(
  connections: readonly SettingsConnection[],
): Unpriced[] {
  return connections
    .filter((connection) => connection.state !== "disabled")
    .flatMap((connection) =>
      chargedModels(connection.model_billing ?? [])
        .filter((entry) => entry.priced === false)
        .map((entry) => ({ connectionId: connection.id, entry })),
    );
}

/**
 * The models no price table names and no owner priced, the agents that run on
 * them and the way to enter a price. Left out while every model has one.
 */
export function UnpricedModels({
  rows,
  onOutcome,
}: {
  readonly rows: readonly Unpriced[];
  readonly onOutcome: (outcome: Outcome | null) => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const agents = useQuery(agentsQuery(client));
  const [entering, setEntering] = useState<Unpriced | null>(null);
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  if (rows.length === 0) return null;
  const title = t("settings.unpriced.title");
  return (
    <SettingsSection
      {...sectionTarget(UNPRICED_SECTION)}
      title={title}
      description={t("settings.unpriced.description")}
    >
      {/* Drawn only once the connections are read, after the browser's own scroll. */}
      <LandOnHash />
      <TableContainer label={title} framed>
        <Table aria-label={title} stackOnPhone>
          <TableHeader>
            <TableRow>
              <TableHead scope="col" ratio={2}>
                {t("settings.prices.model")}
              </TableHead>
              <TableHead scope="col" ratio={1}>
                {t("settings.models.connection")}
              </TableHead>
              <TableHead scope="col" ratio={1}>
                {t("usingAgents.title")}
              </TableHead>
              <TableHead scope="col" ratio={0} variant="actions">
                <span className="sr-only">{t("settings.column.actions")}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => {
              const usedBy = (
                <AgentNames
                  agents={agents.data?.items.filter(
                    ({ summary }) =>
                      summary?.connection_id === row.connectionId &&
                      [row.entry, ...row.entry.names].some(
                        ({ model }) => model === summary.settings_model,
                      ),
                  )}
                />
              );
              return (
                <TableRow key={`${row.connectionId}:${row.entry.model}`}>
                  <TableCell
                    className="whitespace-normal"
                    summary={
                      <TableFacts
                        facts={[
                          row.connectionId,
                          <Fragment key="agents">{usedBy}</Fragment>,
                        ]}
                      />
                    }
                  >
                    <ModelId model={row.entry.model} />
                  </TableCell>
                  <TableCell>
                    <Text as="span" variant="meta" truncate>
                      {row.connectionId}
                    </Text>
                  </TableCell>
                  <TableCell className="whitespace-normal">{usedBy}</TableCell>
                  <TableCell variant="actions" keepOnPhone>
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
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </TableContainer>
      <RatesDialog
        // Keyed so each opening starts empty.
        key={entering ? `${entering.connectionId}:${entering.entry.model}` : ""}
        row={entering}
        opener={opener}
        onReloaded={setEntering}
        onClose={() => setEntering(null)}
        onOutcome={onOutcome}
      />
    </SettingsSection>
  );
}

/** Enters one model's rates. Whether its calls are billed stays as it is. */
function RatesDialog({
  row,
  opener,
  onReloaded,
  onClose,
  onOutcome,
}: {
  /** Null while closed. */
  readonly row: Unpriced | null;
  readonly opener: HTMLElement | null;
  /** The row as it was read again after a refused save. */
  readonly onReloaded: (row: Unpriced) => void;
  readonly onClose: () => void;
  readonly onOutcome: (outcome: Outcome) => void;
}) {
  const { t } = useI18n();
  const [typed, setTyped] = useState<RateTexts>({});
  const [errors, setErrors] = useState<RateErrors>({});
  const [refused, setRefused] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [readAgain, setReadAgain] = useState(false);
  const { client } = useWerft();
  const cache = useQueryClient();
  const role = useRole();
  const save = useSettingsWrite(
    "connection",
    (client, { row: of, rates }: { row: Unpriced; rates: SentRates }) =>
      unwrap(
        client.POST(
          "/v1/installation/settings/connections/{id}/model-billing",
          {
            params: { path: { id: of.connectionId } },
            body: {
              model: of.entry.model,
              billing: of.entry.billing,
              rates,
              expected_model_billing: seenBilling(of.entry),
            },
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
      onRefused: (text, error) =>
        settingsChanged(error) ? setConflict(true) : setRefused(text),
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
      blocked={conflict && t("agent.conflict.title")}
      onSubmit={() => {
        if (row === null || conflict) return;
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
      {conflict && row ? (
        <SettingsConflict
          read={() =>
            cache.fetchQuery({
              ...settingsConnectionsQuery(client),
              staleTime: 0,
            })
          }
          refusal={(error) => settingsRefusal(t, error, "connection", role)}
          onReloaded={({ items }) => {
            const entry = chargedModels(
              items.find(({ id }) => id === row.connectionId)?.model_billing ??
                [],
            ).find(({ model }) => model === row.entry.model);
            // Taken off the connection meanwhile: there is nothing to price.
            if (entry === undefined) onClose();
            else onReloaded({ ...row, entry });
            setReadAgain(true);
            setConflict(false);
          }}
        />
      ) : readAgain && row ? (
        <BillingNow entry={row.entry} />
      ) : null}
    </FormDialog>
  );
}
