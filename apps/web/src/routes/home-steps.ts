import {
  type UseQueryResult,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { type ApiError, unwrap } from "@werft-ai/client";
import type { GitHubSettingsResponse } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { queryKeys } from "../api/queries.ts";
import { refusalText, useMe, useRole } from "../auth/guard.tsx";
import { type MessageKey, useI18n } from "../i18n/i18n.tsx";
import { githubAppState } from "./workspace-github-access.tsx";

/** Done, not yet, or not knowable here (the list refused this viewer, or failed). */
export type StepState = "done" | "pending" | "unknown";

export interface Step {
  readonly key: MessageKey;
  readonly state: StepState;
  readonly to?:
    | "/members"
    | "/agents"
    | "/sessions"
    | "/settings/workspace/model-connections"
    | "/settings/workspace/integrations/github";
  /** Every step says how it gets done, so every row has the same two lines. */
  readonly hint: MessageKey;
  /** A step that can be left out says so; its row then offers to skip it. */
  readonly onSkip?: () => void;
}

export function stateOf(query: {
  readonly isSuccess: boolean;
  readonly isError: boolean;
  readonly data?: boolean | undefined;
}): StepState {
  if (query.isError) return "unknown";
  return query.isSuccess && query.data ? "done" : "pending";
}

export function slackStep(counts: {
  readonly isSuccess: boolean;
  readonly isError: boolean;
  readonly data?:
    | { readonly counts: { readonly slack_installed?: number | undefined } }
    | undefined;
}): Step {
  const installed = counts.data?.counts.slack_installed;
  return {
    key: "home.checklist.slack",
    // A server older than the count does not say; that is not "none".
    state: stateOf({
      isSuccess: counts.isSuccess,
      isError: counts.isError || (counts.isSuccess && installed === undefined),
      data: (installed ?? 0) > 0,
    }),
    to: "/agents",
    hint: "home.checklist.slackHint",
  };
}

/**
 * Whether an owner left the GitHub step out. The workspace keeps it, so no
 * other owner is asked for a step this team does not use.
 */
export function useGitHubSkip(): {
  readonly skipped: boolean;
  readonly skip: () => void;
  /** Why the last skip was not saved. */
  readonly failure: string | null;
} {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const workspace = useMe()?.workspace;
  const role = useRole();
  const save = useMutation<unknown, ApiError>({
    mutationFn: () =>
      unwrap(
        client.POST("/v1/workspaces/{id}/github-setup-skip", {
          params: { path: { id: workspace?.id ?? "" } },
          body: { github_setup_skipped: true },
        }),
      ),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.me }),
  });
  return {
    skipped:
      save.isSuccess || workspace?.settings.github_setup_skipped === true,
    skip: () => {
      if (!save.isPending) save.mutate();
    },
    failure: save.error
      ? refusalText(t, save.error, "workspace.manage", role)
      : null,
  };
}

export function githubStep(
  app: UseQueryResult<GitHubSettingsResponse>,
  onSkip: () => void,
): Step {
  return {
    onSkip,
    key: "home.checklist.github",
    state: app.isSuccess
      ? githubAppState(app.data)
      : app.isError
        ? "unknown"
        : "pending",
    to: "/settings/workspace/integrations/github",
    hint: "home.checklist.githubHint",
  };
}
