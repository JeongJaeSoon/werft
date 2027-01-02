import type { MemoryPlace } from "@werft-ai/contracts";
import {
  Button,
  cn,
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverTrigger,
  SearchInput,
  Text,
  TOUCH_CLASS,
} from "@werft-ai/ui";
import {
  BookOpen,
  Check,
  ChevronDown,
  Globe,
  Hash,
  Lock,
  type LucideIcon,
  User,
  Users,
  X,
} from "lucide-react";
import { useId, useRef, useState } from "react";
import { useI18n } from "../../i18n/i18n.tsx";
import { placeKey, placeName, placeSub } from "./memory-folder-words.ts";

const ICON = {
  workspace: Globe,
  managing_team: Users,
  person: User,
  channel: Lock,
  shared_channel: Hash,
  unknown: Lock,
} as const satisfies Record<MemoryPlace["kind"], LucideIcon>;

/** Whose reading the list shows: everything, or what is read in one place. */
export function MemoryPlacePicker({
  places,
  place,
  off,
  onPick,
}: {
  readonly places: readonly MemoryPlace[];
  readonly place: MemoryPlace | null;
  /** The agent reads no memory anywhere. */
  readonly off: boolean;
  readonly onPick: (place: MemoryPlace | null) => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const Icon = place === null ? BookOpen : ICON[place.kind];
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        <div
          className={cn(
            "flex min-w-0 items-center rounded-control border",
            place !== null && "border-primary/45 bg-sidebar-selected",
          )}
        >
          <PopoverTrigger asChild>
            <button
              ref={trigger}
              type="button"
              disabled={off}
              aria-haspopup="listbox"
              className={cn(
                TOUCH_CLASS,
                "flex min-h-7.5 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-control border-0 bg-transparent px-3 py-1 max-md:min-h-8.5 text-left text-foreground focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:outline-offset-2 disabled:cursor-default disabled:text-muted-foreground",
              )}
            >
              <Icon
                aria-hidden="true"
                className={cn(
                  "size-4 shrink-0",
                  place === null
                    ? "text-muted-foreground"
                    : "text-sidebar-selected-text",
                )}
                strokeWidth={1.5}
              />
              <span className="flex min-w-0 flex-1 flex-col wrap-anywhere">
                <Text as="span" weight="medium">
                  {place === null
                    ? t("agent.memory.files.place.all")
                    : placeName(t, place)}
                </Text>
                {off ? (
                  <Text as="span" variant="meta" truncate>
                    {t("agent.memory.files.place.off")}
                  </Text>
                ) : (
                  <span className="sr-only">
                    {t(
                      place === null
                        ? "agent.memory.files.place.byPlace"
                        : "agent.memory.files.place.onlyHere",
                    )}
                  </span>
                )}
              </span>
              <ChevronDown
                aria-hidden="true"
                className="size-3.5 shrink-0 text-muted-foreground"
                strokeWidth={1.5}
              />
            </button>
          </PopoverTrigger>
          {place === null ? null : (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="mr-2"
              aria-label={t("agent.memory.files.place.seeAll")}
              onClick={() => {
                onPick(null);
                trigger.current?.focus();
              }}
            >
              <X aria-hidden="true" />
            </Button>
          )}
        </div>
      </PopoverAnchor>
      <PopoverContent
        align="start"
        className="w-75 rounded-menu p-2 text-control"
        aria-label={t("agent.memory.files.place.list")}
      >
        <PlaceList
          places={places}
          place={place}
          onPick={(next) => {
            onPick(next);
            setOpen(false);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

function PlaceList({
  places,
  place,
  onPick,
}: {
  readonly places: readonly MemoryPlace[];
  readonly place: MemoryPlace | null;
  readonly onPick: (place: MemoryPlace | null) => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const [q, setQ] = useState("");
  const words = q.trim().replace(/^#/, "").toLowerCase();
  const rows = [
    ...(words === "" ? [null] : []),
    ...places.filter((one) =>
      `${placeName(t, one)} ${placeSub(t, one)}`.toLowerCase().includes(words),
    ),
  ];
  const [at, setAt] = useState(() =>
    Math.max(
      0,
      rows.findIndex((one) => one === place || sameAs(one, place)),
    ),
  );
  const marked = Math.min(at, rows.length - 1);
  return (
    <>
      <SearchInput
        role="combobox"
        aria-expanded="true"
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        {...(marked < 0 ? {} : { "aria-activedescendant": `${id}-${marked}` })}
        aria-label={t("agent.memory.files.place.find")}
        placeholder={t("agent.memory.files.place.find")}
        autoComplete="off"
        wrapperClassName="max-w-none"
        value={q}
        onChange={(event) => {
          setQ(event.target.value);
          setAt(0);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || rows.length === 0) return;
          const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
          if (step !== undefined) {
            event.preventDefault();
            const next = (marked + step + rows.length) % rows.length;
            setAt(next);
            document
              .getElementById(`${id}-${next}`)
              ?.scrollIntoView({ block: "nearest" });
          } else if (event.key === "Enter") {
            event.preventDefault();
            onPick(rows[marked] ?? null);
          }
        }}
      />
      <div
        id={`${id}-list`}
        role="listbox"
        aria-label={t("agent.memory.files.place.list")}
        className="mt-2 max-h-[min(--spacing(86),calc(var(--radix-popover-content-available-height)_-_--spacing(16)))] overflow-y-auto overscroll-contain"
      >
        {rows.map((one, index) => {
          const Icon = one === null ? BookOpen : ICON[one.kind];
          const on = one === place || sameAs(one, place);
          return (
            // biome-ignore lint/a11y/useKeyWithClickEvents: the field over the list has the keyboard
            <div
              key={one === null ? "" : placeKey(one)}
              id={`${id}-${index}`}
              role="option"
              aria-selected={on}
              tabIndex={-1}
              onClick={() => onPick(one)}
              className={cn(
                "flex min-h-11 cursor-pointer items-center gap-3 rounded-control px-2 py-1 hover:bg-hover",
                index === marked && "bg-hover",
              )}
            >
              <Icon
                aria-hidden="true"
                className="size-4 shrink-0 text-muted-foreground"
                strokeWidth={1.5}
              />
              <span className="flex min-w-0 flex-1 flex-col">
                <Text as="span" weight="medium" truncate>
                  {one === null
                    ? t("agent.memory.files.place.all")
                    : placeName(t, one)}
                </Text>
                <Text as="span" variant="meta" truncate>
                  {one === null
                    ? t("agent.memory.files.place.allSub")
                    : placeSub(t, one)}
                </Text>
              </span>
              {on ? (
                <Check
                  aria-hidden="true"
                  className="size-4 shrink-0 text-link"
                  strokeWidth={1.5}
                />
              ) : null}
            </div>
          );
        })}
      </div>
      {rows.length === 0 ? (
        <Text variant="sub" className="px-2 py-3" role="status">
          {t("agent.memory.files.place.none")}
        </Text>
      ) : null}
    </>
  );
}

const sameAs = (a: MemoryPlace | null, b: MemoryPlace | null) =>
  a !== null && b !== null && placeKey(a) === placeKey(b);
