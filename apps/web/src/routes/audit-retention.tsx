import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ApiError, unwrap } from "@werft-ai/client";
import type { AuditRetentionRequest } from "@werft-ai/contracts";
import { takesNumber, useWerft, VALUES } from "@werft-ai/react";
import {
  Field,
  FieldDescription,
  FieldLabel,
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
import { useI18n } from "../i18n/i18n.tsx";
import { useNumberText, useRangeText } from "./limit-row.tsx";
import { FormDialog } from "./settings-entries.tsx";
import type { OnOutcome } from "./workspace-settings.tsx";

const DAYS = VALUES.audit_retention_days;

/**
 * How many days the audit log shows, as one row. The primary owner changes
 * it in a dialog; anyone else sees it locked, and why.
 */
export function AuditRetention({
  copied,
  onOutcome,
}: {
  /** File storage holds a copy of the records this page no longer shows. */
  readonly copied: boolean;
  readonly onOutcome: OnOutcome;
}) {
  const { t } = useI18n();
  const rangeText = useRangeText();
  const numberText = useNumberText();
  const { client } = useWerft();
  const cache = useQueryClient();
  const role = useRole();
  const workspace = useMe()?.workspace;
  const withheld = useWithheldReason("audit_retention.manage");
  const noteId = useId();
  const [open, setOpen] = useState(false);
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const [refused, setRefused] = useState<string | null>(null);

  const save = useMutation<AuditRetentionRequest, ApiError, number>({
    mutationFn: (days) =>
      unwrap(
        client.POST("/v1/workspaces/{id}/audit-retention", {
          params: { path: { id: workspace?.id ?? "" } },
          body: { audit_retention_days: days },
        }),
      ),
    onSuccess: async ({ audit_retention_days }) => {
      await cache.invalidateQueries({ queryKey: queryKeys.me });
      onOutcome({
        kind: "notice",
        text: t("workspace.retentionSaved", { days: audit_retention_days }),
      });
      setOpen(false);
    },
    onError: (error) =>
      setRefused(refusalText(t, error, "audit_retention.manage", role)),
  });

  if (!workspace) return null;
  const current = workspace.settings.audit_retention_days;
  const title = t("setting.audit_retention_days.name");
  return (
    <>
      <SettingRow
        id="audit_retention_days"
        title={title}
        description={t(copied ? "auditExport.copied" : "auditLog.keptAll", {
          days: String(current),
        })}
        status={numberText(DAYS, current)}
        locked={withheld}
        opensAll
        actions={
          <RowAction
            aria-label={t("limits.changeOf", { name: title })}
            onClick={(event) => {
              onOutcome(null);
              setRefused(null);
              setOpener(event.currentTarget);
              setOpen(true);
            }}
          >
            {t("limits.change")}
          </RowAction>
        }
      />
      <FormDialog
        open={open}
        onOpenChange={setOpen}
        opener={opener}
        pending={save.isPending}
        title={title}
        description={t("workspace.retentionHint")}
        error={refused}
        submitLabel={t("workspace.save")}
        pendingLabel={t("workspace.rename.saving")}
        onSubmit={(form) => {
          const days = Number(form.get("days"));
          const takes = takesNumber(DAYS, days);
          setRefused(takes ? null : rangeText(DAYS));
          if (takes) save.mutate(days);
        }}
      >
        <Field>
          {/* The window's title says it to whoever sees. */}
          <FieldLabel htmlFor={`${noteId}-days`} className="sr-only">
            {title}
          </FieldLabel>
          <SettingInput
            kind="number"
            id={`${noteId}-days`}
            name="days"
            unit={t("limits.unit.day", { value: "" }).trim()}
            defaultValue={current}
            required
          />
          <FieldDescription>
            {t("workspace.retentionFoot", { min: numberText(DAYS, DAYS.min) })}
          </FieldDescription>
        </Field>
      </FormDialog>
    </>
  );
}
