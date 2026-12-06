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
  Alert,
  buttonVariants,
  FieldDescription,
  SettingsSection,
  Skeleton,
} from "@werft-ai/ui";
import { type FormEvent, useId, useState } from "react";
import { scopedKey } from "../../api/queries.ts";
import { refusalText, useRole } from "../../auth/guard.tsx";
import { ReasonButton } from "../../auth/reason-button.tsx";
import { FormError } from "../../components/auth-page.tsx";
import { LoadFailure } from "../../components/load-failure.tsx";
import {
  aboveCeiling,
  MemoryAccessChoice,
  memoryAccessLabel,
} from "../../components/memory-access-choice.tsx";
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
 * The agent's own memory setting under the workspace's ceiling. A setting
 * above the ceiling cannot be picked; one saved before the ceiling came down
 * stays, and the screen says what the agent works by meanwhile.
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
  const [picked, setPicked] = useState<MemoryAccess | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const hintId = useId();

  const save = useMutation<AgentMemoryAccessResponse, ApiError, MemoryAccess>({
    mutationFn: (value) =>
      unwrap(
        client.PUT("/v1/agents/{id}/memory-access", {
          params: { path: { id: agentId } },
          body: { memory_access: value },
        }),
      ),
    onMutate: () => setFailure(null),
    onSuccess: (saved, sent) => {
      queryClient.setQueryData(query.queryKey, saved);
      setPicked((now) => (now === sent ? null : now));
    },
    onError: (error) => {
      if (error.code === "MEMORY_ACCESS_ABOVE_CEILING") {
        setFailure(t("memoryAccess.agent.ceilingMoved"));
        setPicked(null);
        void read.refetch();
        return;
      }
      setFailure(refusalText(t, error, "agent.manage", role));
    },
  });

  // The tab says why for a refusal; an api from before this route has no path.
  if (
    isApiError(read.error) &&
    (read.error.status === 404 || read.error.code === "FORBIDDEN")
  ) {
    return null;
  }
  const stored = read.data?.memory_access;
  const ceiling = read.data?.workspace_ceiling;
  const value = picked ?? stored;
  const capped =
    stored !== undefined &&
    ceiling !== undefined &&
    stored !== "off" &&
    ceiling !== "read_write" &&
    aboveCeiling(stored, ceiling)
      ? { now: CAPPED[ceiling], restore: RESTORE[stored] }
      : undefined;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (save.isPending || value === undefined) return;
    save.mutate(value);
  };

  return (
    <SettingsSection
      title={t("memoryAccess.agent.title")}
      description={t("memoryAccess.agent.hint")}
      descriptionId={hintId}
      box
      onSubmit={submit}
      foot={
        <ReasonButton
          type="submit"
          className={buttonVariants({ size: "sm" })}
          reason={undefined}
          aria-disabled={save.isPending || undefined}
          disabled={
            value === undefined ||
            (ceiling !== undefined && aboveCeiling(value, ceiling))
          }
        >
          {t("memoryAccess.save")}
        </ReasonButton>
      }
    >
      {read.isPending ? (
        <Skeleton lines={3} label={t("memoryAccess.loading")} />
      ) : read.error ? (
        <LoadFailure error={read.error} onRetry={() => void read.refetch()} />
      ) : (
        <>
          {capped === undefined ? null : (
            <Alert variant="amber" data-status="memory-capped">
              <output>
                {t(capped.now)} {t(capped.restore)}
              </output>
            </Alert>
          )}
          <MemoryAccessChoice
            legend={t("memoryAccess.agent.title")}
            value={value}
            onChange={setPicked}
            disabled={false}
            describedBy={hintId}
            withheld={(access) =>
              ceiling !== undefined && aboveCeiling(access, ceiling)
                ? t("memoryAccess.agent.aboveCeiling", {
                    ceiling: memoryAccessLabel(t, ceiling),
                  })
                : undefined
            }
          />
          <FieldDescription>
            {t("memoryAccess.agent.offIsNotErase")}
          </FieldDescription>
          {failure === null ? null : <FormError>{failure}</FormError>}
        </>
      )}
    </SettingsSection>
  );
}
