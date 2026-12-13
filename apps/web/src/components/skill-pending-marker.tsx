import { useI18n } from "../i18n/i18n.tsx";
import {
  usePendingSkillCount,
  useSkillUpdateCount,
} from "../routes/skills-data.ts";

export function NavCount({
  count,
  dot,
  label,
}: {
  readonly count: number;
  readonly dot: string;
  readonly label: string;
}) {
  return (
    <>
      <span
        data-slot="nav-count"
        aria-hidden="true"
        title={label}
        className="flex items-center gap-1.5 text-caption text-muted-foreground tabular-nums"
      >
        <span className={`size-1.5 rounded-full ${dot}`} />
        {count}
      </span>
      <span className="sr-only"> {label}</span>
    </>
  );
}

/**
 * Beside a menu item, for the workspace managers only (only they ask): skill
 * versions waiting for review, and apart from them, repository skills to
 * look at (an update's notice, a held-back update, no version). Each has its
 * own dot and words.
 */
export function SkillPendingMarker() {
  const { t } = useI18n();
  const pending = usePendingSkillCount();
  const updates = useSkillUpdateCount();
  if (pending === 0 && updates === 0) return null;
  return (
    <span className="ml-auto flex items-center gap-2">
      {pending > 0 ? (
        <NavCount
          count={pending}
          dot="bg-(--werft-color-accent)"
          label={t("skills.pendingMarker", { count: pending })}
        />
      ) : null}
      {updates > 0 ? (
        <NavCount
          count={updates}
          dot="bg-(--werft-color-status-dot-wait)"
          label={t("skills.updateMarker", { count: updates })}
        />
      ) : null}
    </span>
  );
}
