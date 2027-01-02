import type { UseMutationResult } from "@tanstack/react-query";
import type { ApiError } from "@werft-ai/client";
import type {
  PutMcpToolPermissionsRequest,
  ToolPermission,
} from "@werft-ai/contracts";
import {
  Button,
  Code,
  cn,
  EmptyState,
  PressedLabel,
  RowLines,
  RowList,
  RowListItem,
  SearchInput,
  SegmentedControl,
  SegmentedControlItem,
  TOUCH_CLASS,
} from "@werft-ai/ui";
import { Ban, Check, ChevronDown, Hand } from "lucide-react";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { useI18n } from "../i18n/i18n.tsx";
import { useNotify } from "./toast.tsx";

/** From the least strict. */
export const PERMISSIONS = [
  "allow",
  "ask",
  "block",
] as const satisfies readonly ToolPermission[];
export const PERMISSION_NAMES = {
  allow: "toolPermission.allow",
  ask: "toolPermission.ask",
  block: "toolPermission.block",
} as const;
const UNPRESSED = {
  mixed: "toolPermission.mixed",
  unset: "toolPermission.unset",
} as const;
const looser = (a: ToolPermission, b: ToolPermission) =>
  PERMISSIONS.indexOf(a) < PERMISSIONS.indexOf(b);

/** Longer than this, a list is searched rather than looked through. */
const SEARCH_FROM = 12;

/** One tool as a screen hands it over. */
export interface RuledTool {
  readonly name: string;
  readonly description: string | null;
  /** Undefined of a tool in no list now: it stands among the new ones. */
  readonly read_only?: boolean;
  readonly permission: ToolPermission;
  /** The loosest it can be set to here. */
  readonly floor: ToolPermission;
  /** Blocked until an owner chooses for it. */
  readonly fresh: boolean;
  /** Short facts beside its name. */
  readonly notes: readonly string[];
}

/** The save of one screen: a settled one reads the tools again. */
export type PermissionsSave = Pick<
  UseMutationResult<unknown, ApiError, PutMcpToolPermissionsRequest>,
  "mutate" | "isPending" | "variables"
>;

// A phone has no room for the words beside a name, so each has a sign. The
// colour is a second cue: its place and sign tell them apart already.
const SIGN = { allow: Check, ask: Hand, block: Ban } as const;
const TONE = {
  allow: "max-md:aria-pressed:text-[var(--werft-tone-success-fg)]",
  ask: "max-md:aria-pressed:text-[var(--werft-tone-attention-fg)]",
  block: "max-md:aria-pressed:text-[var(--werft-tone-danger-fg)]",
} as const;

function Choice({
  name,
  value,
  floor,
  locked,
  busy,
  onChange,
}: {
  readonly name: string;
  readonly value: ToolPermission | keyof typeof UNPRESSED;
  readonly floor: ToolPermission;
  readonly locked: boolean;
  readonly busy: boolean;
  readonly onChange: (next: ToolPermission) => void;
}) {
  const { t } = useI18n();
  return (
    <SegmentedControl
      size="sm"
      aria-label={
        value === "mixed" || value === "unset"
          ? `${name}, ${t(UNPRESSED[value])}`
          : name
      }
      aria-busy={busy || undefined}
      value={value}
      onValueChange={(next) => {
        if (!busy && next !== value) onChange(next as ToolPermission);
      }}
      className="shrink-0 flex-nowrap max-md:gap-0"
    >
      {PERMISSIONS.map((one) => {
        const Sign = SIGN[one];
        return (
          <SegmentedControlItem
            key={one}
            value={one}
            disabled={locked || looser(one, floor)}
            aria-disabled={busy || undefined}
            className={cn(
              "max-md:w-11 max-md:px-0 max-md:disabled:opacity-35",
              TONE[one],
            )}
          >
            <Sign aria-hidden="true" className="size-4 md:hidden" />
            <span className="max-md:sr-only">
              <PressedLabel>{t(PERMISSION_NAMES[one])}</PressedLabel>
            </span>
          </SegmentedControlItem>
        );
      })}
    </SegmentedControl>
  );
}

/** What the signs say, once above the list, on a phone only. */
function Signs() {
  const { t } = useI18n();
  return (
    <ul
      aria-label={t("toolPermission.meaning")}
      className="-mb-2 m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0 text-description text-muted-foreground leading-5 md:hidden"
    >
      {PERMISSIONS.map((one) => {
        const Sign = SIGN[one];
        return (
          <li key={one} className="flex items-center gap-1">
            <Sign aria-hidden="true" className="size-4" />
            {t(PERMISSION_NAMES[one])}
          </li>
        );
      })}
    </ul>
  );
}

/** One line each for the name and what it does; all of both on a press. */
function ToolRow({
  tool,
  control,
}: {
  readonly tool: RuledTool;
  readonly control: ReactNode;
}) {
  const { t } = useI18n();
  const lines = useRef<HTMLSpanElement>(null);
  const name = useRef<HTMLElement>(null);
  const line = useRef<HTMLSpanElement>(null);
  const [cut, setCut] = useState(false);
  const [open, setOpen] = useState(false);
  const notes = tool.notes.join(" · ");
  const says = tool.description !== null || notes !== "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: other words may fit
  useLayoutEffect(() => {
    if (open) return;
    // Read each time: the line is another element once it is a button's.
    const look = () =>
      setCut(
        [name.current, line.current].some(
          (one) => one !== null && one.scrollWidth > one.clientWidth + 1,
        ),
      );
    look();
    if (typeof ResizeObserver === "undefined" || !lines.current) return;
    const watch = new ResizeObserver(look);
    watch.observe(lines.current);
    return () => watch.disconnect();
  }, [open, tool.name, tool.description, notes]);
  const fits = open ? "wrap-anywhere" : "truncate";
  const words = (
    <span
      ref={line}
      className={cn(
        "min-w-0 text-description text-muted-foreground leading-5!",
        fits,
        // On a PC the facts stand beside the name.
        tool.description === null && !(cut || open) && "md:hidden",
      )}
    >
      {/* First, so that a long description is what gets cut. */}
      {notes ? (
        <span className="md:hidden">
          {notes}
          {tool.description === null ? null : " · "}
        </span>
      ) : null}
      {tool.description}
    </span>
  );
  return (
    <RowListItem
      data-kind="tool"
      className="flex-nowrap py-2 max-md:min-h-(--werft-phone-row-two)!"
    >
      <RowLines ref={lines}>
        <span className="flex min-w-0 items-baseline gap-2">
          <Code ref={name} className={cn("min-w-0 text-sm", fits)}>
            {tool.name}
          </Code>
          {notes ? (
            <span className="shrink-0 text-description text-muted-foreground leading-5 max-md:hidden">
              {notes}
            </span>
          ) : null}
        </span>
        {cut || open ? (
          <button
            type="button"
            aria-expanded={open}
            aria-label={t(
              open ? "toolPermission.less" : "toolPermission.more",
              {
                name: tool.name,
              },
            )}
            onClick={() => setOpen(!open)}
            className={cn(
              TOUCH_CLASS,
              "flex min-w-0 max-w-full cursor-pointer items-start gap-1 rounded-control border-0 bg-transparent p-0 text-left focus-visible:outline-2 focus-visible:outline-focus-ring",
            )}
          >
            {words}
            <ChevronDown
              aria-hidden="true"
              className={cn(
                "h-5 w-4 flex-none text-subtle-foreground",
                open && "rotate-180",
              )}
            />
          </button>
        ) : says ? (
          words
        ) : null}
      </RowLines>
      {control}
    </RowListItem>
  );
}

/** What a press came to, with the way back beside it. */
export function useUndoNotice() {
  const { t } = useI18n();
  const notify = useNotify();
  return (text: string, undo: () => void) => {
    const close = notify(
      <span className="flex items-center gap-4">
        {text}
        <Button
          type="button"
          variant="link"
          size="sm"
          className="h-auto shrink-0 p-0"
          onClick={() => {
            close();
            undo();
          }}
        >
          {t("toolPermission.undo")}
        </Button>
      </span>,
      { press: true },
    );
  };
}

const GROUPS = {
  workspace: ["new", "read", "write"],
  agent: ["read", "write", "new"],
} as const;
const GROUP_NAMES = {
  new: "toolPermission.new",
  read: "toolPermission.read",
  write: "toolPermission.write",
} as const;
type Group = keyof typeof GROUP_NAMES;
const groupOf = (tool: RuledTool): Group =>
  tool.fresh ? "new" : tool.read_only ? "read" : "write";

/**
 * A server's tools with a permission each, for the workspace or for one agent.
 * Each is saved as it is picked.
 */
export function ToolPermissions({
  tools,
  scope,
  locked = false,
  busy = false,
  save,
}: {
  readonly tools: readonly RuledTool[];
  readonly scope: keyof typeof GROUPS;
  /** The reader may only look. */
  readonly locked?: boolean;
  /** Something else on the page is being saved. */
  readonly busy?: boolean;
  readonly save: PermissionsSave;
}) {
  const { t } = useI18n();
  const saidWithUndo = useUndoNotice();
  const [words, setWords] = useState("");
  // A pick shows at once; refused, it goes back.
  const picked = save.isPending ? save.variables?.permissions : undefined;
  const at = (tool: RuledTool) => picked?.[tool.name];
  const shown = (tool: RuledTool) => at(tool) ?? tool.permission;
  const waits = busy || save.isPending;
  const set = (
    changed: readonly RuledTool[],
    next: ToolPermission,
    text: string,
  ) => {
    const body = {
      permissions: Object.fromEntries(changed.map(({ name }) => [name, next])),
      expected_permissions: Object.fromEntries(
        changed.map(({ name, permission }) => [name, permission]),
      ),
    };
    save.mutate(body, {
      onSuccess: () =>
        saidWithUndo(text, () =>
          save.mutate({
            permissions: body.expected_permissions,
            expected_permissions: body.permissions,
          }),
        ),
    });
  };
  const sought = words.trim().toLowerCase();
  const found = tools.filter(({ name, description }) =>
    `${name} ${description ?? ""}`.toLowerCase().includes(sought),
  );
  return (
    <div className="flex min-w-0 flex-col gap-6">
      {tools.length > SEARCH_FROM ? (
        <div>
          <SearchInput
            aria-label={t("toolPermission.find")}
            placeholder={t("toolPermission.find")}
            value={words}
            onChange={(event) => setWords(event.currentTarget.value)}
          />
        </div>
      ) : null}
      {found.length > 0 ? (
        <Signs />
      ) : (
        <EmptyState framed size="sm" title={t("toolPermission.noMatch")} />
      )}
      {GROUPS[scope].map((group) => {
        const mine = found.filter((tool) => groupOf(tool) === group);
        if (mine.length === 0) return null;
        const title = t(GROUP_NAMES[group]);
        // What the workspace blocks stays as it is.
        const open = mine.filter((tool) => tool.floor !== "block");
        // One tool has a choice of its own right below.
        const together = mine.length > 1 && open.length > 0;
        const values = new Set(mine.map(shown));
        const note =
          group === "new"
            ? t(
                scope === "workspace"
                  ? "toolPermission.newHere"
                  : "toolPermission.newAbove",
              )
            : null;
        return (
          <section
            key={group}
            aria-label={title}
            className="flex min-w-0 flex-col gap-3"
          >
            {/* Padded as the rows are, so the choices make one column. */}
            <div
              data-kind="tool-group"
              className="@container flex min-h-6 flex-wrap items-center justify-between gap-x-3 pr-4 md:flex-nowrap [&>div]:-my-1"
            >
              <h3 className="m-0 flex min-w-0 flex-wrap items-baseline gap-x-2 font-medium text-control leading-5">
                {title} {mine.length}
                {note ? (
                  <span
                    className={cn(
                      "font-normal text-description text-muted-foreground",
                      // There the line is the buttons'.
                      together && "max-md:hidden",
                    )}
                  >
                    {note}
                  </span>
                ) : null}
              </h3>
              {together ? (
                <div className="ml-auto flex shrink-0 items-center gap-2">
                  <span
                    aria-hidden="true"
                    // On the narrowest phones the line has no room for it.
                    className="text-description text-muted-foreground leading-5 @max-xs:hidden"
                  >
                    {t("toolPermission.all")}
                  </span>
                  <Choice
                    name={t("toolPermission.ofAll", { group: title })}
                    value={
                      group === "new" && !open.some(at)
                        ? "unset"
                        : values.size === 1 && mine[0]
                          ? shown(mine[0])
                          : "mixed"
                    }
                    floor={open.reduce<ToolPermission>(
                      (floor, tool) =>
                        looser(floor, tool.floor) ? tool.floor : floor,
                      "allow",
                    )}
                    locked={locked}
                    busy={waits}
                    onChange={(next) =>
                      set(
                        open,
                        next,
                        t("toolPermission.savedAll", {
                          group: title,
                          count: String(open.length),
                          value: t(PERMISSION_NAMES[next]),
                        }),
                      )
                    }
                  />
                </div>
              ) : null}
              {note && together ? (
                <p className="m-0 basis-full text-description text-muted-foreground leading-5 md:hidden">
                  {note}
                </p>
              ) : null}
            </div>
            <RowList variant="joined">
              {mine.map((tool) => (
                <ToolRow
                  key={tool.name}
                  tool={tool}
                  control={
                    <Choice
                      name={t("toolPermission.of", { name: tool.name })}
                      value={
                        tool.fresh && scope === "workspace" && !at(tool)
                          ? "unset"
                          : shown(tool)
                      }
                      floor={tool.floor}
                      locked={locked}
                      busy={waits}
                      onChange={(next) =>
                        set(
                          [tool],
                          next,
                          t("toolPermission.saved", {
                            name: tool.name,
                            value: t(PERMISSION_NAMES[next]),
                          }),
                        )
                      }
                    />
                  }
                />
              ))}
            </RowList>
          </section>
        );
      })}
    </div>
  );
}
