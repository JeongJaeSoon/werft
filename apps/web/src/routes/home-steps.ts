import type { UseQueryResult } from "@tanstack/react-query";
import type { GitHubSettingsResponse } from "@werft-ai/contracts";
import { useState } from "react";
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
 * Whether this person skipped the GitHub step here. Kept in this browser per
 * workspace; storage that refuses the write still hides the step until reload.
 */
export function useGitHubSkip(workspaceId: string): {
  readonly skipped: boolean;
  readonly skip: () => void;
} {
  const key = `ap.home.skip-github.${workspaceId}`;
  const [skippedNow, setSkippedNow] = useState(false);
  let stored = false;
  try {
    stored = globalThis.localStorage?.getItem(key) === "1";
  } catch {
    // Storage can be blocked for reading too; the step then stays.
  }
  return {
    skipped: skippedNow || stored,
    skip: () => {
      try {
        globalThis.localStorage?.setItem(key, "1");
      } catch {
        // Hidden for this page load only.
      }
      setSkippedNow(true);
    },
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
