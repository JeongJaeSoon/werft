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
  type NavItem,
  type NavScreens,
  useUnlistedScreens,
  useWorkspaceSettingsNavGroups,
} from "../menu/menus.ts";
import { PART_SCREENS, partsOf } from "../menu/parts.tsx";
import { SCREENS } from "../menu/screens.ts";
import { MAIN_CONTENT_ID } from "./main.tsx";
import { useFoundRows } from "./menu-search-found.tsx";
import { useSettingRows } from "./menu-search-settings.tsx";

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

// The screens listed before anything is typed.
const AT_REST: readonly NavItem["id"][] = [
  "inbox",
  "mySessions",
  "teams",
  "home",
];

const OPEN_EVENT = "werft:open-menu-search";

/** Opens the search dialog from a place other than the sidebar's row. */
export const openMenuSearch = () =>
  document.dispatchEvent(new Event(OPEN_EVENT));

/**
 * The sidebar's search row and the dialog it opens, also with ⌘K (Ctrl K):
 * it finds the menu's screens, the settings pages, the screens that open from
 * another one and each setting, by their words now and before a rename. Only
 * what the reader may open is found.
 */
export function MenuSearch({
  screens,
  onNavigate,
}: {
  readonly screens: NavScreens;
  readonly onNavigate: () => void;
}) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const found = useFoundRows(open, typed);
  const settings = useWorkspaceSettingsNavGroups();
  const unlisted = useUnlistedScreens();
  const settingRows = useSettingRows([
    ...screens.rest,
    ...settings.flatMap(({ items: pages }) => pages),
    ...unlisted,
  ]);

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

  const group = t("shell.search.screens");
  const rows = new Map<string, NavItem>();
  const listed: CommandSearchItem[] = [];
  const add = (item: NavItem, under?: MessageKey) => {
    rows.set(item.id, item);
    listed.push({
      id: item.id,
      group,
      label: t(item.label),
      sub: under && t(under),
      keywords: SCREENS[item.id].former,
      icon: <item.icon aria-hidden="true" />,
    });
  };
  for (const item of [...screens.work, ...screens.rest]) add(item);
  // A settings page says which settings it is in, as the settings list does.
  for (const { items: pages, label } of settings) {
    for (const item of pages) add(item, label);
  }
  add(ACCOUNT_ITEM);
  for (const screen of unlisted) add(screen, screen.under);
  // A page kept in parts is found by each part's name and its sections'.
  for (const screen of PART_SCREENS) {
    const page = rows.get(screen);
    if (!page) continue;
    for (const { name, sections } of partsOf(screen)) {
      const under = `${t(page.label)} › ${t(name)}`;
      for (const [index, { id, label }] of [
        { id: sections[0]?.id ?? "", label: name },
        // Less those the search has under the page already, and an account's:
        // the agent keys are not everyone's.
        ...sections.filter(
          (section) =>
            screen !== "account" &&
            section.label !== name &&
            ![...listed, ...settingRows.items].some(
              (item) =>
                item.label === t(section.label) &&
                item.sub?.startsWith(t(page.label)),
            ),
        ),
      ].entries()) {
        const key = `${screen}#${id}:${index}`;
        rows.set(key, { ...page, hash: id });
        listed.push({
          id: key,
          group,
          label: t(label),
          sub: index === 0 ? t(page.label) : under,
          keywords:
            label === "workspace.danger" ? t("part.dangerWords") : undefined,
          icon: <page.icon aria-hidden="true" />,
        });
      }
    }
  }
  const items: CommandSearchItem[] = [
    ...found.items,
    ...(typed.trim()
      ? [...listed, ...settingRows.items]
      : AT_REST.flatMap((id) => listed.find((item) => item.id === id) ?? [])),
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
          const target =
            found.targets.get(chosen.id) ?? settingRows.targets.get(chosen.id);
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
        closeLabel={t("common.close")}
        resultCountMessage={(count) =>
          // Said once both lists answered, not once for each.
          found.pending ? "" : t("shell.search.count", { count })
        }
      />
    </>
  );
}
