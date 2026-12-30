import { Search, X } from "lucide-react";
import {
  type JSX,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";

import { cn } from "../foundations/cn.ts";
import { PHONE_QUERY } from "../foundations/phone-window.ts";
import { useMediaQuery } from "../foundations/use-media-query.ts";
import { Button } from "../primitives/button.tsx";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
} from "../primitives/dialog.tsx";

/*
 * The search dialog the sidebar's search row and ⌘K open: one line to type
 * in, the rows that match under their groups' headings, and a line of keys.
 * Focus stays in the input; the arrows move `aria-activedescendant`, as in
 * Combobox. It takes rows and words only: what the rows are and where they
 * lead are the caller's.
 */

export interface CommandSearchItem {
  /** Unique among the items. */
  readonly id: string;
  /** The heading it is listed under. Items of a group come together, in order. */
  readonly group: string;
  readonly label: string;
  /** Quiet words after the label, e.g. the settings group a page is in. Searched. */
  readonly sub?: string | undefined;
  /** Words it is also found by but that are not shown, e.g. a former name. */
  readonly keywords?: string | undefined;
  /** A 16px icon (an `<svg>` itself) or an avatar before the label. */
  readonly icon?: ReactNode;
  /** After the label, e.g. a status dot with its name for screen readers. */
  readonly end?: ReactNode;
  /**
   * The caller already matched it to the words typed, e.g. the server did by
   * an id: it stays listed whatever its label says.
   */
  readonly matched?: boolean | undefined;
}

export interface CommandSearchProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly items: readonly CommandSearchItem[];
  /**
   * The row chosen, with Enter or a press, called once the dialog has closed
   * and let go of focus: the caller puts focus where the choice leads. Closed
   * any other way, focus goes back to where it was before the dialog opened.
   */
  readonly onSelect: (item: CommandSearchItem) => void;
  /**
   * The words typed, as typed, at each change, for a caller that finds rows
   * of its own for them. The dialog opens with none.
   */
  readonly onQueryChange?: ((query: string) => void) | undefined;
  /** The dialog's name, e.g. "검색". */
  readonly label: string;
  /** The input's placeholder and name. */
  readonly placeholder: string;
  readonly emptyMessage: ReactNode;
  /**
   * The keys, under the list, e.g. "↑↓ 고르기 · Enter 열기 · Esc 닫기". A
   * phone has none of them, and closes it with a × beside the field.
   */
  readonly hint: ReactNode;
  /** The name of that ×. */
  readonly closeLabel: string;
  /** Read out in a polite status region when the list's size changes. */
  readonly resultCountMessage?: ((count: number) => string) | undefined;
}

function normalize(text: string, locale: string | undefined): string {
  return text.normalize("NFKC").toLocaleLowerCase(locale);
}

function filterCommandItems(
  items: readonly CommandSearchItem[],
  query: string,
): readonly CommandSearchItem[] {
  const locale = document.documentElement.lang || undefined;
  const needle = normalize(query.trim(), locale);
  if (!needle) return items;
  return items.filter(
    (item) =>
      item.matched ||
      normalize(
        `${item.label} ${item.sub ?? ""} ${item.keywords ?? ""}`,
        locale,
      ).includes(needle),
  );
}

export function CommandSearch({
  open,
  onOpenChange,
  items,
  onSelect,
  onQueryChange,
  label,
  placeholder,
  emptyMessage,
  hint,
  closeLabel,
  resultCountMessage,
}: CommandSearchProps): JSX.Element {
  // The dialog opens without a trigger of Radix's own, so Radix has nowhere to
  // send focus back to: it is kept here, as it was when the dialog opened.
  const returnTo = useRef<HTMLElement | null>(null);
  const chosen = useRef<CommandSearchItem | null>(null);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-slot="command-search"
        aria-describedby={undefined}
        keepFocus={true}
        // Under the top of the screen rather than centred, so the box stays
        // put while its list grows and shrinks. Its shadow alone sets it off.
        className="top-[12vh] translate-y-0 gap-0 overflow-hidden border-0 p-0 sm:max-w-[var(--werft-layout-command-width)]"
        onOpenAutoFocus={() => {
          chosen.current = null;
          returnTo.current =
            document.activeElement instanceof HTMLElement &&
            document.activeElement !== document.body
              ? document.activeElement
              : null;
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const item = chosen.current;
          chosen.current = null;
          if (item) onSelect(item);
          else if (returnTo.current?.isConnected) returnTo.current.focus();
          returnTo.current = null;
        }}
      >
        <DialogTitle className="sr-only">{label}</DialogTitle>
        <CommandSearchBody
          items={items}
          placeholder={placeholder}
          emptyMessage={emptyMessage}
          hint={hint}
          closeLabel={closeLabel}
          resultCountMessage={resultCountMessage}
          onQueryChange={onQueryChange}
          onSelect={(item) => {
            chosen.current = item;
            onOpenChange(false);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

// Mounted while the dialog is open, so every opening starts empty.
function CommandSearchBody({
  items,
  placeholder,
  emptyMessage,
  hint,
  closeLabel,
  resultCountMessage,
  onQueryChange,
  onSelect,
}: Pick<
  CommandSearchProps,
  | "items"
  | "placeholder"
  | "emptyMessage"
  | "hint"
  | "closeLabel"
  | "resultCountMessage"
  | "onQueryChange"
  | "onSelect"
>): JSX.Element {
  const phone = useMediaQuery(PHONE_QUERY, false);
  const [query, setQuery] = useState("");
  // The row pointed at is kept by its id, not its place: rows the caller adds
  // above it do not move the pointer to another row. Gone, or none yet, the
  // first row is the one.
  const [activeItem, setActiveItem] = useState<string | null>(null);
  const id = useId();
  const listId = `${id}-list`;
  const hintId = `${id}-hint`;
  const optionId = (index: number) => `${id}-option-${index}`;
  const visible = filterCommandItems(items, query);
  const at =
    visible.length === 0
      ? -1
      : Math.max(
          0,
          visible.findIndex((item) => item.id === activeItem),
        );
  const point = (index: number) => setActiveItem(visible[index]?.id ?? null);

  // The row pointed at stays in view, also when typing moves it back to the
  // top of a list scrolled down.
  const activeId = at >= 0 ? optionId(at) : undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: new words keep the first row's id but change the list under it.
  useEffect(() => {
    if (activeId === undefined) return;
    document.getElementById(activeId)?.scrollIntoView?.({ block: "nearest" });
  }, [activeId, query]);

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    // An IME's Enter or arrow belongs to the composition, not the list.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    const last = visible.length - 1;
    if (last < 0) return;
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        point(at >= last ? 0 : at + 1);
        return;
      case "ArrowUp":
        event.preventDefault();
        point(at <= 0 ? last : at - 1);
        return;
      case "Home":
      case "End":
        event.preventDefault();
        point(event.key === "Home" ? 0 : last);
        return;
      case "Enter": {
        event.preventDefault();
        const item = visible[at];
        if (item) onSelect(item);
        return;
      }
    }
  }

  // Each group once, in the order its first item comes.
  const groups: {
    name: string;
    rows: { item: CommandSearchItem; index: number }[];
  }[] = [];
  visible.forEach((item, index) => {
    const group = groups.find((each) => each.name === item.group);
    if (group) group.rows.push({ item, index });
    else groups.push({ name: item.group, rows: [{ item, index }] });
  });

  return (
    <>
      <div className="flex h-12 items-center gap-2 border-b px-4 text-subtle-foreground">
        <Search
          aria-hidden="true"
          strokeWidth={1.5}
          className="size-4 shrink-0"
        />
        <input
          type="text"
          role="combobox"
          autoComplete="off"
          spellCheck={false}
          aria-label={placeholder}
          aria-autocomplete="list"
          aria-expanded={true}
          aria-controls={listId}
          aria-activedescendant={activeId}
          aria-describedby={phone ? undefined : hintId}
          placeholder={placeholder}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            onQueryChange?.(event.target.value);
            setActiveItem(null);
          }}
          onKeyDown={onKeyDown}
          // No ring: it is the dialog's one place for focus, which opens in
          // it and never leaves it, and its caret shows where typing goes.
          // `!` over an app's own rule for every focused input.
          className="h-full min-w-0 flex-1 border-0 bg-transparent text-control text-foreground outline-hidden! placeholder:text-muted-foreground"
        />
        {phone ? (
          <DialogClose asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="-mr-2"
              aria-label={closeLabel}
            >
              <X aria-hidden="true" />
            </Button>
          </DialogClose>
        ) : null}
      </div>
      {/* Kept when empty, so aria-controls always names the list. */}
      <div
        role="listbox"
        id={listId}
        aria-label={placeholder}
        className={cn(
          "max-h-[min(52vh,26.25rem)] overflow-y-auto px-2",
          visible.length > 0 && "pt-1 pb-2",
        )}
      >
        {groups.map((group) => (
          // biome-ignore lint/a11y/useSemanticElements: a listbox groups its options with role="group"; a fieldset groups form controls.
          <div
            key={group.name}
            role="group"
            aria-labelledby={`${id}-group-${group.rows[0]?.index}`}
          >
            <div
              id={`${id}-group-${group.rows[0]?.index}`}
              data-slot="command-search-group"
              className="px-2 pt-3 pb-1 text-caption text-subtle-foreground leading-4"
            >
              {group.name}
            </div>
            {group.rows.map(({ item, index }) => (
              // biome-ignore lint/a11y/useFocusableInteractive lint/a11y/useKeyWithClickEvents: focus stays in the input, which handles the keys and points here with aria-activedescendant.
              <div
                key={item.id}
                role="option"
                id={optionId(index)}
                aria-selected={index === at}
                data-slot="command-search-item"
                data-active={index === at || undefined}
                className={cn(
                  "flex min-h-9 max-lg:min-h-11 cursor-default items-center gap-2 rounded-control px-2 text-control text-foreground",
                  "data-[active]:bg-picked",
                  "[&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:stroke-[1.5] [&>svg]:text-muted-foreground [&>[data-slot=avatar]]:shrink-0",
                )}
                onPointerMove={() => {
                  if (index !== at) point(index);
                }}
                // Keep focus, and with it typing, in the input on a press.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => onSelect(item)}
              >
                {item.icon}
                <span
                  data-slot="command-search-label"
                  className="min-w-0 flex-1 truncate"
                >
                  {item.label}
                  {/* A real space, so the option's name reads as two words. */}
                  {item.sub === undefined ? null : (
                    <>
                      {" "}
                      <span className="ml-1 text-caption text-subtle-foreground">
                        {item.sub}
                      </span>
                    </>
                  )}
                </span>
                {item.end === undefined ? null : (
                  <span className="flex shrink-0 items-center">{item.end}</span>
                )}
              </div>
            ))}
          </div>
        ))}
      </div>
      {visible.length === 0 ? (
        <p className="px-4 py-6 text-center text-control text-muted-foreground">
          {emptyMessage}
        </p>
      ) : null}
      {/* biome-ignore lint/a11y/useSemanticElements: <output> is not announced as a live region by every screen reader. */}
      <div role="status" className="sr-only">
        {visible.length === 0
          ? emptyMessage
          : (resultCountMessage?.(visible.length) ?? "")}
      </div>
      {phone ? null : (
        <p
          id={hintId}
          className="m-0 border-t px-4 py-2 text-caption text-subtle-foreground leading-4"
        >
          {hint}
        </p>
      )}
    </>
  );
}
