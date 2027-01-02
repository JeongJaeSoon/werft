import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ApiError, unwrap } from "@werft-ai/client";
import type { OutputRetentionRequest } from "@werft-ai/contracts";
import { useWerft, VALUES } from "@werft-ai/react";
import {
  FieldLabel,
  NativeSelectOption,
  RowAction,
  SettingInput,
  SettingRow,
} from "@werft-ai/ui";
import { useId, useState } from "react";
import { queryKeys } from "../api/queries.ts";
import {
  refusalText,
  useMe,
  useRole,
  useWithheldReason,
} from "../auth/guard.tsx";
import { Notes } from "../components/form-row.tsx";
import { useNotify } from "../components/toast.tsx";
import { type Translate, useI18n } from "../i18n/i18n.tsx";
import { useNumberText } from "./limit-row.tsx";
import { FormDialog } from "./settings-entries.tsx";

type Days = OutputRetentionRequest["output_retention_days"];
const DAYS = VALUES.output_retention_days;
const PERIODS: readonly NonNullable<Days>[] = DAYS.only;
/** The choice that saves null. */
const NEVER = "never";

/** What a period does, read before it is saved, wherever it is saved from. */
export const periodNotes = (t: Translate) => [
  t("setting.output_retention_days.lost"),
  t("setting.output_retention_days.new"),
];

/**
 * How long a session's output files can be downloaded, as one row. The primary
 * owner changes it in a dialog; anyone else sees it locked, and why.
 */
export function OutputRetention() {
  const { t } = useI18n();
  const numberText = useNumberText();
  const { client } = useWerft();
  const cache = useQueryClient();
  const notify = useNotify();
  const role = useRole();
  const workspace = useMe()?.workspace;
  const withheld = useWithheldReason("session_cleanup.manage");
  const fieldId = useId();
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const [draft, setDraft] = useState(NEVER);
  const title = t("setting.output_retention_days.name");

  const save = useMutation<unknown, ApiError, Days>({
    mutationFn: (days) =>
      unwrap(
        client.POST("/v1/workspaces/{id}/output-retention", {
          params: { path: { id: workspace?.id ?? "" } },
          body: { output_retention_days: days },
        }),
      ),
    onSuccess: async () => {
      await cache.invalidateQueries({ queryKey: queryKeys.me });
      notify(t("limits.saved", { name: title }));
      setOpener(null);
    },
  });

  const current = workspace?.settings.output_retention_days;
  // Absent from an API older than the field.
  if (current === undefined) return null;
  const text = (days: Days) =>
    days === null
      ? t("setting.output_retention_days.never")
      : numberText(DAYS, days);
  const chosen = PERIODS.find((days) => `${days}` === draft) ?? null;
  return (
    <>
      <SettingRow
        id="output_retention_days"
        title={title}
        description={t("setting.output_retention_days.hint")}
        status={text(current)}
        locked={withheld}
        opensAll
        actions={
          <RowAction
            aria-label={t("limits.changeOf", { name: title })}
            onClick={(event) => {
              save.reset();
              setDraft(current === null ? NEVER : `${current}`);
              setOpener(event.currentTarget);
            }}
          >
            {t("limits.change")}
          </RowAction>
        }
      />
      {/* Taken away to close: closed in place, it would have lost its opener. */}
      {opener ? (
        <FormDialog
          open
          onOpenChange={(open) => {
            if (!open) setOpener(null);
          }}
          opener={opener}
          pending={save.isPending}
          title={title}
          description={t("setting.output_retention_days.hint")}
          error={
            save.error
              ? refusalText(t, save.error, "session_cleanup.manage", role)
              : null
          }
          submitLabel={t("limits.save")}
          pendingLabel={t("limits.saving")}
          onSubmit={() => {
            if (chosen === current) setOpener(null);
            else save.mutate(chosen);
          }}
        >
          <div className="flex min-w-0 flex-col gap-2">
            {/* The window's title says it to whoever sees. */}
            <FieldLabel htmlFor={`${fieldId}-value`} className="sr-only">
              {title}
            </FieldLabel>
            <SettingInput
              kind="choice"
              id={`${fieldId}-value`}
              name="days"
              aria-describedby={`${fieldId}-notes`}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
            >
              <NativeSelectOption value={NEVER}>
                {text(null)}
              </NativeSelectOption>
              {PERIODS.map((days) => (
                <NativeSelectOption key={days} value={`${days}`}>
                  {text(days)}
                </NativeSelectOption>
              ))}
            </SettingInput>
            <Notes
              id={`${fieldId}-notes`}
              lines={
                chosen === null && current !== null
                  ? [t("setting.output_retention_days.off")]
                  : periodNotes(t)
              }
            />
          </div>
        </FormDialog>
      ) : null}
    </>
  );
}
