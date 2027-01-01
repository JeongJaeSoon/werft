import { queryOptions } from "@tanstack/react-query";
import { type ApiClient, unwrap } from "@werft-ai/client";
import type {
  AuditExportStatus,
  InstallationConfig,
} from "@werft-ai/contracts";
import { Alert, AlertDescription, formatTimestamp, Text } from "@werft-ai/ui";
import { scopedKey } from "../api/queries.ts";
import { type MessageKey, useI18n } from "../i18n/i18n.tsx";

// Only until the first copy is reported: each read of the settings writes an
// audit row, which is one more to copy.
const FIRST_COPY_REFETCH_MS = 15_000;

const STOPPED = {
  object_store_disabled: "auditExport.stopped.object_store_disabled",
  object_store_failed: "auditExport.stopped.object_store_failed",
  key_missing: "auditExport.stopped.key_missing",
  key_differs: "auditExport.stopped.key_differs",
  rows_failed: "auditExport.stopped.rows_failed",
} as const satisfies Record<
  NonNullable<AuditExportStatus["reason"]>,
  MessageKey
>;

/** The whole installation's settings, as its owners read them. */
export const installationConfigQuery = (client: ApiClient) =>
  queryOptions({
    queryKey: scopedKey(client, "installation-config"),
    queryFn: () =>
      unwrap(
        client.GET("/v1/installation-config"),
      ) as Promise<InstallationConfig>,
    retry: false,
    refetchInterval: ({ state }) => {
      const copy = state.data?.audit_export;
      return copy?.state === "waiting" && copy.checked_at === null
        ? FIRST_COPY_REFETCH_MS
        : false;
    },
  });

/** The copy is on and is not being made. */
export const auditExportWarns = ({ state }: AuditExportStatus) =>
  state !== "off" && state !== "unavailable" && state !== "running";

/** How the copy of the audit log stands; nothing while it is off. */
export function AuditExportLine({
  status,
}: {
  readonly status: AuditExportStatus;
}) {
  const { t, locale } = useI18n();
  if (status.state === "off") return null;
  if (status.state === "unavailable")
    return <Text variant="meta">{t("auditExport.unavailable")}</Text>;

  const at = (time: string) => formatTimestamp(time, locale);
  const count = status.waiting_rows ?? 0;
  const details = [
    count > 0
      ? t("auditExport.waitingRows", {
          count: new Intl.NumberFormat(locale).format(count),
          oldest: at(status.oldest_waiting_at ?? ""),
        })
      : status.reading_earlier_rows
        ? null
        : t("auditExport.noneWaiting"),
    status.reading_earlier_rows ? t("auditExport.earlier") : null,
    status.last_uploaded_at
      ? t("auditExport.uploaded", { at: at(status.last_uploaded_at) })
      : null,
    status.object_lock === false ? t("auditExport.unlocked") : null,
  ]
    .filter((line) => line !== null)
    .join(" ");
  if (status.state === "running")
    return (
      <Text variant="meta">
        {t("auditExport.running")} {details}
      </Text>
    );
  return (
    <Alert variant="amber" role="status">
      <AlertDescription>
        {status.state === "stopped" && status.reason
          ? t(STOPPED[status.reason], {
              since: at(status.stopped_since ?? ""),
            })
          : status.checked_at
            ? t("auditExport.silent", { at: at(status.checked_at) })
            : t("auditExport.waiting")}{" "}
        {details}
      </AlertDescription>
    </Alert>
  );
}
