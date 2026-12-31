import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type ApiError,
  type components,
  isApiError,
  unwrap,
} from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
import {
  FieldError,
  NativeSelect,
  NativeSelectOption,
  RowList,
  SettingRow,
  Switch,
} from "@werft-ai/ui";
import { useState } from "react";
import { scopedKey } from "../../api/queries.ts";
import { useRole } from "../../auth/guard.tsx";
import { LoadFailure } from "../../components/load-failure.tsx";
import { useI18n } from "../../i18n/i18n.tsx";
import { browserZone } from "./routine-form.tsx";
import { routineRefusal } from "./routines.tsx";

type Digest = components["schemas"]["AgentRoutineDigest"];
type DigestRequest = components["schemas"]["AgentRoutineDigestRequest"];

const HOURS = Array.from(
  { length: 24 },
  (_, hour) => `${String(hour).padStart(2, "0")}:00`,
);

/** The one most of them keep, the first of two that tie. */
function mostUsed(zones: readonly string[]): string | undefined {
  const counts = new Map<string, number>();
  for (const zone of zones) counts.set(zone, (counts.get(zone) ?? 0) + 1);
  return [...counts].sort(([, a], [, b]) => b - a)[0]?.[0];
}

/**
 * Whether the agent posts one digest of its overnight runs in each channel,
 * and the hours it covers, saved as they are picked. For the agent's
 * managers and the workspace's owners: the server takes it from nobody else.
 */
export function RoutineDigestSetting({
  agentId,
  zones,
}: {
  readonly agentId: string;
  /** The time zones of the agent's routines. */
  readonly zones: readonly string[];
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const role = useRole();
  const queryClient = useQueryClient();
  const [notice, setNotice] = useState("");
  const queryKey = scopedKey(client, "agent-routine-digest", agentId);
  const params = { path: { id: agentId } };
  const read = useQuery({
    queryKey,
    queryFn: () =>
      unwrap(
        client.GET("/v1/agents/{id}/routine-digest", { params }),
      ) as Promise<Digest>,
    retry: false,
  });
  const save = useMutation<Digest, ApiError, DigestRequest>({
    onMutate: () => setNotice(""),
    mutationFn: (body) =>
      unwrap(client.PUT("/v1/agents/{id}/routine-digest", { params, body })),
    onSuccess: (saved) => {
      queryClient.setQueryData(queryKey, saved);
      setNotice(t("agent.routines.digest.saved"));
    },
    // Another manager may have moved it, or taken the permission away.
    onError: () => queryClient.invalidateQueries({ queryKey }),
  });

  // An api from before the digest answers 404 for its path.
  if (isApiError(read.error) && read.error.status === 404) return null;
  if (read.error) {
    return (
      <LoadFailure error={read.error} onRetry={() => void read.refetch()} />
    );
  }
  if (read.data === undefined) return null;
  const stored = read.data;
  const digest: Digest = save.isPending
    ? { ...stored, ...save.variables }
    : stored;
  const zone =
    digest.time_zone === null || !digest.enabled
      ? (mostUsed(zones) ?? digest.time_zone ?? browserZone())
      : digest.time_zone;
  const change = (over: DigestRequest) => {
    if (save.isPending) return;
    save.mutate({
      ...over,
      ...(zone === stored.time_zone ? {} : { time_zone: zone }),
    });
  };
  const hour = (
    which: "starts_at" | "ends_at",
    label: string,
    other: string,
  ) => (
    <NativeSelect
      aria-label={label}
      value={digest[which]}
      aria-disabled={save.isPending || undefined}
      onChange={(event) => change({ [which]: event.target.value })}
    >
      {[...new Set([...HOURS, digest[which]])]
        .filter((time) => time !== other)
        .sort()
        .map((time) => (
          <NativeSelectOption key={time} value={time}>
            {time}
          </NativeSelectOption>
        ))}
    </NativeSelect>
  );
  const title = t("agent.routines.digest.title");
  return (
    <div className="mt-4 flex min-w-0 flex-col gap-2 [--werft-row-padding-x:var(--werft-space-4)]">
      <RowList variant="joined" aria-label={title}>
        <SettingRow
          title={title}
          description={t("agent.routines.digest.hint")}
          meta={
            save.error ? (
              <FieldError>{routineRefusal(t, save.error, role)}</FieldError>
            ) : null
          }
          control={
            <Switch
              checked={digest.enabled}
              aria-disabled={save.isPending || undefined}
              onCheckedChange={(enabled) => change({ enabled })}
            />
          }
        />
        {digest.enabled ? (
          <SettingRow
            stackOnPhone
            title={t("agent.routines.digest.hours")}
            description={t("agent.routines.digest.hoursHint", { zone })}
            actions={
              <>
                {hour(
                  "starts_at",
                  t("agent.routines.digest.starts_at"),
                  digest.ends_at,
                )}
                <span aria-hidden="true">~</span>
                {hour(
                  "ends_at",
                  t("agent.routines.digest.ends_at"),
                  digest.starts_at,
                )}
              </>
            }
          />
        ) : null}
      </RowList>
      <output
        aria-live="polite"
        className={notice ? "text-control" : "sr-only"}
      >
        {notice}
      </output>
    </div>
  );
}
