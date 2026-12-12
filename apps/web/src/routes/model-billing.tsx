import { useQueryClient } from "@tanstack/react-query";
import { unwrap } from "@werft-ai/client";
import type {
  SettingsChangeResponse,
  SettingsConnection,
  SettingsModelBilling,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Alert,
  AlertDescription,
  Badge,
  Code,
  Field,
  FieldDescription,
  FieldLabel,
  NativeSelect,
  NativeSelectOption,
  Text,
} from "@werft-ai/ui";
import { useState } from "react";
import { scopedKey } from "../api/queries.ts";
import type { Outcome } from "../components/outcome.tsx";
import { type MessageKey, useI18n } from "../i18n/i18n.tsx";
import { FormDialog, useSettingsWrite } from "./settings-entries.tsx";

type Billing = SettingsModelBilling["billing"];

const BASIS_TEXT: Record<SettingsModelBilling["basis"], MessageKey> = {
  table: "settings.billing.basis.table",
  litellm: "settings.billing.basis.litellm",
  private_unlisted: "settings.billing.basis.private_unlisted",
  unpriced: "settings.billing.basis.unpriced",
  admin: "settings.billing.basis.admin",
  admin_carried: "settings.billing.basis.admin_carried",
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
 * it and a public endpoint no `none`: there is nothing to pick.
 */
function unlisted(entry: SettingsModelBilling): boolean {
  return entry.basis === "private_unlisted" || entry.basis === "unpriced";
}

/** The price data price it; `admin_carried` says nothing either way. */
function priced(entry: SettingsModelBilling): boolean {
  return (
    entry.basis === "table" ||
    entry.basis === "litellm" ||
    (entry.basis === "admin" && entry.billing === "per_token")
  );
}

/**
 * Each listed model's charge on one connection. Only what changed is sent,
 * one model per request, in the list's order.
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
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<Readonly<Record<string, Billing>>>({});
  const entries = item?.model_billing ?? [];
  const changes = entries.filter(
    (entry) =>
      picked[entry.model] !== undefined &&
      picked[entry.model] !== entry.billing,
  );
  const zeroing = changes
    .filter((entry) => picked[entry.model] === "none" && priced(entry))
    .map((entry) => entry.model);
  const save = useSettingsWrite(
    "connection",
    async (
      client,
      variables: {
        readonly id: string;
        readonly changes: readonly {
          readonly model: string;
          readonly billing: Billing;
        }[];
      },
    ) => {
      const zeroed: string[] = [];
      let last: SettingsChangeResponse | undefined;
      for (const body of variables.changes) {
        last = await unwrap(
          client.POST(
            "/v1/installation/settings/connections/{id}/model-billing",
            { params: { path: { id: variables.id } }, body },
          ),
        );
        zeroed.push(...(last.zeroed_models ?? []));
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
      onRefused: (text) => {
        setError(text);
        // The models before the refused one were saved.
        void cache.invalidateQueries({
          queryKey: scopedKey(client, "installation-settings"),
        });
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
      blocked={changes.length === 0}
      onSubmit={() => {
        if (item === undefined || changes.length === 0) return;
        setError(null);
        save.mutate({
          id: item.id,
          changes: changes.map((entry) => ({
            model: entry.model,
            billing: picked[entry.model] ?? entry.billing,
          })),
        });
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
          value={picked[entry.model] ?? entry.billing}
          onChange={(billing) =>
            setPicked((current) => ({ ...current, [entry.model]: billing }))
          }
        />
      ))}
      {zeroing.length > 0 ? (
        <Alert variant="amber" role="status">
          <AlertDescription>
            {t("settings.billing.zeroWarning", { models: zeroing.join(", ") })}
          </AlertDescription>
        </Alert>
      ) : null}
    </FormDialog>
  );
}

function ModelBillingField({
  entry,
  value,
  onChange,
}: {
  readonly entry: SettingsModelBilling;
  readonly value: Billing;
  readonly onChange: (billing: Billing) => void;
}) {
  const { t } = useI18n();
  const locked = unlisted(entry);
  return (
    <Field>
      <FieldLabel>
        <Code className="wrap-anywhere">{entry.model}</Code>
      </FieldLabel>
      <NativeSelect
        value={value}
        disabled={locked}
        onChange={(event) =>
          onChange(event.target.value === "none" ? "none" : "per_token")
        }
      >
        {/* No per-token choice for a model no price table knows. */}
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
        {locked ? <Badge>{t("settings.billing.unlisted")}</Badge> : null}
        <span>
          {/* Production only warns on a value the contract lacks, so a newer API's basis reaches here. */}
          {t(
            Object.hasOwn(BASIS_TEXT, entry.basis)
              ? BASIS_TEXT[entry.basis]
              : "settings.billing.basis.unknown",
          )}
        </span>
      </FieldDescription>
    </Field>
  );
}
