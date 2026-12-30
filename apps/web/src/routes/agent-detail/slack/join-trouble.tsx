import { Badge, Popover, PopoverContent, PopoverTrigger } from "@werft-ai/ui";
import { useI18n } from "../../../i18n/i18n.tsx";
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
 * A live binding whose bot Slack kept out. A channel the bot left or Slack
 * deleted already says so with its status.
 */
export function joinTroubleOf(
  binding: Binding | undefined,
): keyof typeof JOIN_TROUBLE | null {
  const state = binding?.membership?.state;
  if (binding?.status === "left" || binding?.status === "gone") return null;
  return state === "join_failed" || state === "config_error" ? state : null;
}

/** The trouble in a badge; why, with Slack's code, and how to retry, on a press. */
export function JoinTrouble({
  kind,
  error,
  name,
}: {
  readonly kind: keyof typeof JOIN_TROUBLE;
  readonly error: string | null | undefined;
  readonly name: string;
}) {
  const { t } = useI18n();
  const copy = JOIN_TROUBLE[kind];
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Badge asChild variant={copy.variant}>
          <button
            type="button"
            aria-label={t("slack.joinTroubleOf", {
              state: t(copy.badge),
              channel: name,
            })}
          >
            {t(copy.badge)}
          </button>
        </Badge>
      </PopoverTrigger>
      <PopoverContent>
        <p className="m-0 [overflow-wrap:anywhere]">
          {error
            ? `${t(copy.why)} ${t("slack.slackErrorCode", { code: error })}`
            : t(copy.why)}
        </p>
        <p className="m-0">{t(copy.retry)}</p>
      </PopoverContent>
    </Popover>
  );
}
