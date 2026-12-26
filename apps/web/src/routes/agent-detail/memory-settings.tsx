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
import type {
  AgentMemoryAccessResponse,
  MemoryAccess,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  FieldError,
  RowList,
  SegmentedControl,
  SegmentedControlItem,
  SettingRow,
  Skeleton,
  Text,
} from "@werft-ai/ui";
import { useId } from "react";
import { scopedKey } from "../../api/queries.ts";
import { refusalText, useRole } from "../../auth/guard.tsx";
import { LoadFailure } from "../../components/load-failure.tsx";
import {
  aboveCeiling,
  MEMORY_ACCESS_VALUES,
  memoryAccessLabel,
} from "../../components/memory-access.ts";
import { useI18n } from "../../i18n/i18n.tsx";

// A stored setting is above the ceiling only when the ceiling is below
// read_write, and only read_only or read_write can be above one.
const CAPPED = {
  off: "memoryAccess.agent.capped.off",
  read_only: "memoryAccess.agent.capped.read_only",
} as const;
const RESTORE = {
  read_only: "memoryAccess.agent.restore.read_only",
  read_write: "memoryAccess.agent.restore.read_write",
} as const;

function accessQuery(client: ApiClient, agentId: string, enabled: boolean) {
  return queryOptions({
    queryKey: scopedKey(client, "agent-memory-access", agentId),
    queryFn: () =>
      unwrap(
        client.GET("/v1/agents/{id}/memory-access", {
          params: { path: { id: agentId } },
        }),
      ) as Promise<AgentMemoryAccessResponse>,
    enabled,
    retry: false,
  });
}

/**
 * The agent's own memory setting under the workspace's ceiling, saved as it
 * is picked. A setting above the ceiling cannot be picked; one saved before
 * the ceiling came down stays, and the screen says what the agent works by
 * meanwhile.
 */
export function MemorySettings({
  agentId,
  enabled,
}: {
  readonly agentId: string;
  readonly enabled: boolean;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const role = useRole();
  const query = accessQuery(client, agentId, enabled);
  const read = useQuery(query);
  const whyId = useId();

  const save = useMutation<AgentMemoryAccessResponse, ApiError, MemoryAccess>({
    mutationFn: (value) =>
      unwrap(
        client.PUT("/v1/agents/{id}/memory-access", {
          params: { path: { id: agentId } },
          body: { memory_access: value },
        }),
      ),
    onSuccess: (saved) => queryClient.setQueryData(query.queryKey, saved),
    // The ceiling, or the setting itself, may have moved meanwhile.
    onError: () => queryClient.invalidateQueries({ queryKey: query.queryKey }),
  });

  if (read.isPending) {
    return <Skeleton lines={2} label={t("memoryAccess.loading")} />;
  }
  if (read.data === undefined) {
    // An api from before this setting has no path for it.
    return isApiError(read.error) && read.error.status === 404 ? null : (
      <LoadFailure error={read.error} onRetry={() => void read.refetch()} />
    );
  }
  const { memory_access: stored, workspace_ceiling: ceiling } = read.data;
  const value = save.isPending ? save.variables : stored;
  const withheld = MEMORY_ACCESS_VALUES.some((access) =>
    aboveCeiling(access, ceiling),
  );
  const title = t("memoryAccess.agent.title");
  return (
    <RowList variant="joined" aria-label={title}>
      <SettingRow
        stackOnPhone
        title={title}
        description={`${t(`memoryAccess.help.${value}`)} ${t("memoryAccess.agent.hint")}`}
        meta={
          <>
            {value === "off" ? (
              <Text as="span" variant="sub">
                {t("memoryAccess.agent.offIsNotErase")}
              </Text>
            ) : null}
            {stored !== "off" &&
            ceiling !== "read_write" &&
            aboveCeiling(stored, ceiling) ? (
              <Text as="span" variant="sub">
                <output data-status="memory-capped">
                  {t(CAPPED[ceiling])} {t(RESTORE[stored])}
                </output>
              </Text>
            ) : null}
            {withheld ? (
              <Text as="span" variant="sub" id={whyId}>
                {t("memoryAccess.agent.aboveCeiling", {
                  ceiling: memoryAccessLabel(t, ceiling),
                })}
              </Text>
            ) : null}
            {save.error ? (
              <FieldError>
                {save.error.code === "MEMORY_ACCESS_ABOVE_CEILING"
                  ? t("memoryAccess.agent.ceilingMoved")
                  : refusalText(t, save.error, "agent.manage", role)}
              </FieldError>
            ) : null}
          </>
        }
        actions={
          <SegmentedControl
            aria-label={title}
            aria-busy={save.isPending || undefined}
            value={value}
            onValueChange={(next) => {
              const access = next as MemoryAccess;
              if (
                !save.isPending &&
                access !== stored &&
                !aboveCeiling(access, ceiling)
              ) {
                save.mutate(access);
              }
            }}
          >
            {MEMORY_ACCESS_VALUES.map((access) => {
              const above = aboveCeiling(access, ceiling);
              return (
                <SegmentedControlItem
                  key={access}
                  value={access}
                  // Still a Tab stop, so that a keyboard reaches the reason.
                  aria-disabled={above || undefined}
                  aria-describedby={above ? whyId : undefined}
                  className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
                >
                  {memoryAccessLabel(t, access)}
                </SegmentedControlItem>
              );
            })}
          </SegmentedControl>
        }
      />
    </RowList>
  );
}
