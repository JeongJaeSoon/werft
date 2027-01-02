import { useQuery } from "@tanstack/react-query";
import { type ApiClient, type components, unwrap } from "@werft-ai/client";
import { queryKeysOf, scopedKey } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import { type StatusDotStatus, StatusText } from "@werft-ai/ui";
import { type MessageKey, useI18n } from "../i18n/i18n.tsx";

export type RepositoryEnvironment =
  components["schemas"]["RepositoryEnvironment"];
type State = RepositoryEnvironment["state"];

const STATE = {
  none: { dot: "idle", label: "repoEnv.state.none" },
  finding: { dot: "run", label: "repoEnv.state.finding" },
  proposal: { dot: "wait", label: "repoEnv.state.proposal" },
  running: { dot: "run", label: "repoEnv.state.running" },
  ready: { dot: "done", label: "repoEnv.state.ready" },
  failed: { dot: "failed", label: "repoEnv.state.failed" },
  secret: { dot: "idle", label: "repoEnv.state.each" },
  outside: { dot: "idle", label: "repoEnv.state.each" },
} as const satisfies Record<
  State,
  { readonly dot: StatusDotStatus; readonly label: MessageKey }
>;

export function EnvironmentState({
  state,
  className,
}: {
  readonly state: State;
  readonly className?: string;
}) {
  const { t } = useI18n();
  const { dot, label } = STATE[state];
  return (
    <StatusText status={dot} className={className}>
      {t(label)}
    </StatusText>
  );
}

// A preparation or the session asked for one ends while the page is open.
const UNDER_WAY_MS = 10_000;
const beat = (states: readonly State[]) =>
  states.some((state) => state === "running" || state === "finding")
    ? UNDER_WAY_MS
    : false;

/** From an agent's own list with it, from the workspace's without. */
export const environmentsKey = (
  client: ApiClient,
  agentId: string | undefined,
) =>
  agentId === undefined
    ? scopedKey(client, "workspace", "repository-environments")
    : ([
        ...queryKeysOf(client).agent(agentId),
        "repository-environments",
      ] as const);

/** Which agent's list it was opened from, as the server asks it. */
export const fromList = (agentId: string | undefined) =>
  agentId === undefined ? {} : { agent_id: agentId };

/** How each repository of the list stands, by its id. */
export function useEnvironmentStates(
  agentId?: string,
): ReadonlyMap<string, State> | undefined {
  const { client } = useWerft();
  return useQuery({
    queryKey: environmentsKey(client, agentId),
    queryFn: () =>
      unwrap(
        client.GET("/v1/repository-environments", {
          params: { query: fromList(agentId) },
        }),
      ),
    select: ({ items }) =>
      new Map(items.map((item) => [item.repository_id, item.state])),
    refetchInterval: ({ state: { data } }) =>
      beat(data?.items.map(({ state }) => state) ?? []),
  }).data;
}

export const environmentQuery = (
  client: ApiClient,
  repositoryId: string,
  agentId: string | undefined,
) => ({
  queryKey: [...environmentsKey(client, agentId), repositoryId],
  queryFn: () =>
    unwrap(
      client.GET("/v1/repository-environments/{repository_id}", {
        params: {
          path: { repository_id: repositoryId },
          query: fromList(agentId),
        },
      }),
    ),
  refetchInterval: ({
    state: { data },
  }: {
    state: { data: RepositoryEnvironment | undefined };
  }) => beat(data ? [data.state] : []),
});
