import { useQuery } from "@tanstack/react-query";
import { unwrap } from "@werft-ai/client";
import type { InstallationLimitsResponse } from "@werft-ai/contracts";
import { scopedKey } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import type { SlotUseFigures } from "@werft-ai/react/components";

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
