import { useQuery } from "@tanstack/react-query";
import { unwrap } from "@werft-ai/client";
import type { InstallationLimitsResponse } from "@werft-ai/contracts";
import { scopedKey } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";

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
