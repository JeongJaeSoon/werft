import { useNavigate } from "@tanstack/react-router";
import {
  AppNavItem,
  AppNavKey,
  CommandSearch,
  type CommandSearchItem,
} from "@werft-ai/ui";
import { Search } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { type MessageKey, useI18n } from "../i18n/i18n.tsx";
import {
  ACCOUNT_ITEM,
  type NavGroup,
  type NavItem,
  useUnlistedScreens,
  useWorkspaceSettingsNavGroups,
} from "./app-sidebar.tsx";
import { FORMER_NAMES } from "./former-names.ts";
import { MAIN_CONTENT_ID } from "./main.tsx";
import { useFoundRows } from "./menu-search-found.tsx";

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
 * it finds the menu rows of both sides, the settings pages and the screens
 * that open from another one, by their words now and before a rename. Only
 * the screens the reader may open are found.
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
  const [typed, setTyped] = useState("");
  const found = useFoundRows(open, typed);
  const settings = useWorkspaceSettingsNavGroups();
  const unlisted = useUnlistedScreens();

  // Each opening starts empty; the rows of the words last typed stay until then,
  // so the row chosen is still found while the dialog closes.
  const show = () => {
    setTyped("");
    setOpen(true);
  };
  const showRef = useRef(show);
  showRef.current = show;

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
        showRef.current();
      }
    };
    document.addEventListener("keydown", openOnKey);
    return () => document.removeEventListener("keydown", openOnKey);
  }, []);

  const screens = t("shell.search.screens");
  type Row = NavItem & { readonly hash?: string };
  const rows = new Map<string, Row>();
  const items: CommandSearchItem[] = [...found.items];
  const add = (item: Row, under?: MessageKey) => {
    const id = `${item.label}:${item.to}`;
    rows.set(id, item);
    items.push({
      id,
      group: screens,
      label: t(item.label),
      sub: under && t(under),
      keywords: FORMER_NAMES[item.label],
      icon: <item.icon aria-hidden="true" />,
    });
  };
  for (const item of groups.flatMap((group) => group.items)) add(item);
  // A settings page says which settings it is in, as the settings list does.
  for (const group of settings) {
    for (const item of group.items) add(item, group.label);
  }
  add(ACCOUNT_ITEM);
  for (const screen of unlisted) add(screen, screen.under);

  const keys = isApple() ? "⌘K" : "Ctrl K";
  return (
    <>
      <AppNavItem
        variant="search"
        icon={<Search aria-hidden="true" />}
        end={<AppNavKey>{keys}</AppNavKey>}
        aria-keyshortcuts={isApple() ? "Meta+K" : "Control+K"}
        aria-haspopup="dialog"
        onClick={show}
      >
        {t("shell.search")}
      </AppNavItem>
      <CommandSearch
        open={open}
        onOpenChange={(next) => (next ? show() : setOpen(false))}
        items={items}
        onQueryChange={setTyped}
        onSelect={(chosen) => {
          const target = found.targets.get(chosen.id);
          const row = rows.get(chosen.id);
          const to =
            target ?? (row ? { to: row.to, hash: row.hash ?? "" } : undefined);
          if (!to) return;
          onNavigate();
          // Parked on the page, focus moves on to the next page's title, and
          // stays on the page when the row is the page already shown.
          document.getElementById(MAIN_CONTENT_ID)?.focus();
          void navigate(to);
        }}
        label={t("shell.search")}
        placeholder={t("shell.search.placeholder")}
        emptyMessage={found.pending ? null : t("shell.search.none")}
        hint={t("shell.search.hint")}
        resultCountMessage={(count) =>
          // Said once both lists answered, not once for each.
          found.pending ? "" : t("shell.search.count", { count })
        }
      />
    </>
  );
}
