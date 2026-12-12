import { useI18n } from "../i18n/i18n.tsx";
import { useOpenEgressRequestCount } from "../routes/egress-allow-requests-data.ts";
import { NavCount } from "./skill-pending-marker.tsx";

/** Beside a menu item, for the workspace managers only: open address requests. */
export function EgressRequestMarker() {
  const { t } = useI18n();
  const open = useOpenEgressRequestCount();
  if (open === 0) return null;
  return (
    <span className="ml-auto flex items-center gap-2">
      <NavCount
        count={open}
        dot="bg-(--werft-color-accent)"
        label={t("networkAccess.requests.marker", { count: open })}
      />
    </span>
  );
}
