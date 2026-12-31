import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ApiError, unwrap } from "@werft-ai/client";
import type { AuditRetentionRequest } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Field,
  FieldDescription,
  FieldLabel,
  Input,
  RowAction,
  SettingRow,
  Text,
} from "@werft-ai/ui";
import { useId, useState } from "react";
import { queryKeys } from "../api/queries.ts";
import {
  refusalText,
  useMe,
  useRole,
  useWithheldReason,
} from "../auth/guard.tsx";
import { LockedNote } from "../components/locked-note.tsx";
import { type Translate, useI18n } from "../i18n/i18n.tsx";
import { FormDialog } from "./settings-entries.tsx";
import type { OnOutcome } from "./workspace-settings.tsx";

// The server's bounds; the web takes contracts as types only, so a test
// keeps these equal to the contract's values.
export const AUDIT_RETENTION_MIN_DAYS = 30;
export const AUDIT_RETENTION_MAX_DAYS = 3650;

/** Why the server would refuse this many days, or null when it takes them. */
function outOfBounds(t: Translate, days: number): string | null {
  if (!Number.isInteger(days)) return t("workspace.retentionWhole");
  if (days < AUDIT_RETENTION_MIN_DAYS) return t("workspace.retentionFloor");
  if (days > AUDIT_RETENTION_MAX_DAYS)
    return t("workspace.retentionCeiling", { max: AUDIT_RETENTION_MAX_DAYS });
  return null;
}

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
  return (
    <>
      <SettingRow
        title={t("workspace.retention")}
        description={t(copied ? "auditExport.copied" : "auditLog.keptAll", {
          days: String(current),
        })}
        meta={<LockedNote id={noteId} reason={withheld} />}
        actions={
          <>
            <Text as="span" variant="sub">
              {t("auditLog.days", { count: current })}
            </Text>
            <RowAction
              aria-label={t("limits.changeOf", {
                name: t("workspace.retention"),
              })}
              aria-describedby={withheld ? noteId : undefined}
              disabled={withheld !== undefined}
              onClick={(event) => {
                onOutcome(null);
                setRefused(null);
                setOpener(event.currentTarget);
                setOpen(true);
              }}
            >
              {t("limits.change")}
            </RowAction>
          </>
        }
      />
      <FormDialog
        open={open}
        onOpenChange={setOpen}
        opener={opener}
        pending={save.isPending}
        title={t("workspace.retention")}
        description={t("workspace.retentionHint")}
        error={refused}
        submitLabel={t("workspace.save")}
        pendingLabel={t("workspace.rename.saving")}
        onSubmit={(form) => {
          const days = Number(form.get("days"));
          const refusal = outOfBounds(t, days);
          setRefused(refusal);
          if (refusal === null) save.mutate(days);
        }}
      >
        <Field>
          <FieldLabel>{t("workspace.retentionDays")}</FieldLabel>
          {/* No `min`, `max` or `step="1"`: the browser's own message would
              come before the ones above. */}
          <Input
            name="days"
            className="max-w-50"
            type="number"
            inputMode="numeric"
            step="any"
            defaultValue={current}
            required
          />
          <FieldDescription>{t("workspace.retentionFoot")}</FieldDescription>
        </Field>
      </FormDialog>
    </>
  );
}
