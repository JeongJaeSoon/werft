import { Badge } from "@werft-ai/ui";
import type { ReactNode } from "react";
import type { Translate } from "../../../i18n/i18n.tsx";
import type { Binding } from "./shared.ts";

const JOIN_TROUBLE = {
  join_failed: {
    badge: "slack.joinFailed",
    variant: "red",
    why: "slack.joinFailedWhy",
    retry: "slack.joinFailedRetry",
  },
  config_error: {
    badge: "slack.configError",
    variant: "amber",
    why: "slack.configErrorWhy",
    retry: "slack.configErrorRetry",
  },
} as const;

/**
 * A live binding whose bot Slack kept out: the trouble in a badge, and for the
 * row's window why, with Slack's code, and how to retry. Undefined for any
 * other; a channel the bot left or Slack deleted already says so with its
 * status.
 */
export function joinTrouble(
  t: Translate,
  binding: Binding | undefined,
): { readonly badge: ReactNode; readonly details: ReactNode } | undefined {
  const state = binding?.membership?.state;
  if (binding?.status === "left" || binding?.status === "gone")
    return undefined;
  if (state !== "join_failed" && state !== "config_error") return undefined;
  const copy = JOIN_TROUBLE[state];
  const error = binding?.membership?.error;
  return {
    badge: <Badge variant={copy.variant}>{t(copy.badge)}</Badge>,
    details: (
      <>
        <p className="m-0 [overflow-wrap:anywhere]">
          {error
            ? `${t(copy.why)} ${t("slack.slackErrorCode", { code: error })}`
            : t(copy.why)}
        </p>
        <p className="m-0">{t(copy.retry)}</p>
      </>
    ),
  };
}
