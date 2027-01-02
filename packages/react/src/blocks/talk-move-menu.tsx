import {
  Button,
  cn,
  MenuItem,
  PHONE_QUERY,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Sheet,
  SheetContent,
  SheetTrigger,
  useMediaQuery,
} from "@werft-ai/ui";
import { Check, ChevronDown, MessageSquarePlus, Plus, X } from "lucide-react";
import { type JSX, type KeyboardEvent, useId, useRef, useState } from "react";

import { useBlockText } from "./text.ts";

/** Where a person puts their own message, as the move route takes it. */
export type MoveTo =
  | { readonly kind: "thread"; readonly topicId: string }
  | { readonly kind: "new_thread" }
  | { readonly kind: "talk" };

export interface MoveMenuProps {
  /** The threads it can go to, the latest first. */
  readonly threads: readonly { readonly id: string; readonly title: string }[];
  /** The thread it is in; null while it is in none. */
  readonly current: string | null;
  /** The message its thread began with: it can go elsewhere, but not out. */
  readonly opener?: boolean;
  readonly onMove: (to: MoveTo) => void;
  /** Takes the focus after a move: the button goes with the place it was in. */
  readonly focusMoved?: () => void;
  /**
   * Kept in sight; else it comes under the pointer, and where there is none
   * the screen presses it (`data-slot="move-button"`) as the message is.
   */
  readonly inSight?: boolean;
  readonly disabled?: boolean;
}

/**
 * Where the reader's own message goes: another thread, a new one, or out of
 * the one it is in. A menu by the button, and on a phone a sheet.
 */
export function MoveMenu({
  threads,
  current,
  opener = false,
  onMove,
  focusMoved,
  inSight = false,
  disabled = false,
}: MoveMenuProps): JSX.Element {
  const { t } = useBlockText();
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const moved = useRef(false);
  const onCloseAutoFocus = (event: Event) => {
    if (!moved.current || focusMoved === undefined) return;
    event.preventDefault();
    moved.current = false;
    focusMoved();
  };
  const phone = useMediaQuery(PHONE_QUERY, false);
  const label = t(current === null ? "talk.move.send" : "talk.move");
  const button = (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      data-slot="move-button"
      aria-label={label}
      title={label}
      aria-disabled={disabled || undefined}
      // The menu itself, not the window it is in: what a choice came to is
      // said beside this button.
      aria-controls={open ? menuId : undefined}
      className={cn(
        "flex-none text-muted-foreground",
        !inSight &&
          "opacity-0 focus-visible:opacity-100 data-[state=open]:opacity-100 pointer-coarse:pointer-events-none pointer-coarse:absolute pointer-coarse:right-0 pointer-coarse:bottom-0 pointer-fine:group-hover/message:opacity-100",
      )}
    >
      {current === null ? (
        <MessageSquarePlus aria-hidden="true" />
      ) : (
        <ChevronDown aria-hidden="true" />
      )}
    </Button>
  );
  const onOpenChange = (next: boolean) => {
    if (!(next && disabled)) setOpen(next);
  };
  const choices = (
    <MoveChoices
      id={menuId}
      threads={threads}
      current={current}
      opener={opener}
      onMove={(to) => {
        setOpen(false);
        if (to.kind === "thread" && to.topicId === current) return;
        moved.current = true;
        onMove(to);
      }}
    />
  );
  if (phone)
    return (
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetTrigger asChild>{button}</SheetTrigger>
        <SheetContent
          title={t("talk.move.menu")}
          closeLabel={t("talk.move.close")}
          onCloseAutoFocus={onCloseAutoFocus}
        >
          {choices}
        </SheetContent>
      </Sheet>
    );
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>{button}</PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-80 p-1"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          if (event.currentTarget instanceof HTMLElement)
            itemsOf(event.currentTarget)[0]?.focus();
        }}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        {choices}
      </PopoverContent>
    </Popover>
  );
}

const itemsOf = (menu: HTMLElement) =>
  Array.from(menu.querySelectorAll<HTMLElement>("[role^=menuitem]"));

function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
  const items = itemsOf(event.currentTarget);
  const at = items.indexOf(event.target as HTMLElement);
  const next = {
    ArrowDown: (at + 1) % items.length,
    ArrowUp: (at - 1 + items.length) % items.length,
    Home: 0,
    End: items.length - 1,
  }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  items[next]?.focus();
}

function MoveChoices({
  id,
  threads,
  current,
  opener,
  onMove,
}: Pick<MoveMenuProps, "threads" | "current" | "opener" | "onMove"> & {
  readonly id: string;
}) {
  const { t } = useBlockText();
  return (
    <div
      id={id}
      role="menu"
      aria-label={t("talk.move.menu")}
      className="flex max-h-80 flex-col gap-1 overflow-y-auto"
      onKeyDown={moveFocus}
    >
      {threads.map(({ id, title }) => (
        <MenuItem
          key={id}
          role="menuitemradio"
          aria-checked={id === current}
          tabIndex={-1}
          className="group/choice flex-none"
          onClick={() => onMove({ kind: "thread", topicId: id })}
        >
          <Check
            aria-hidden="true"
            className="text-muted-foreground group-aria-[checked=false]/choice:invisible"
          />
          <span className="min-w-0 truncate">{title}</span>
        </MenuItem>
      ))}
      {threads.length > 0 ? <hr className="my-1 w-full border-t" /> : null}
      <MenuItem
        role="menuitem"
        tabIndex={-1}
        className="flex-none"
        onClick={() => onMove({ kind: "new_thread" })}
      >
        <Plus aria-hidden="true" className="text-muted-foreground" />
        {t("talk.move.new")}
      </MenuItem>
      {current === null || opener ? null : (
        <MenuItem
          role="menuitem"
          tabIndex={-1}
          className="flex-none"
          onClick={() => onMove({ kind: "talk" })}
        >
          <X aria-hidden="true" className="text-muted-foreground" />
          {t("talk.move.out")}
        </MenuItem>
      )}
    </div>
  );
}
