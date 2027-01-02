import { useQueryClient } from "@tanstack/react-query";
import { unwrap } from "@werft-ai/client";
import type {
  SettingsChangeResponse,
  SettingsConnection,
  SettingsModelBilling,
} from "@werft-ai/contracts";
import {
  MODEL_RATE_DECIMALS,
  MODEL_RATE_MAX_USD_PER_MTOK,
  usdPerMtokSchema,
} from "@werft-ai/core/forms";
import { useWerft } from "@werft-ai/react";
import {
  Alert,
  AlertDescription,
  Badge,
  Code,
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
  Input,
  NativeSelect,
  NativeSelectOption,
  Text,
} from "@werft-ai/ui";
import { Fragment, useId, useState } from "react";
import { useRole } from "../auth/guard.tsx";
import { settingsChanged } from "../components/agent-settings-conflict.tsx";
import { ModelId } from "../components/model-id.tsx";
import type { Outcome } from "../components/outcome.tsx";
import {
  SavedNow,
  SettingsConflict,
} from "../components/settings-conflict.tsx";
import { type MessageKey, useI18n } from "../i18n/i18n.tsx";
import {
  FormDialog,
  settingsConnectionsQuery,
  settingsRefusal,
  useSettingsWrite,
} from "./settings-entries.tsx";

type Billing = SettingsModelBilling["billing"];

const BASIS_TEXT: Record<SettingsModelBilling["basis"], MessageKey> = {
  table: "settings.billing.basis.table",
  litellm: "settings.billing.basis.litellm",
  private_unlisted: "settings.billing.basis.private_unlisted",
  unpriced: "settings.billing.basis.unpriced",
  admin: "settings.billing.basis.admin",
  admin_carried: "settings.billing.basis.admin_carried",
};

export const RATE_PARTS = [
  "input",
  "output",
  "cache_read",
  "cache_write",
  "cache_write_long",
] as const;
export type RatePart = (typeof RATE_PARTS)[number];
export type RateTexts = Partial<Record<RatePart, string>>;
export type RateErrors = Partial<Record<RatePart, "required" | "invalid">>;
export type SentRates = RateTexts & { input: string; output: string };
type SeenBilling = { readonly billing: Billing; readonly rates?: SentRates };
type SentBilling = {
  readonly model: string;
  readonly billing: Billing;
  readonly rates?: SentRates;
  readonly expected_model_billing: SeenBilling;
};

/** One charge, with the other names a connection's list calls its model by. */
export type ChargedModel = SettingsModelBilling & {
  readonly names: readonly SettingsModelBilling[];
};

/**
 * What a connection charges: one entry for each model its list calls, by the
 * name it is charged under, whatever the list calls it.
 */
export function chargedModels(
  entries: readonly SettingsModelBilling[],
): ChargedModel[] {
  const charged = new Map<string, ChargedModel>();
  for (const entry of entries) {
    const model = entry.called_model ?? entry.model;
    const before = charged.get(model);
    const names = [
      ...(before?.names ?? []),
      ...(model === entry.model ? [] : [entry]),
    ];
    charged.set(model, { ...(before ?? entry), model, names });
  }
  return [...charged.values()];
}

/** Under a name in the list: the model it calls, and a charge of its own that sets nothing. */
export function CalledModel({
  entry,
}: {
  readonly entry: SettingsModelBilling;
}) {
  const { t } = useI18n();
  if (entry.called_model === undefined) return null;
  return (
    <>
      <Text as="p" variant="meta" className="wrap-anywhere">
        {t("settings.billing.calls", { model: entry.called_model })}
      </Text>
      {entry.unused === undefined ? null : (
        <Text as="p" variant="meta" className="wrap-anywhere">
          {t("settings.billing.unused", {
            name: entry.model,
            model: entry.called_model,
          })}
        </Text>
      )}
    </>
  );
}

/** What a change of the entry says it was made on. */
export const seenBilling = ({
  billing,
  rates,
}: SettingsModelBilling): SeenBilling => ({
  billing,
  ...(rates === undefined ? {} : { rates: rates as SentRates }),
});

const RATE_LABEL: Record<RatePart, MessageKey> = {
  input: "settings.billing.rates.input",
  output: "settings.billing.rates.output",
  cache_read: "settings.billing.rates.cache_read",
  cache_write: "settings.billing.rates.cache_write",
  cache_write_long: "settings.billing.rates.cache_write_long",
};

/** A model the operator set to cost nothing, by its own setting or the connection's `billing: none`. */
export function zeroedByAdmin(entry: SettingsModelBilling): boolean {
  return (
    entry.billing === "none" &&
    (entry.basis === "admin" || entry.basis === "admin_carried")
  );
}

/**
 * Neither price table knows the model, so the API takes no `per_token` for
 * it without rates and a public endpoint no `none`.
 */
export function unlisted(entry: SettingsModelBilling): boolean {
  return (
    entry.priced === false ||
    entry.basis === "private_unlisted" ||
    entry.basis === "unpriced"
  );
}

/**
 * The API takes rates for any model the Claude and OpenAI tables do not
 * price. An `admin` or `admin_carried` entry without rates may be one they
 * do, which the view does not say, so it gets no rate fields.
 */
function rateable(entry: SettingsModelBilling): boolean {
  return (
    entry.rates !== undefined || unlisted(entry) || entry.basis === "litellm"
  );
}

/** The price data price it; `admin_carried` says nothing either way. */
function priced(entry: SettingsModelBilling): boolean {
  return (
    entry.basis === "table" ||
    entry.basis === "litellm" ||
    (entry.basis === "admin" && entry.billing === "per_token")
  );
}

function rateText(
  entry: SettingsModelBilling,
  typed: RateTexts | undefined,
  part: RatePart,
): string {
  return typed?.[part] ?? entry.rates?.[part] ?? "";
}

function ratesEdited(
  entry: SettingsModelBilling,
  typed: RateTexts | undefined,
): boolean {
  return RATE_PARTS.some(
    (part) =>
      typed?.[part] !== undefined &&
      typed[part].trim() !== (entry.rates?.[part] ?? ""),
  );
}

/**
 * The rates a save sends, or why it cannot: none for a model the snapshot
 * prices with every field empty; `input` and `output` otherwise.
 */
export function ratesToSend(
  entry: SettingsModelBilling,
  typed: RateTexts | undefined,
): { rates?: SentRates } | { errors: RateErrors } {
  if (!rateable(entry)) return {};
  const texts = RATE_PARTS.map(
    (part) => [part, rateText(entry, typed, part).trim()] as const,
  );
  const given = texts.filter(([, text]) => text !== "");
  if (given.length === 0 && entry.rates === undefined && !unlisted(entry)) {
    return {};
  }
  const errors: RateErrors = {};
  for (const [part, text] of texts) {
    if (text === "") {
      if (part === "input" || part === "output") errors[part] = "required";
    } else if (!usdPerMtokSchema.safeParse(text).success) {
      errors[part] = "invalid";
    }
  }
  const sent: RateTexts = Object.fromEntries(given);
  const { input, output } = sent;
  if (
    Object.keys(errors).length > 0 ||
    input === undefined ||
    output === undefined
  ) {
    return { errors };
  }
  // As typed: the API stores the string and shows it back.
  return { rates: { ...sent, input, output } };
}

/**
 * The charge of each model one connection's list calls. Only what changed is
 * sent, one model per request, in the list's order.
 */
export function ModelBillingDialog({
  item,
  opener,
  onClose,
  onOutcome,
}: {
  /** Undefined while closed. */
  readonly item: SettingsConnection | undefined;
  readonly opener: HTMLElement | null;
  readonly onClose: () => void;
  readonly onOutcome: (outcome: Outcome) => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const cache = useQueryClient();
  const role = useRole();
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<Readonly<Record<string, Billing>>>({});
  const [typed, setTyped] = useState<Readonly<Record<string, RateTexts>>>({});
  const [rateErrors, setRateErrors] = useState<
    Readonly<Record<string, RateErrors>>
  >({});
  // The charges the dialog was opened on; the list may be read again meanwhile.
  const [entries, setEntries] = useState(() =>
    chargedModels(item?.model_billing ?? []),
  );
  const [conflict, setConflict] = useState(false);
  const [readAgain, setReadAgain] = useState(false);
  // First rates typed for a model ask for it to be charged by them; one that
  // has rates and is not billed only counts them in the monthly budget.
  const billingOf = (entry: SettingsModelBilling): Billing =>
    picked[entry.model] ??
    (entry.rates === undefined && ratesEdited(entry, typed[entry.model])
      ? "per_token"
      : entry.billing);
  const changes = entries.filter((entry) => {
    const billing = billingOf(entry);
    return billing !== entry.billing || ratesEdited(entry, typed[entry.model]);
  });
  const zeroing = changes
    .filter((entry) => billingOf(entry) === "none" && priced(entry))
    .map((entry) => entry.model);
  const chargesNow = async (id: string | undefined) => {
    const { items } = await cache.fetchQuery({
      ...settingsConnectionsQuery(client),
      staleTime: 0,
    });
    return chargedModels(
      items.find((one) => one.id === id)?.model_billing ?? [],
    );
  };
  const save = useSettingsWrite(
    "connection",
    async (
      client,
      variables: {
        readonly id: string;
        readonly changes: readonly SentBilling[];
      },
    ) => {
      const zeroed: string[] = [];
      const saved = new Set<string>();
      let last: SettingsChangeResponse | undefined;
      try {
        for (const body of variables.changes) {
          last = await unwrap(
            client.POST(
              "/v1/installation/settings/connections/{id}/model-billing",
              { params: { path: { id: variables.id } }, body },
            ),
          );
          zeroed.push(...(last.zeroed_models ?? []));
          saved.add(body.model);
        }
      } finally {
        // The models before a refused one were saved, and show as they are
        // now. One read again and not saved here would be put in the place of
        // what the change was made on, so the others stay.
        if (saved.size < variables.changes.length) {
          const now = await chargesNow(variables.id).catch(() => []);
          setEntries((current) =>
            current.map((entry) =>
              saved.has(entry.model)
                ? (now.find(({ model }) => model === entry.model) ?? entry)
                : entry,
            ),
          );
        }
      }
      if (last === undefined) throw new Error("nothing to save");
      return { ...last, zeroed_models: zeroed };
    },
    {
      onDone: (answer, variables) => {
        onClose();
        const models = answer.zeroed_models ?? [];
        onOutcome({
          kind: "notice",
          text:
            models.length === 0
              ? t("settings.done.billing", { id: variables.id })
              : t("settings.done.billingZeroed", {
                  id: variables.id,
                  models: models.join(", "),
                }),
        });
      },
      onRefused: (text, refused) => {
        if (settingsChanged(refused)) setConflict(true);
        else setError(text);
      },
    },
  );

  return (
    <FormDialog
      open={item !== undefined}
      opener={opener}
      onOpenChange={(next) => {
        if (next) return;
        setError(null);
        onClose();
      }}
      pending={save.isPending}
      title={t("settings.billing.title")}
      description={t("settings.billing.description")}
      error={error}
      submitLabel={t("settings.billing.save")}
      pendingLabel={t("settings.models.saving")}
      blocked={
        conflict
          ? t("agent.conflict.title")
          : changes.length === 0 && t("common.noChange")
      }
      onSubmit={() => {
        if (item === undefined || changes.length === 0) return;
        setError(null);
        const bodies: SentBilling[] = [];
        const refused: Record<string, RateErrors> = {};
        for (const entry of changes) {
          const billing = billingOf(entry);
          const change = {
            model: entry.model,
            billing,
            expected_model_billing: seenBilling(entry),
          };
          const given = RATE_PARTS.some(
            (part) => rateText(entry, typed[entry.model], part).trim() !== "",
          );
          if (billing === "none" && !given) {
            bodies.push(change);
            continue;
          }
          const sent = ratesToSend(entry, typed[entry.model]);
          if ("errors" in sent) refused[entry.model] = sent.errors;
          else bodies.push({ ...change, ...sent });
        }
        setRateErrors(refused);
        if (Object.keys(refused).length > 0) return;
        save.mutate({ id: item.id, changes: bodies });
      }}
    >
      <div className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1">
        <Text as="span" variant="meta">
          {t("settings.models.connection")}
        </Text>
        <Code className="wrap-anywhere">{item?.id}</Code>
      </div>
      {entries.length === 0 ? (
        <FieldDescription>{t("settings.billing.empty")}</FieldDescription>
      ) : null}
      {entries.map((entry) => (
        <ModelBillingField
          key={entry.model}
          entry={entry}
          value={billingOf(entry)}
          typed={typed[entry.model]}
          errors={rateErrors[entry.model]}
          savedNow={readAgain && changes.includes(entry)}
          onChange={(billing) =>
            setPicked((current) => ({ ...current, [entry.model]: billing }))
          }
          onRate={(part, text) => {
            setTyped((current) => ({
              ...current,
              [entry.model]: { ...current[entry.model], [part]: text },
            }));
            setRateErrors((current) => {
              const { [part]: _gone, ...rest } = current[entry.model] ?? {};
              return { ...current, [entry.model]: rest };
            });
          }}
        />
      ))}
      {zeroing.length > 0 ? (
        <Alert variant="amber" role="status">
          <AlertDescription>
            {t("settings.billing.zeroWarning", { models: zeroing.join(", ") })}
          </AlertDescription>
        </Alert>
      ) : null}
      {conflict ? (
        <SettingsConflict
          read={() => chargesNow(item?.id)}
          refusal={(refused) => settingsRefusal(t, refused, "connection", role)}
          onReloaded={(now) => {
            setEntries(now);
            setReadAgain(true);
            setConflict(false);
          }}
        />
      ) : null}
    </FormDialog>
  );
}

/** A model's charge and rates as they are saved, in one line. */
export function BillingNow({
  entry,
}: {
  readonly entry: SettingsModelBilling;
}) {
  const { t } = useI18n();
  return (
    <SavedNow
      value={[
        t(`settings.billing.${entry.billing}`),
        ...RATE_PARTS.flatMap((part) =>
          entry.rates?.[part] === undefined
            ? []
            : [`${t(RATE_LABEL[part])} ${entry.rates[part]}`],
        ),
      ].join(" · ")}
    />
  );
}

function ModelBillingField({
  entry,
  value,
  typed,
  errors,
  savedNow,
  onChange,
  onRate,
}: {
  readonly entry: ChargedModel;
  /** The entry was read again under the change begun on another. */
  readonly savedNow: boolean;
  readonly value: Billing;
  readonly typed: RateTexts | undefined;
  readonly errors: RateErrors | undefined;
  readonly onChange: (billing: Billing) => void;
  readonly onRate: (part: RatePart, text: string) => void;
}) {
  const { t } = useI18n();
  const hintId = useId();
  const locked = unlisted(entry) && !ratesEdited(entry, typed);
  return (
    <div className="flex flex-col gap-3">
      <Field>
        <FieldLabel>
          <ModelId model={entry.model} />
        </FieldLabel>
        <NativeSelect
          value={value}
          disabled={locked}
          onChange={(event) =>
            onChange(event.target.value === "none" ? "none" : "per_token")
          }
        >
          {/* No per-token choice for a model no price table knows, until rates are typed. */}
          {locked && entry.billing !== "per_token" ? null : (
            <NativeSelectOption value="per_token">
              {t("settings.billing.per_token")}
            </NativeSelectOption>
          )}
          <NativeSelectOption value="none">
            {t("settings.billing.none")}
          </NativeSelectOption>
        </NativeSelect>
        <FieldDescription className="flex flex-wrap items-center gap-2">
          {zeroedByAdmin(entry) ? (
            <Badge variant="amber">{t("settings.billing.adminZeroed")}</Badge>
          ) : null}
          {unlisted(entry) ? (
            <Badge>{t("settings.billing.unlisted")}</Badge>
          ) : null}
          <span>
            {/* Production only warns on a value the contract lacks, so a newer API's basis reaches here. */}
            {t(
              Object.hasOwn(BASIS_TEXT, entry.basis)
                ? BASIS_TEXT[entry.basis]
                : "settings.billing.basis.unknown",
            )}
          </span>
        </FieldDescription>
        {entry.names.map(({ model, unused }) => (
          <Fragment key={model}>
            <FieldDescription>
              {t("settings.billing.calledAs", { name: model })}
            </FieldDescription>
            {unused === undefined ? null : (
              <FieldDescription>
                {t("settings.billing.unused", {
                  name: model,
                  model: entry.model,
                })}
              </FieldDescription>
            )}
          </Fragment>
        ))}
      </Field>
      {savedNow ? <BillingNow entry={entry} /> : null}
      {rateable(entry) ? (
        <FieldSet className="gap-3" aria-describedby={hintId}>
          <FieldLegend variant="label">
            {t("settings.billing.rates.legend", { model: entry.model })}
          </FieldLegend>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(8rem,1fr))] gap-3">
            {RATE_PARTS.map((part) => (
              <Field key={part}>
                <FieldLabel>{t(RATE_LABEL[part])}</FieldLabel>
                <Input
                  inputMode="decimal"
                  autoComplete="off"
                  value={rateText(entry, typed, part)}
                  onChange={(event) => onRate(part, event.target.value)}
                />
                <FieldError>
                  {errors?.[part] === "required"
                    ? t("settings.billing.rates.required")
                    : errors?.[part] === "invalid"
                      ? t("settings.billing.rates.invalid", {
                          max: MODEL_RATE_MAX_USD_PER_MTOK,
                          decimals: MODEL_RATE_DECIMALS,
                        })
                      : null}
                </FieldError>
              </Field>
            ))}
          </div>
          <div id={hintId} className="flex flex-col gap-1">
            <Text as="p" variant="meta">
              {t("settings.billing.rates.exactName")}
            </Text>
            <Text as="p" variant="meta">
              {t("settings.billing.rates.cacheFill")}
            </Text>
            <Text as="p" variant="meta">
              {t("settings.billing.rates.block")}
            </Text>
          </div>
        </FieldSet>
      ) : null}
    </div>
  );
}
