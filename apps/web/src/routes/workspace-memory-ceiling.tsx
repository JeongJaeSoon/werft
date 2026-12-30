import {
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  type ApiClient,
  type ApiError,
  isApiError,
  unwrap,
} from "@werft-ai/client";
import type { MemoryAccess, MemoryCeiling } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  RefusalNote,
  SegmentedControl,
  SegmentedControlItem,
  SettingRow,
  SettingsSection,
  Skeleton,
} from "@werft-ai/ui";
import { scopedKey } from "../api/queries.ts";
import { refusalText, useMe, useRole } from "../auth/guard.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import {
  MEMORY_ACCESS_VALUES,
  memoryAccessLabel,
} from "../components/memory-access.ts";
import { type MessageKey, useI18n } from "../i18n/i18n.tsx";
import { sectionTarget } from "./integration-sections.tsx";

const DOES = {
  off: "memoryAccess.ceiling.does.off",
  read_only: "memoryAccess.ceiling.does.read_only",
  read_write: null,
} as const satisfies Record<MemoryAccess, MessageKey | null>;

export function ceilingQuery(client: ApiClient, workspaceId: string) {
  return queryOptions({
    queryKey: scopedKey(client, "workspace-memory-ceiling", workspaceId),
    queryFn: () =>
      unwrap(
        client.GET("/v1/workspaces/{id}/memory-ceiling", {
          params: { path: { id: workspaceId } },
        }),
      ) as Promise<MemoryCeiling>,
    enabled: workspaceId !== "",
    retry: false,
  });
}

/** An api from before the ceiling answers 404 for its path. */
export const ceilingAbsent = (error: unknown) =>
  isApiError(error) && error.status === 404;

/**
 * The highest memory setting any agent works by, saved as it is picked.
 * Lowering it changes no agent's own setting.
 */
export function MemoryCeilingSetting() {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const role = useRole();
  const workspaceId = useMe()?.workspace?.id ?? "";
  const query = ceilingQuery(client, workspaceId);
  const read = useQuery(query);

  const save = useMutation<MemoryCeiling, ApiError, MemoryAccess>({
    mutationFn: (value) =>
      unwrap(
        client.PUT("/v1/workspaces/{id}/memory-ceiling", {
          params: { path: { id: workspaceId } },
          body: { access_ceiling: value },
        }),
      ),
    onSuccess: (saved) => queryClient.setQueryData(query.queryKey, saved),
    // Another owner may have moved it, or taken the permission away.
    onError: () => queryClient.invalidateQueries({ queryKey: query.queryKey }),
  });

  if (ceilingAbsent(read.error)) return null;
  const current = read.data?.access_ceiling;
  const value = save.isPending ? save.variables : current;
  const pick = (next: string) => {
    if (save.isPending || next === current) return;
    save.mutate(next as MemoryAccess);
  };

  return (
    <SettingsSection
      {...sectionTarget("memory")}
      title={t("memoryAccess.ceiling.title")}
      description={t("memoryAccess.ceiling.hint")}
      rows={
        value === undefined ? null : (
          <SettingRow
            stackOnPhone
            title={t("memoryAccess.ceiling.row")}
            description={
              // Each keeps its room, so a pick moves nothing.
              <span className="grid *:[grid-area:1/1]">
                {MEMORY_ACCESS_VALUES.map((access) => {
                  const does = DOES[access];
                  return does ? (
                    <span
                      key={access}
                      className={access === value ? undefined : "invisible"}
                    >
                      {t(does)}
                    </span>
                  ) : null;
                })}
              </span>
            }
            meta={
              save.error ? (
                <RefusalNote>
                  {refusalText(t, save.error, "workspace.manage", role)}
                </RefusalNote>
              ) : null
            }
            actions={
              <SegmentedControl
                aria-label={t("memoryAccess.ceiling.row")}
                aria-busy={save.isPending || undefined}
                value={value}
                onValueChange={pick}
              >
                {MEMORY_ACCESS_VALUES.map((access) => (
                  <SegmentedControlItem key={access} value={access}>
                    {memoryAccessLabel(t, access)}
                  </SegmentedControlItem>
                ))}
              </SegmentedControl>
            }
          />
        )
      }
    >
      {read.isPending ? (
        <Skeleton lines={3} label={t("memoryAccess.loading")} />
      ) : read.error ? (
        <LoadFailure error={read.error} onRetry={() => void read.refetch()} />
      ) : null}
    </SettingsSection>
  );
}
