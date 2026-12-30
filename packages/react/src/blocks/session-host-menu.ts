import type { ReactNode } from "react";

export type MenuClose = () => HTMLButtonElement | null;
type SessionMenuItems = (close: MenuClose) => ReactNode;

/**
 * The host's items in the ⋯ menu of a session's head. `close` closes the menu
 * and returns its button, for a dialog the item opens to focus on close.
 */
export interface SessionHostMenu {
  /** Among the session's commands, ahead of the one that ends it. */
  readonly beforeEnd?: SessionMenuItems | undefined;
  readonly items?: SessionMenuItems | undefined;
  /** An owner's, under a line of their own. */
  readonly adminItems?: SessionMenuItems | undefined;
}
