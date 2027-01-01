import type { CommandSearchItem } from "@werft-ai/ui";
import { useMe } from "../auth/guard.tsx";
import { type MessageKey, useI18n } from "../i18n/i18n.tsx";
import type { NavItem } from "../menu/menus.ts";
import {
  changeOf,
  FORMER_SETTING_NAMES,
  NO_ROW,
  PLACED_SETTINGS,
} from "../menu/setting-places.ts";

export interface SettingTarget {
  readonly to: NavItem["to"] | "/audit-log/view";
  readonly hash: string;
  readonly search?: { readonly tab: string };
}

/**
 * The settings the reader may change, by name now and before a rename, each
 * with the address of its row. One on a screen that is not in `screens`, or
 * that asks for a permission the reader lacks, is not found.
 */
export function useSettingRows(screens: readonly NavItem[]): {
  readonly items: readonly CommandSearchItem[];
  readonly targets: ReadonlyMap<string, SettingTarget>;
} {
  const { t } = useI18n();
  const permissions = useMe()?.permissions ?? [];
  const items: CommandSearchItem[] = [];
  const targets = new Map<string, SettingTarget>();
  for (const { id, screen, section, tab } of PLACED_SETTINGS) {
    // The audit view is a tab of the audit log.
    const view = screen === "auditView";
    const on = screens.find((one) => one.id === (view ? "auditLog" : screen));
    if (!on || NO_ROW[id] || !permissions.includes(changeOf(id))) continue;
    const key = `setting:${id}`;
    items.push({
      id: key,
      group: t("shell.search.settings"),
      label: t(`setting.${id}.name` as MessageKey),
      sub: `${t(on.label)} › ${t(section.title)}`,
      keywords: FORMER_SETTING_NAMES[id],
      icon: <on.icon aria-hidden="true" />,
    });
    targets.set(key, {
      to: view ? "/audit-log/view" : on.to,
      hash: id,
      ...(tab !== undefined && { search: { tab } }),
    });
  }
  return { items, targets };
}
