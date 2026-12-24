import { useI18n } from "../i18n/i18n.tsx";

const MINUTE = 60_000;
/** Past this wait a request is drawn in the attention colour. */
const LATE_AFTER = 60 * MINUTE;

export const LATE = "text-(color:--werft-tone-attention-fg)";

export const isLate = (since: string, now: number) =>
  now - Date.parse(since) > LATE_AFTER;

/** How long a request has waited, in hours and minutes: "1시간 5분". */
export function useWaitText(): (since: string, now: number) => string {
  const { t } = useI18n();
  return (since, now) => {
    const minutes = Math.max(0, Math.floor((now - Date.parse(since)) / MINUTE));
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    if (hours > 0 && rest > 0)
      return t("inbox.wait.hoursMinutes", { hours, minutes: rest });
    if (hours > 0) return t("inbox.wait.hours", { hours });
    return minutes === 0
      ? t("inbox.wait.now")
      : t("inbox.wait.minutes", { minutes });
  };
}
