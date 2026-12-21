import { useI18n } from "../i18n/i18n.tsx";
import { useOpenEgressRequestCount } from "../routes/egress-allow-requests-data.ts";
import type { Attention } from "./skill-pending-marker.tsx";

/** For the workspace managers only: open address requests. */
export function useEgressRequestAttention(): Attention {
  const { t } = useI18n();
  const open = useOpenEgressRequestCount();
  return {
    count: open,
    label: open > 0 ? t("networkAccess.requests.marker", { count: open }) : "",
  };
}
