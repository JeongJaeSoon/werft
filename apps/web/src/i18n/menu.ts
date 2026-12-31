import {
  CONSOLE_NAMES,
  CONSOLE_ROLES,
  type ConsoleName,
  type Locale,
} from "@werft-ai/react";

type MenuKey = `menu.${ConsoleName}` | `role.${keyof typeof CONSOLE_ROLES}`;

/**
 * The screens' and the roles' names, from the table an agent names them by
 * too. A sentence that names a screen writes `{menu.<id>}`.
 */
const namesIn = (locale: Locale) =>
  Object.fromEntries([
    ...Object.entries(CONSOLE_NAMES).map(([id, names]) => [
      `menu.${id}`,
      names[locale],
    ]),
    ...Object.entries(CONSOLE_ROLES).map(([role, names]) => [
      `role.${role}`,
      names[locale],
    ]),
  ]) as Record<MenuKey, string>;

export const menuKo = namesIn("ko");
export const menuEn = namesIn("en");
export const menuJa = namesIn("ja");
