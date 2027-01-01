import { ArrowUpRight, Ellipsis } from "lucide-react";
import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";

import { openerOf } from "../foundations/pressed.ts";
import { Button, type ButtonProps } from "../primitives/button.tsx";
import { Link } from "../primitives/link.tsx";
import { MenuItem } from "../primitives/menu-item.tsx";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "../primitives/popover.tsx";

/**
 * A Dialog's onCloseAutoFocus that gives the focus back to `opener`, or, when
 * that left with the window it was in, to what opened that window. Radix
 * returns it only to a Dialog.Trigger, and these dialogs open from plain
 * buttons and menus, so without this it falls to <body>.
 */
export const focusBack =
  (opener: HTMLElement | null | undefined) => (event: Event) => {
    let to = opener;
    while (to && !to.isConnected) to = openerOf(to);
    if (!to) return;
    event.preventDefault();
    to.focus();
  };

const itemsOf = (menu: HTMLElement) =>
  Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]'));

const focusFirst = (menu: HTMLElement) => {
  const items = itemsOf(menu);
  (
    items.find((item) => !item.hasAttribute("aria-disabled")) ?? items[0]
  )?.focus();
};

// Arrow keys, Home and End move between items, disabled ones included so a
// keyboard hears why they are disabled; Tab leaves the menu, which closes it
// as the focus goes.
function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
  const items = itemsOf(event.currentTarget);
  if (items.length === 0) return;
  const at = items.indexOf(document.activeElement as HTMLElement);
  const next =
    event.key === "ArrowDown"
      ? (at + 1) % items.length
      : event.key === "ArrowUp"
        ? (at - 1 + items.length) % items.length
        : event.key === "Home"
          ? 0
          : event.key === "End"
            ? items.length - 1
            : null;
  if (next === null) return;
  event.preventDefault();
  items[next]?.focus();
}

/**
 * The ⋯ button at the end of a row and the menu it opens. Escape and an
 * outside click close it and give the focus back to the button.
 */
export function RowMenu({
  label,
  text,
  trigger,
  row = false,
  disabled,
  onOpen,
  loading = false,
  children,
}: {
  /** Opened: the time to read what the menu may hold. */
  readonly onOpen?: (() => void) | undefined;
  /** Its items are still to come; the focus goes to the first once they are. */
  readonly loading?: boolean | undefined;
  /** Names the menu, and the ⋯ button: "acme · werft-agent 메뉴". */
  readonly label: string;
  /**
   * `text` sits on every row of a table: a small outlined button, named by
   * `label`, which must hold the text and say which row it is.
   */
  readonly row?: boolean;
  /**
   * The button cannot open the menu, as a row's buttons are while it saves.
   * aria-disabled, so a dialog closing mid-save can still focus it.
   */
  readonly disabled?: boolean | undefined;
  /** A primary button with this text instead of the ⋯ button. */
  readonly text?: ReactNode;
  /** The ⋯ button drawn otherwise, as the arrow at the end of a split button. */
  readonly trigger?: Pick<ButtonProps, "variant" | "className" | "children">;
  /**
   * RowMenuItem and RowMenuLink; each closes the menu when chosen. `close`
   * returns the menu's button, for a dialog the item opens to focus on close.
   */
  readonly children: (close: () => HTMLButtonElement | null) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const menu = menuRef.current;
    if (loading || !menu) return;
    const on = document.activeElement;
    // Only where it has nothing yet: on the menu itself, or still on its button.
    if (on === menu || on === triggerRef.current) focusFirst(menu);
  }, [loading]);
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next && disabled) return;
        setOpen(next);
        if (next) onOpen?.();
      }}
    >
      <PopoverTrigger asChild>
        {text === undefined ? (
          <Button
            ref={triggerRef}
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-disabled={disabled || undefined}
            aria-label={label}
            aria-haspopup="menu"
            aria-controls={open ? menuId : undefined}
            {...trigger}
          >
            {trigger?.children ?? <Ellipsis aria-hidden="true" />}
          </Button>
        ) : (
          <Button
            ref={triggerRef}
            type="button"
            {...(row
              ? { variant: "outline", size: "sm", "aria-label": label }
              : {})}
            aria-disabled={disabled || undefined}
            aria-haspopup="menu"
            aria-controls={open ? menuId : undefined}
          >
            {text}
          </Button>
        )}
      </PopoverTrigger>
      <PopoverContent
        ref={menuRef}
        id={menuId}
        role="menu"
        aria-label={label}
        aria-busy={loading || undefined}
        align="end"
        className="flex min-w-44 flex-col gap-1 rounded-menu p-1"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          const menu = event.currentTarget;
          if (menu instanceof HTMLElement) focusFirst(menu);
        }}
        onKeyDown={moveFocus}
      >
        {children(() => {
          setOpen(false);
          return triggerRef.current;
        })}
      </PopoverContent>
    </Popover>
  );
}

export function RowMenuItem({
  onSelect,
  tone,
  reason,
  note,
  label,
  wraps = false,
  children,
}: {
  readonly onSelect: () => void;
  /** Its text is a sentence, on as many lines as it takes. */
  readonly wraps?: boolean;
  readonly tone?: "danger" | undefined;
  /**
   * A fuller name than its text, such as one with the row's id; it must
   * contain the text. Ignored with a `reason`, which names it by its text.
   */
  readonly label?: string | undefined;
  /**
   * Why the item cannot be chosen now. It stays in the menu, dimmed, with
   * the reason under its name; the arrow keys still reach it, and a screen
   * reader reads the reason as its description.
   */
  readonly reason?: ReactNode;
  /** What choosing it does, under its name and read the same way. */
  readonly note?: ReactNode;
  readonly children: ReactNode;
}) {
  const labelId = useId();
  const underId = useId();
  const disabled = reason !== undefined;
  const under = reason ?? note;
  return (
    <MenuItem
      role="menuitem"
      tabIndex={-1}
      tone={disabled ? "default" : tone}
      aria-disabled={disabled || undefined}
      aria-label={under === undefined ? label : undefined}
      // Named by its label alone; what is under it is its description.
      aria-labelledby={under === undefined ? undefined : labelId}
      aria-describedby={under === undefined ? undefined : underId}
      className={
        under !== undefined
          ? `h-auto flex-col items-start gap-1 py-2 max-lg:h-auto${disabled ? " cursor-not-allowed" : ""}${wraps || !disabled ? " max-w-90 wrap-anywhere" : ""}`
          : wraps
            ? "h-auto min-h-[var(--werft-control-height)] max-w-90 py-1.5 wrap-anywhere max-lg:h-auto max-lg:min-h-11"
            : undefined
      }
      onClick={disabled ? undefined : onSelect}
    >
      <span id={labelId}>{children}</span>
      {under === undefined ? null : (
        <span id={underId} className="text-caption text-muted-foreground">
          {under}
        </span>
      )}
    </MenuItem>
  );
}

/** A menu item that opens a GitHub page in a new tab. */
export function RowMenuLink({
  href,
  newTabLabel,
  onSelect,
  children,
}: {
  readonly href: string;
  /** "(새 탭에서 열림)", read after the item's name. */
  readonly newTabLabel: string;
  readonly onSelect: () => void;
  readonly children: ReactNode;
}) {
  return (
    <MenuItem asChild>
      <Link
        role="menuitem"
        tabIndex={-1}
        href={href}
        target="_blank"
        newTabLabel={newTabLabel}
        className="font-normal hover:no-underline"
        onClick={onSelect}
      >
        {children}
        <ArrowUpRight aria-hidden="true" className="size-3.5 shrink-0" />
      </Link>
    </MenuItem>
  );
}
