import { useQuery } from "@tanstack/react-query";
import { unwrap } from "@werft-ai/client";
import type { InstallationLimitsResponse } from "@werft-ai/contracts";
import { scopedKey } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import { SlotUse, type SlotUseFigures } from "@werft-ai/react/components";
import { Card, SettingsSection } from "@werft-ai/ui";
import { useHasPermission } from "../auth/guard.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { useI18n } from "../i18n/i18n.tsx";

/** Who reads GET /v1/limits for the whole installation. */
export const INSTALLATION_READ = "usage.installation_read";

export function useInstallationLimits(enabled: boolean) {
  const { client } = useWerft();
  return useQuery({
    // The home's key, so the screens share one read.
    queryKey: scopedKey(client, "limits"),
    queryFn: () =>
      unwrap(client.GET("/v1/limits")) as Promise<InstallationLimitsResponse>,
    enabled,
    // Its session figures are the overviews' "now", read as often as the
    // viewer's own counts.
    refetchInterval: 30_000,
    retry: false,
  });
}

/** The slots in use and the line for them, as SlotUse draws them. */
export function slotsOf(limits: InstallationLimitsResponse): SlotUseFigures {
  const waiting = limits.usage.sessions_in_line;
  const afterSlotReturn = limits.usage.sessions_waiting_after_slot_return;
  return {
    used: limits.usage.execution_slots_used,
    limit: limits.limits.execution_slot_limit,
    // None from a server older than these counts.
    line:
      waiting === undefined || afterSlotReturn === undefined
        ? undefined
        : { waiting, afterSlotReturn },
  };
}

/**
 * The execution settings screen's figures in use now, beside the form. Only for
 * the installation's readers; a failed read leaves the form as it is.
 */
export function ExecutionNow() {
  const reader = useHasPermission(INSTALLATION_READ);
  if (!reader) return null;
  return <ExecutionNowSection />;
}

function ExecutionNowSection() {
  const { t } = useI18n();
  const limits = useInstallationLimits(true);
  return (
    <SettingsSection
      title={t("limits.now.title")}
      description={t("limits.now.description")}
    >
      <Card flush aria-busy={limits.isPending || undefined}>
        {limits.isError ? (
          <LoadFailure
            error={limits.error}
            onRetry={() => void limits.refetch()}
          />
        ) : (
          <SlotUse slots={limits.data ? slotsOf(limits.data) : null} />
        )}
      </Card>
    </SettingsSection>
  );
}
