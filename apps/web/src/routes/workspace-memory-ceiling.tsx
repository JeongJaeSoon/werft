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
  buttonVariants,
  FieldDescription,
  SettingsSection,
  Skeleton,
} from "@werft-ai/ui";
import { type FormEvent, useId, useState } from "react";
import { scopedKey } from "../api/queries.ts";
import {
  permissionReason,
  refusalText,
  useHasPermission,
  useMe,
  useRole,
} from "../auth/guard.tsx";
import { ReasonButton } from "../auth/reason-button.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import {
  aboveCeiling,
  MemoryAccessChoice,
  memoryAccessLabel,
} from "../components/memory-access-choice.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import type { OnOutcome } from "./workspace-settings.tsx";

const LOWER = {
  off: "memoryAccess.ceiling.lower.off",
  read_only: "memoryAccess.ceiling.lower.read_only",
} as const;

function ceilingQuery(client: ApiClient, workspaceId: string) {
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

// An api from before the ceiling answers 404 for its path.
const absent = (error: unknown) => isApiError(error) && error.status === 404;

/**
 * The highest memory setting any agent works by. Saving only shows the value
 * read back: lowering it changes no agent's own setting.
 */
export function MemoryCeilingSetting({
  onOutcome,
}: {
  readonly onOutcome: OnOutcome;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const role = useRole();
  const workspaceId = useMe()?.workspace?.id ?? "";
  const query = ceilingQuery(client, workspaceId);
  const read = useQuery(query);
  const [picked, setPicked] = useState<MemoryAccess | null>(null);
  const hintId = useId();
  const reason = useHasPermission("workspace.manage")
    ? undefined
    : permissionReason(t, "workspace.manage", role);

  const save = useMutation<MemoryCeiling, ApiError, MemoryAccess>({
    mutationFn: (value) =>
      unwrap(
        client.PUT("/v1/workspaces/{id}/memory-ceiling", {
          params: { path: { id: workspaceId } },
          body: { access_ceiling: value },
        }),
      ),
    onMutate: () => onOutcome(null),
    onSuccess: (saved, sent) => {
      queryClient.setQueryData(query.queryKey, saved);
      // Keep a pick made while the save was in flight.
      setPicked((now) => (now === sent ? null : now));
    },
    onError: (error) =>
      onOutcome({
        kind: "error",
        text: refusalText(t, error, "workspace.manage", role),
      }),
  });

  if (absent(read.error)) return null;
  const current = read.data?.access_ceiling;
  const value = picked ?? current;
  const lowered =
    current !== undefined &&
    value !== undefined &&
    value !== "read_write" &&
    aboveCeiling(current, value)
      ? LOWER[value]
      : undefined;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (save.isPending || value === undefined) return;
    save.mutate(value);
  };

  return (
    <SettingsSection
      title={t("memoryAccess.ceiling.title")}
      description={t("memoryAccess.ceiling.hint")}
      descriptionId={hintId}
      box
      onSubmit={submit}
      foot={
        <ReasonButton
          type="submit"
          className={buttonVariants({ size: "sm" })}
          reason={reason}
          // aria-disabled, not disabled: a disabled button drops its focus.
          aria-disabled={save.isPending || undefined}
          disabled={value === undefined}
        >
          {t("memoryAccess.save")}
        </ReasonButton>
      }
    >
      {read.isPending && workspaceId !== "" ? (
        <Skeleton lines={3} label={t("memoryAccess.loading")} />
      ) : read.error ? (
        <LoadFailure error={read.error} onRetry={() => void read.refetch()} />
      ) : (
        <>
          <MemoryAccessChoice
            legend={t("memoryAccess.ceiling.title")}
            value={value}
            onChange={setPicked}
            disabled={reason !== undefined || current === undefined}
            describedBy={hintId}
          />
          {/* What saving does, said before the button that does it. */}
          <FieldDescription role="status">
            {lowered === undefined ? null : `${t(lowered)} `}
            {t("memoryAccess.ceiling.keep")}
          </FieldDescription>
        </>
      )}
    </SettingsSection>
  );
}

/** The ceiling as it stands, for someone who may not change it. */
export function MemoryCeilingValue() {
  const { t } = useI18n();
  const { client } = useWerft();
  const workspaceId = useMe()?.workspace?.id ?? "";
  const read = useQuery(ceilingQuery(client, workspaceId));
  if (absent(read.error)) return null;
  return (
    <SettingsSection
      title={t("memoryAccess.ceiling.title")}
      description={t("memoryAccess.ceiling.hint")}
      box
    >
      <div>
        {read.data
          ? t("memoryAccess.ceiling.value", {
              value: memoryAccessLabel(t, read.data.access_ceiling),
            })
          : "—"}
      </div>
    </SettingsSection>
  );
}
