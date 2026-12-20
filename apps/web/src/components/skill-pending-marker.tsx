import { useI18n } from "../i18n/i18n.tsx";
import {
  usePendingSkillCount,
  useSkillUpdateCount,
} from "../routes/skills-data.ts";

/** What waits on the reader: one count, and words naming each part of it. */
export interface Attention {
  readonly count: number;
  readonly label: string;
}

/** The parts added up; the words of the parts with something in them. */
export function attentionOf(parts: readonly Attention[]): Attention {
  const some = parts.filter((part) => part.count > 0);
  return {
    count: some.reduce((sum, part) => sum + part.count, 0),
    label: some.map((part) => part.label).join(" "),
  };
}

/**
 * For the workspace managers only (only they ask): skill versions waiting for
 * review, and repository skills to look at (an update's notice, a held-back
 * update, no version).
 */
export function useSkillAttention(): Attention {
  const { t } = useI18n();
  const pending = usePendingSkillCount();
  const updates = useSkillUpdateCount();
  return attentionOf([
    { count: pending, label: t("skills.pendingMarker", { count: pending }) },
    { count: updates, label: t("skills.updateMarker", { count: updates }) },
  ]);
}
