import { useNavigate } from "@tanstack/react-router";
import {
  AppNavItem,
  AppNavKey,
  CommandSearch,
  type CommandSearchItem,
} from "@werft-ai/ui";
import { Search } from "lucide-react";
import { useEffect, useState } from "react";
import { useI18n } from "../i18n/i18n.tsx";
import {
  type NavGroup,
  type NavItem,
  PERSONAL_SETTINGS_GROUP,
  useWorkspaceSettingsNavGroups,
} from "./app-sidebar.tsx";
import { MAIN_CONTENT_ID } from "./main.tsx";

// The key the platform's own shortcuts use: ⌘ on Apple devices, Ctrl elsewhere.
// Read per use, not once: a test sets the platform.
const isApple = () =>
  /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? "");

const OTHER_OPEN_DIALOG = ["dialog", "alertdialog"]
  .map(
    (role) =>
      `[role="${role}"][data-state="open"]:not([data-slot="command-search"])`,
  )
  .join(", ");

/**
 * The sidebar's search row and the dialog it opens, also with ⌘K (Ctrl K):
 * it finds the menu rows of both sides and the settings pages, by their
 * words. Only the rows the sidebar would show the reader are found.
 */
export function MenuSearch({
  groups,
  onNavigate,
}: {
  readonly groups: readonly NavGroup[];
  readonly onNavigate: () => void;
}) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const settings = useWorkspaceSettingsNavGroups();

  useEffect(() => {
    const openOnKey = (event: KeyboardEvent) => {
      // Over another dialog it would lead away from what is typed there. The
      // kit's dialogs (Radix) carry no aria-modal, so they are found by role.
      if (document.querySelector(OTHER_OPEN_DIALOG)) return;
      // Mid-composition keys belong to the input method.
      if (event.isComposing || event.keyCode === 229) return;
      // A Mac's Ctrl+K is the text field's "delete to end of line".
      const apple = isApple();
      if (
        (apple ? event.metaKey : event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "k"
      ) {
        event.preventDefault();
        setOpen(true);
      }
    };
    document.addEventListener("keydown", openOnKey);
    return () => document.removeEventListener("keydown", openOnKey);
  }, []);

  const screens = t("shell.search.screens");
  const rows = new Map<string, NavItem>();
  const items: CommandSearchItem[] = [];
  const add = (group: NavGroup, sub: string | undefined) => {
    for (const item of group.items) {
      const id = `${group.label}:${item.to}`;
      rows.set(id, item);
      items.push({
        id,
        group: screens,
        label: t(item.label),
        sub,
        icon: <item.icon aria-hidden="true" />,
      });
    }
  };
  for (const group of groups) add(group, undefined);
  // A settings page says which settings it is in, as the settings list does.
  for (const group of [...settings, PERSONAL_SETTINGS_GROUP]) {
    add(group, t(group.label));
  }

  const keys = isApple() ? "⌘K" : "Ctrl K";
  return (
    <>
      <AppNavItem
        variant="search"
        icon={<Search aria-hidden="true" />}
        end={<AppNavKey>{keys}</AppNavKey>}
        aria-keyshortcuts={isApple() ? "Meta+K" : "Control+K"}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        {t("shell.search")}
      </AppNavItem>
      <CommandSearch
        open={open}
        onOpenChange={setOpen}
        items={items}
        onSelect={(chosen) => {
          const row = rows.get(chosen.id);
          if (!row) return;
          onNavigate();
          // Parked on the page, focus moves on to the next page's title, and
          // stays on the page when the row is the page already shown.
          document.getElementById(MAIN_CONTENT_ID)?.focus();
          void navigate({ to: row.to });
        }}
        label={t("shell.search")}
        placeholder={t("shell.search.placeholder")}
        emptyMessage={t("shell.search.none")}
        hint={t("shell.search.hint")}
        resultCountMessage={(count) => t("shell.search.count", { count })}
      />
    </>
  );
}
