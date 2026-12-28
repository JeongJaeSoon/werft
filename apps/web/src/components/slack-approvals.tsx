import {
  keepPreviousData,
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { type ApiClient, isApiError, unwrap } from "@werft-ai/client";
import type {
  ListSlackAppApprovalsQuery,
  ListSlackAppApprovalsResponse,
  SlackAppApprovalReturn,
  SlackMissingFeature,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  StatusDot,
  type StatusDotStatus,
  StatusText,
  Text,
} from "@werft-ai/ui";
import type { ReactNode } from "react";
import { administeredAgentsQuery, queryKeysOf } from "../api/queries.ts";
import { useHasPermission, useMe } from "../auth/guard.tsx";
import { knownCodeLabel, type Translate } from "../i18n/i18n.tsx";
import { useLeave } from "../services.tsx";

export const SLACK_APPROVALS_PATH = "/agents/slack-approvals";

/** A filter left out matches every app. */
export interface SlackApprovalFilters {
  readonly q?: string;
  readonly state?: NonNullable<ListSlackAppApprovalsQuery["state"]>;
  readonly feature?: SlackMissingFeature["feature"];
  readonly page?: number;
}

/** Under "agents", so whatever refreshes the agents refreshes the approvals. */
export function slackApprovalsQuery(
  client: ApiClient,
  workspaceId: string,
  filters: SlackApprovalFilters = {},
) {
  return queryOptions({
    queryKey: [...queryKeysOf(client).agents, { slackApprovals: filters }],
    queryFn: () =>
      unwrap(
        client.GET("/v1/workspaces/{id}/slack/app-approvals", {
          params: {
            path: { id: workspaceId },
            query: { page: 1, ...filters },
          },
        }),
      ) as Promise<ListSlackAppApprovalsResponse>,
    // Picking a filter keeps the rows on screen until its list arrives.
    placeholderData: keepPreviousData,
  });
}

/** The apps that still wait for a person in Slack. */
export const slackApprovalsLeft = ({
  counts,
}: ListSlackAppApprovalsResponse): number =>
  counts.needs_approval + counts.unfinished;

/**
 * The Slack apps the reader can approve, over the whole list. Asked only of
 * someone who manages an agent; `access` says whether the reader is one.
 */
export function useSlackApprovals() {
  const { client } = useWerft();
  const workspaceId = useMe()?.workspace?.id;
  const everywhere = useHasPermission("binding.manage");
  const administered = useQuery({
    ...administeredAgentsQuery(client),
    enabled: !everywhere,
  });
  const manages = everywhere || (administered.data?.items.length ?? 0) > 0;
  const read = useQuery({
    ...slackApprovalsQuery(client, workspaceId ?? ""),
    enabled: manages && workspaceId !== undefined,
  });
  const access: "pending" | "none" | "some" = administered.isLoading
    ? "pending"
    : !manages || isApiError(read.error, "FORBIDDEN")
      ? "none"
      : "some";
  // A failed refresh keeps the old answer, which may name an approved app.
  const approvals = read.isError ? undefined : read.data;
  return {
    access,
    everywhere,
    read,
    approvals,
    /** Whether the count can be trusted: none yet is not none. */
    known: access === "none" ? !administered.isError : read.isSuccess,
    left: approvals ? slackApprovalsLeft(approvals) : 0,
  };
}

export const slackFeatureName = (t: Translate, feature: string): string =>
  knownCodeLabel(t, "slackApprovals.feature", feature);

export const slackFeatureNames = (
  t: Translate,
  missing: readonly Pick<SlackMissingFeature, "feature">[],
): string =>
  missing.map(({ feature }) => slackFeatureName(t, feature)).join(", ");

/** The one to-do that stands for every app left, wherever a screen lists it. */
export const slackApprovalsTodo = (
  t: Translate,
  approvals: ListSlackAppApprovalsResponse,
) => ({
  title: t("slackApprovals.todo", { count: slackApprovalsLeft(approvals) }),
  note: t("slackApprovals.todoNote", {
    features: slackFeatureNames(t, approvals.missing_features),
  }),
});

/** Where the approvals stand, with what to do about it at the end of the line. */
export function SlackApprovalBanner({
  status,
  label,
  children,
  actions,
}: {
  readonly status: StatusDotStatus;
  /** The state's word, where the sentence does not say it itself. */
  readonly label?: string;
  readonly children: ReactNode;
  readonly actions?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-card border bg-card px-3 py-2.5 text-control">
      {label === undefined ? (
        <StatusDot status={status} />
      ) : (
        <StatusText status={status}>{label}</StatusText>
      )}
      <Text as="span" variant="sub" className="flex-1 basis-60">
        {children}
      </Text>
      {actions}
    </div>
  );
}

/**
 * Sends the reader to Slack to approve an agent's app. `held` from the click
 * until the page is shown again, so a second app is not started meanwhile.
 */
export function useSlackApprovalStart(returnTo: SlackAppApprovalReturn) {
  const { client } = useWerft();
  const cache = useQueryClient();
  const [held, leaveFor] = useLeave();
  const start = useMutation({
    mutationFn: (agentId: string) =>
      leaveFor(async () => {
        const { authorize_url } = await unwrap(
          client.POST("/v1/agents/{id}/slack/app/approval/start", {
            params: { path: { id: agentId } },
            body: { return_to: returnTo },
          }),
        );
        return authorize_url;
      }),
    // The app, its state or the token may have changed since the list was read.
    onError: () =>
      cache.invalidateQueries({ queryKey: queryKeysOf(client).agents }),
  });
  return { start, held };
}
