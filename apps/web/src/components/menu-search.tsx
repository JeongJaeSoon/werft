import { useNavigate } from "@tanstack/react-router";
import {
  AppNavItem,
  AppNavKey,
  CommandSearch,
  type CommandSearchItem,
} from "@werft-ai/ui";
import { List, Search, Users } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useI18n } from "../i18n/i18n.tsx";
import {
  type NavGroup,
  type NavItem,
  PERSONAL_SETTINGS_GROUP,
  useWorkspaceSettingsNavGroups,
} from "./app-sidebar.tsx";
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

// No rows of the sidebar's list, but screens to find.
const WORK_SCREENS: readonly NavItem[] = [
  { to: "/my-sessions", label: "shell.mySessions", icon: List },
  { to: "/teams", label: "teams.title", icon: Users },
];

// The screens listed before anything is typed.
const AT_REST: readonly NavItem["to"][] = [
  "/inbox",
  "/my-sessions",
  "/teams",
  "/",
];

const OPEN_EVENT = "werft:open-menu-search";

/** Opens the search dialog from a place other than the sidebar's row. */
export const openMenuSearch = () =>
  document.dispatchEvent(new Event(OPEN_EVENT));

/**
 * The sidebar's search row and the dialog it opens, also with ⌘K (Ctrl K):
 * it finds the menu rows of both sides and the settings pages, by their
 * words. Only the rows the sidebar would show the reader are found.
 */
export function MenuSearch({
  groups,
  onNavigate,
}: {
  readonly groups: readonly [work: NavGroup, admin: NavGroup];
  readonly onNavigate: () => void;
}) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const found = useFoundRows(open, typed);
  const settings = useWorkspaceSettingsNavGroups();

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
    const openOnAsk = () => showRef.current();
    document.addEventListener("keydown", openOnKey);
    document.addEventListener(OPEN_EVENT, openOnAsk);
    return () => {
      document.removeEventListener("keydown", openOnKey);
      document.removeEventListener(OPEN_EVENT, openOnAsk);
    };
  }, []);

  const screens = t("shell.search.screens");
  const rows = new Map<string, NavItem>();
  const listed: CommandSearchItem[] = [];
  const add = (group: NavGroup, sub: string | undefined) => {
    for (const item of group.items) {
      const id = `${group.label}:${item.to}`;
      rows.set(id, item);
      listed.push({
        id,
        group: screens,
        label: t(item.label),
        sub,
        icon: <item.icon aria-hidden="true" />,
      });
    }
  };
  const [work, admin] = groups;
  add({ ...work, items: [...work.items, ...WORK_SCREENS] }, undefined);
  add(admin, undefined);
  // A settings page says which settings it is in, as the settings list does.
  for (const group of [...settings, PERSONAL_SETTINGS_GROUP]) {
    add(group, t(group.label));
  }
  const items: CommandSearchItem[] = [
    ...found.items,
    ...(typed.trim()
      ? listed
      : AT_REST.flatMap(
          (to) => listed.find((item) => rows.get(item.id)?.to === to) ?? [],
        )),
  ];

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
          const to = target ?? (row ? { to: row.to } : undefined);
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
