import {
  ACCOUNT_ROW,
  ADMIN_MENU,
  CONSOLE_GROUPS,
  type ConsoleRow,
  type ConsoleScreen,
  UNDER_MENU,
  WORK_MENU,
  WORKSPACE_MENU,
} from "@werft-ai/react";
import { useMe } from "../auth/guard.tsx";
import { useSlackApprovals } from "../components/slack-approvals.tsx";
import type { MessageKey } from "../i18n/i18n.tsx";
import { useOverviewReader } from "../routes/home-overview.ts";
import { SCREENS, type ScreenIcon } from "./screens.ts";

const WORKSPACE_ROWS = CONSOLE_GROUPS.flatMap(
  (group): readonly (typeof WORKSPACE_MENU)[typeof group][number][] =>
    WORKSPACE_MENU[group],
);

type MenuRow =
  | (typeof WORK_MENU)[number]
  | (typeof ADMIN_MENU)[number]
  | (typeof WORKSPACE_ROWS)[number]
  | (typeof UNDER_MENU)[number]
  | typeof ACCOUNT_ROW;

/** A row of a menu, as the reader's own menus and the search draw it. */
export interface NavItem extends Pick<ConsoleRow, "exact" | "hash" | "match"> {
  readonly id: ConsoleScreen;
  readonly to: MenuRow["to"];
  readonly label: `menu.${ConsoleScreen}`;
  readonly icon: ScreenIcon;
  readonly note: MessageKey | undefined;
}

export interface NavGroup {
  readonly label: MessageKey;
  readonly items: readonly NavItem[];
}

const itemOf = (row: MenuRow): NavItem => {
  const { id, to, exact, hash, match }: ConsoleRow & Pick<MenuRow, "to"> = row;
  const { icon, note } = SCREENS[id];
  return {
    id,
    to,
    label: `menu.${id}`,
    icon,
    note,
    ...(exact && { exact }),
    ...(hash && { hash }),
    ...(match && { match }),
  };
};

/** Which rows the reader's menus hold; the server decides what opens. */
function useSees(): (row: ConsoleRow) => boolean {
  const permissions = useMe()?.permissions ?? [];
  // The overview sends anyone else on to the inbox.
  const { reader } = useOverviewReader();
  const approvals = useSlackApprovals().access === "some";
  const sees = ({ see }: ConsoleRow): boolean => {
    switch (see) {
      case undefined:
        return true;
      case "overview":
        return reader === "admin" || reader === "agent_admin";
      case "slackApprovals":
        return approvals;
      case "settings":
        return WORKSPACE_ROWS.some(sees);
      // Which agent is asked by the agent's own menu.
      case "agentManagers":
        return false;
      default:
        return see.some((permission) => permissions.includes(permission));
    }
  };
  return sees;
}

/** The screens the reader's one menu leads to, but for the settings' pages. */
export interface NavScreens {
  /** What everyone has. The teams are left out where the settings list them. */
  readonly work: readonly NavItem[];
  readonly rest: readonly NavItem[];
}

export function useNavScreens(): NavScreens {
  const sees = useSees();
  const settings = WORKSPACE_ROWS.filter(sees);
  const [first] = settings;
  const listed = new Set<ConsoleScreen>(settings.map(({ id }) => id));
  return {
    work: WORK_MENU.filter(({ id }) => !listed.has(id)).map(itemOf),
    rest: ADMIN_MENU.filter(sees).map((row) => {
      const item = itemOf(row);
      // It stands for every settings page and opens the reader's first.
      return row.id === "workspaceSettings" && first
        ? { ...item, match: row.to, to: first.to }
        : item;
    }),
  };
}

/** The settings pages the reader's sidebar lists. */
export function useWorkspaceSettingsNavGroups(): readonly NavGroup[] {
  const sees = useSees();
  return CONSOLE_GROUPS.map(
    (group): NavGroup => ({
      label: `menu.group.${group}`,
      items: WORKSPACE_ROWS.filter(
        (row) =>
          WORKSPACE_MENU[group].some(({ id }) => id === row.id) && sees(row),
      ).map(itemOf),
    }),
  ).filter(({ items }) => items.length > 0);
}

/** The signed-in person's own settings, the same for every role. */
export const ACCOUNT_ITEM = itemOf(ACCOUNT_ROW);

/**
 * The screens that open from another screen or its tabs instead of a menu
 * row, with the name of that screen. The search lists them.
 */
export function useUnlistedScreens(): readonly (NavItem & {
  readonly under: MessageKey;
})[] {
  const sees = useSees();
  return UNDER_MENU.filter(sees).map((row) => ({
    ...itemOf(row),
    under: `menu.${row.under}` as const,
  }));
}

export const isSettingsPath = (pathname: string): boolean =>
  /^\/settings\/workspace(\/|$)/.test(pathname) ||
  WORKSPACE_ROWS.some(
    ({ to }) => pathname === to || pathname.startsWith(`${to}/`),
  );

// An agent's pages that are looked at and worked in, not set: the whole frame.
const WHOLE_FRAME: ReadonlySet<string | undefined> = new Set([
  "overview",
  "conversations",
  "memory",
]);

/** Whether a page is one of settings, all in one column (`PageFrame` `fit`). */
export const keepsSettingsColumn = (
  pathname: string,
  agentPage: string | undefined,
): boolean =>
  /^\/(?:account(?:\/api-keys\/(?:agents\/)?new)?|more\/settings|agents\/assistant|agents\/[^/]+\/slack\/callback|settings\/linked-accounts\/[^/]+|teams\/[^/]+)\/?$/.test(
    pathname,
  ) ||
  ((agentPage !== undefined || isSettingsPath(pathname)) &&
    !WHOLE_FRAME.has(agentPage ?? listedScreenAt(pathname)));

/** The row an address is under, the deepest where one is under another. */
export function rowAt<Row extends Pick<ConsoleRow, "exact" | "match" | "to">>(
  rows: readonly Row[],
  pathname: string,
): Row | undefined {
  let found: { row: Row; base: string } | undefined;
  for (const row of rows) {
    for (const base of [row.to, row.match ?? row.to]) {
      const under =
        base === "/"
          ? pathname === "/"
          : pathname === base ||
            (row.exact
              ? pathname === `${base}/`
              : pathname.startsWith(`${base}/`));
      if (under && base.length > (found?.base.length ?? -1)) {
        found = { row, base };
      }
    }
  }
  return found?.row;
}

// The settings' first page shares the address of the row they sit behind.
const LISTED_ROWS: readonly ConsoleRow[] = [
  ...WORKSPACE_ROWS,
  ...ADMIN_MENU,
  ...WORK_MENU,
  ACCOUNT_ROW,
];
/** The screen whose menu row an address is under. */
export const listedScreenAt = (pathname: string): ConsoleScreen | undefined =>
  rowAt(LISTED_ROWS, pathname)?.id;
