import type { UseQueryResult } from "@tanstack/react-query";
import type { GitHubSettingsResponse } from "@werft-ai/contracts";
import type { MessageKey } from "../i18n/i18n.tsx";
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

export function githubStep(app: UseQueryResult<GitHubSettingsResponse>): Step {
  return {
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
