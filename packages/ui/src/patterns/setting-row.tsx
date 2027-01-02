import { Check, ChevronRight, Lock, TriangleAlert } from "lucide-react";
import {
  type ComponentProps,
  cloneElement,
  createContext,
  Fragment,
  isValidElement,
  type JSX,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
  type RefObject,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { cn } from "../foundations/cn.ts";
import { PHONE_QUERY } from "../foundations/phone-window.ts";
import { openedBy } from "../foundations/pressed.ts";
import { LINK_TOUCH_CLASS } from "../foundations/touch.ts";
import { useMediaQuery } from "../foundations/use-media-query.ts";
import { Button } from "../primitives/button.tsx";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../primitives/dialog.tsx";
import { Field, FieldLabel } from "../primitives/field.tsx";
import {
  NativeSelect,
  NativeSelectOption,
} from "../primitives/native-select.tsx";
import { RowListItem } from "../primitives/row-list.tsx";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "../primitives/segmented-control.tsx";
import type { SwitchProps } from "../primitives/switch.tsx";
import { focusBack } from "./row-menu.tsx";

/** The row's own words, in the reader's language. */
export interface SettingRowLabels {
  readonly on: string;
  readonly off: string;
  /** Opens what a row has no room for. */
  readonly details: string;
  readonly close: string;
}
const Labels = createContext<SettingRowLabels>({
  on: "On",
  off: "Off",
  details: "Details",
  close: "Close",
});
export const SettingRowLabelsProvider = Labels.Provider;

/** One of a few, saved as it is picked. */
export interface SettingChoice<V extends string = string> {
  readonly value: V;
  readonly options: readonly {
    readonly value: V;
    readonly label: string;
    /** A service's logo before its name. */
    readonly mark?: ReactNode | undefined;
    /** The language of a label written in another than the page's. */
    readonly lang?: string | undefined;
    /** What it does, read where the choices are listed on a phone. */
    readonly hint?: ReactNode | undefined;
    readonly disabled?: boolean | undefined;
  }[];
  onChange(value: V): void;
  readonly disabled?: boolean | undefined;
  /** Being saved: keeps the focus and takes no other pick. */
  readonly busy?: boolean | undefined;
  /** The id of the words elsewhere that refused the last pick. */
  readonly refusedBy?: string | undefined;
  /** Side by side rather than in a list, for two or three always compared. */
  readonly side?: boolean | undefined;
  /** As high as the same buttons in the rows of a list. */
  readonly size?: "sm" | undefined;
}

export type SettingRowProps = {
  /** What an address and the search call the row. */
  readonly id?: string | undefined;
  readonly title: ReactNode;
  /** A Badge after the title, outside the control's name. */
  readonly badge?: ReactNode | undefined;
  /** One sentence. What narrows the value's meaning comes first. */
  readonly description?: ReactNode | undefined;
  /**
   * The description is the value itself, as long as its writer made it: a
   * phone shows its start where a value stands.
   */
  readonly describesValue?: boolean | undefined;
  /** Short facts after the description, on its line: a time, a count. */
  readonly meta?: ReactNode | undefined;
  /** Only in the row's window: a notice, a link to the docs, longer words. */
  readonly details?: ReactNode | undefined;
  /**
   * What the setting is now, in a word or two. A switch the reader can press
   * says it itself.
   */
  readonly status?: ReactNode | undefined;
  /** What the value does not cover, in a word or two, after it: "not the shell". */
  readonly warning?: string | undefined;
  /**
   * Why the reader cannot change it. The control is disabled for it, and the
   * button where `actions` is one; several, in a fragment, answer for
   * themselves.
   */
  readonly locked?: ReactNode | undefined;
  /** The lock is the switch's alone: the one button still works. */
  readonly actionsStay?: boolean | undefined;
  /** A switch. The title becomes its name and the description its description. */
  readonly control?: ReactElement<SwitchProps> | null | undefined;
  /** In the place of `control`. */
  readonly choice?: SettingChoice | undefined;
  /** Buttons. They keep their own names. */
  readonly actions?: ReactNode | undefined;
  /**
   * What the one button in `actions` opens says all the row does, so a phone
   * goes straight there. Without it a row with more to say than its name opens
   * its own window first, with the button in it.
   */
  readonly opensAll?: boolean | undefined;
  /** What the last press came to or was refused for, on a line of its own below. */
  readonly result?: ReactNode | undefined;
  /**
   * In a DangerZone, or where a screen lists what a press takes away and what
   * it leaves: every word shows before the press, however many lines.
   */
  readonly danger?: boolean | undefined;
};

const TITLE = "m-0 font-medium text-control leading-5";
const LINE = "text-description text-muted-foreground";
const ROW =
  "scroll-mt-4 min-h-(--werft-setting-row-height)! py-(--werft-setting-row-padding-y)! outline-none focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:-outline-offset-2! [&:has(+[data-slot=setting-row-result])]:border-b-0!";

/**
 * The head of a card that folds, which stands among setting rows: as high as
 * they are. With a line under its name (`data-lines`) a phone gives it 72px.
 */
export const FOLD_HEAD =
  "flex min-h-(--werft-setting-row-height) w-full cursor-pointer items-center justify-between gap-3 px-(--werft-row-padding-x) py-(--werft-setting-row-padding-y) text-left underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-focus-ring max-md:data-lines:min-h-(--werft-phone-row-two)";

const there = (node: ReactNode) =>
  node !== undefined && node !== null && node !== false && node !== "";

// A control keeps an id its caller gave it, so the title must point there
// instead of at the Field's generated one.
const ownId = (control: ReactNode) =>
  isValidElement<{ id?: unknown }>(control) &&
  typeof control.props.id === "string"
    ? control.props.id
    : undefined;

const isBusy = (props: { "aria-disabled"?: unknown }) =>
  props["aria-disabled"] === true || props["aria-disabled"] === "true";

type Press = {
  readonly onClick?: (event: MouseEvent<HTMLElement>) => void;
  readonly reason?: ReactNode;
  readonly disabled?: boolean;
  readonly asChild?: boolean;
  readonly children?: ReactNode;
  /** What its press is doing, or that one is under way. */
  readonly busy?: unknown;
  readonly "aria-describedby"?: string | undefined;
  readonly "aria-disabled"?: unknown;
};
const buttonOf = ({
  actions,
  actionsStay,
}: Pick<SettingRowProps, "actions" | "actionsStay">) =>
  !actionsStay && isValidElement<Press>(actions) && actions.type !== Fragment
    ? actions
    : undefined;

/**
 * One setting in a `RowList variant="joined"`, or one action in a DangerZone.
 * Every row is as high as the next (`--werft-setting-row-height`), whatever
 * it holds: on a PC the name over one line of description, with the value and
 * its control at the right; on a phone the name, what it is now and ›, pressed
 * as a whole. What does not fit is read in the row's window. Only a danger
 * row's height follows its words. A screen passes no height and no padding.
 */
export function SettingRow(props: SettingRowProps): JSX.Element {
  const phone = useMediaQuery(PHONE_QUERY, false);
  const reasonId = useId();
  const button = buttonOf(props);
  const reason = there(props.locked) ? props.locked : button?.props.reason;
  const withheld = there(props.locked);
  const describe = (own: string | undefined) =>
    [own, withheld && reasonId].filter(Boolean).join(" ") || undefined;
  const row = {
    ...props,
    locked: reason,
    control:
      props.control && withheld
        ? cloneElement(props.control, {
            disabled: true,
            "aria-describedby": describe(
              props.control.props["aria-describedby"],
            ),
          })
        : props.control,
    actions:
      button && withheld
        ? cloneElement(button, {
            disabled: true,
            "aria-describedby": describe(button.props["aria-describedby"]),
          })
        : props.actions,
  };
  return (
    <>
      {phone ? (
        <PhoneRow {...row} />
      ) : (
        <WideRow {...row} reasonId={withheld ? reasonId : undefined} />
      )}
      {there(props.result) ? (
        <li
          data-slot="setting-row-result"
          // No room for a live region that waits here empty, nor for a refusal
          // whose note floats beside its button.
          className="px-(--werft-row-padding-x) py-(--werft-setting-row-padding-y) empty:py-0 has-[>.sr-only:only-child]:py-0 [&:has(>:only-child:empty)]:py-0"
        >
          {props.result}
        </li>
      ) : null}
    </>
  );
}

/** The lock and the warning stand before the value they are about. */
function ValueMarks({
  locked,
  warning,
}: Pick<SettingRowProps, "locked" | "warning">) {
  return (
    <>
      {warning ? (
        <TriangleAlert
          aria-hidden="true"
          className="size-4 shrink-0 text-(color:--werft-tone-caution-fg)"
        />
      ) : null}
      {there(locked) ? (
        <Lock
          data-slot="setting-row-lock"
          aria-hidden="true"
          className="size-3.5 shrink-0 text-muted-foreground"
        />
      ) : null}
    </>
  );
}

/** Whether an ellipsis ends one of these lines. */
function useCut(...lines: readonly RefObject<HTMLElement | null>[]): boolean {
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const nodes = lines
      .map((line) => line.current)
      .filter((node) => node !== null);
    const look = () =>
      setCut(nodes.some((node) => node.scrollWidth > node.clientWidth));
    look();
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(look);
    for (const node of nodes) watch.observe(node);
    return () => watch.disconnect();
  });
  return cut;
}

/** A name on two lines narrower than this breaks inside its words. */
const NAME_ROOM = 80;

/**
 * Marks a value that stands whole with its name on two lines beside it
 * (`data-whole`). Where the name would need a third, or has next to no room
 * beside what a person typed, the value gives way.
 */
function useWholeValue(
  name: RefObject<HTMLElement | null>,
  value: RefObject<HTMLElement | null>,
): void {
  useLayoutEffect(() => {
    const [words, beside] = [name.current, value.current];
    if (!words || !beside) return;
    const look = () => {
      beside.toggleAttribute("data-whole", true);
      const lines = words.firstElementChild?.getClientRects().length ?? 1;
      if (
        words.scrollHeight > words.clientHeight + 1 ||
        (lines > 1 && words.clientWidth < NAME_ROOM) ||
        // Words that cannot break are wider than what is left for them.
        words.scrollWidth > words.clientWidth + 1
      )
        beside.toggleAttribute("data-whole", false);
    };
    look();
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(look);
    watch.observe(words);
    watch.observe(beside);
    return () => watch.disconnect();
  });
}

function WideRow({
  id,
  title,
  badge,
  description,
  meta,
  details,
  status: words,
  warning,
  locked,
  control,
  choice,
  actions,
  danger = false,
  reasonId,
}: SettingRowProps & {
  /** What the disabled control is described by. */
  readonly reasonId: string | undefined;
}): JSX.Element {
  const labels = useContext(Labels);
  // A name a person typed may be as long as a description.
  const name = useRef<HTMLSpanElement>(null);
  const line = useRef<HTMLSpanElement>(null);
  const lineId = useId();
  const opener = useRef<HTMLButtonElement>(null);
  const cut = useCut(name, line);
  const [open, setOpen] = useState(false);
  // A switch that can be pressed shows its own state; a disabled one looks alike.
  const status = control && !control.props.disabled ? null : words;
  const labelled = there(control) || (choice !== undefined && !choice.side);
  const facts = there(description) || there(meta);
  const below = facts || there(locked);
  const more = !danger && (cut || there(details));
  // The line describes the control by its id: not as a FieldDescription, whose
  // <p> could not hold every `meta`.
  const describe = (...rest: (string | undefined)[]) =>
    [facts && lineId, ...rest].filter(Boolean).join(" ") || undefined;
  // Why it cannot be changed comes before what it does.
  const said = (
    <>
      {there(locked) ? (
        <span id={reasonId} data-slot="setting-row-reason">
          {locked}
        </span>
      ) : null}
      {there(locked) && facts ? " " : null}
      {facts ? (
        <span id={lineId} data-slot="setting-row-facts">
          {description}
          {there(description) && there(meta) ? " · " : null}
          {meta}
        </span>
      ) : null}
    </>
  );
  const body = (
    <>
      <span
        className={cn(
          "col-start-1 row-start-1 flex min-w-0 items-center gap-2 self-center leading-5 *:shrink-0",
          danger && "flex-wrap",
        )}
      >
        <span
          ref={name}
          className={cn(
            "min-w-0 shrink!",
            danger ? "wrap-anywhere" : "truncate [&>label]:inline",
          )}
        >
          {labelled ? (
            <FieldLabel htmlFor={ownId(control)} className={TITLE}>
              {title}
            </FieldLabel>
          ) : (
            <span className={TITLE}>{title}</span>
          )}
        </span>
        {badge}
      </span>
      {below || more ? (
        <span
          data-slot="setting-row-below"
          className={cn(
            "col-start-1 row-start-2 flex min-w-0 items-center gap-2",
            LINE,
          )}
        >
          <span
            ref={line}
            className={cn(
              "min-w-0",
              danger
                ? "text-pretty wrap-anywhere"
                : // A <wbr> would end the line in spite of `truncate`.
                  "truncate [&_*:not([hidden],wbr)]:inline [&_wbr]:hidden",
            )}
          >
            {said}
          </span>
          {more ? (
            <>
              <button
                ref={opener}
                type="button"
                // Read from its parts, the name gets a space before the colon.
                aria-label={
                  typeof title === "string"
                    ? `${labels.details}: ${title}`
                    : undefined
                }
                className={cn(
                  LINK_TOUCH_CLASS,
                  "shrink-0 cursor-pointer rounded-xs text-link hover:underline focus-visible:outline-2 focus-visible:outline-focus-ring",
                )}
                onClick={() => setOpen(true)}
              >
                {labels.details}
                <span className="sr-only">: {title}</span>
              </button>
              <RowWindow
                open={open}
                onOpenChange={setOpen}
                opener={opener}
                title={title}
                description={description}
                meta={meta}
                details={details}
                locked={locked}
              />
            </>
          ) : null}
        </span>
      ) : null}
      {labelled ||
      choice ||
      there(status) ||
      warning ||
      there(actions) ||
      there(locked) ? (
        <div
          data-slot="setting-row-end"
          className={cn(
            // The 2px more keeps a menu's 44px off the switch beside it. A
            // control is taller than the words; the row keeps their height.
            "col-start-2 row-start-1 -my-1 flex items-center justify-end gap-2 self-center max-lg:gap-3",
            (below || more) && "row-span-2",
          )}
        >
          <ValueMarks locked={locked} warning={warning} />
          {there(status) || warning ? (
            <span
              data-slot="setting-row-value"
              // Two lines fit the row; what a person typed may be longer, and
              // is whole where it is changed.
              className={cn(
                LINE,
                "wrap-anywhere line-clamp-2 max-w-80 text-right",
              )}
            >
              {status}
              {warning && there(status) ? ` (${warning})` : warning}
            </span>
          ) : null}
          {control
            ? cloneElement(control, {
                "aria-describedby": describe(control.props["aria-describedby"]),
              })
            : null}
          {choice ? (
            <WideChoice
              choice={choice}
              title={title}
              locked={locked}
              describedBy={describe(choice.refusedBy, reasonId)}
            />
          ) : null}
          {actions}
        </div>
      ) : null}
    </>
  );
  return (
    <RowListItem
      id={id}
      tabIndex={id === undefined ? undefined : -1}
      data-slot={danger ? "danger-zone-row" : "setting-row"}
      className={cn(
        ROW,
        "grid grid-cols-[minmax(0,1fr)_auto] content-center items-center gap-y-[var(--werft-row-line-gap)]",
      )}
    >
      {labelled ? (
        // The Field only lends its ids; its children lay out in the row.
        <Field orientation="horizontal" className="contents">
          {body}
        </Field>
      ) : (
        body
      )}
    </RowListItem>
  );
}

function WideChoice({
  choice: { value, options, onChange, disabled, busy, refusedBy, side, size },
  title,
  locked,
  describedBy,
}: {
  readonly choice: SettingChoice;
  readonly title: ReactNode;
  readonly locked: ReactNode;
  readonly describedBy: string | undefined;
}) {
  const off = disabled || there(locked);
  if (side)
    return (
      <SegmentedControl
        size={size}
        aria-label={typeof title === "string" ? title : ""}
        aria-busy={busy || undefined}
        aria-describedby={describedBy}
        value={value}
        onValueChange={(next) => {
          if (!busy && next !== value) onChange(next);
        }}
      >
        {options.map((option) => (
          <SegmentedControlItem
            key={option.value}
            value={option.value}
            lang={option.lang}
            disabled={off || option.disabled}
            aria-disabled={busy || undefined}
          >
            {option.label}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
    );
  return (
    <NativeSelect
      value={value}
      mark={options.find((option) => option.value === value)?.mark}
      // A long choice is whole in the list it opens.
      className="max-w-80"
      disabled={off}
      aria-disabled={busy || undefined}
      aria-invalid={refusedBy !== undefined || undefined}
      aria-describedby={describedBy}
      onChange={(event) => {
        if (!busy) onChange(event.target.value);
      }}
    >
      {options.map((option) => (
        <NativeSelectOption
          key={option.value}
          value={option.value}
          lang={option.lang}
          disabled={option.disabled}
        >
          {option.label}
        </NativeSelectOption>
      ))}
    </NativeSelect>
  );
}

/** A switch is a choice of two where it is read before it is pressed. */
function choiceOf(
  { control, choice }: Pick<SettingRowProps, "control" | "choice">,
  labels: SettingRowLabels,
): SettingChoice | undefined {
  if (!control) return choice;
  const { checked, disabled, onCheckedChange } = control.props;
  return {
    value: checked ? "on" : "off",
    options: [
      { value: "on", label: labels.on },
      { value: "off", label: labels.off },
    ],
    onChange: (next) => onCheckedChange?.(next === "on"),
    disabled,
    busy: isBusy(control.props),
  };
}

function PhoneRow({
  id,
  title,
  badge,
  description: line2,
  describesValue = false,
  meta,
  details,
  status: state,
  warning,
  locked,
  actions,
  opensAll = false,
  danger = false,
  ...rest
}: SettingRowProps): JSX.Element {
  const asValue = describesValue && there(line2);
  const description = asValue ? undefined : line2;
  const status = asValue ? line2 : state;
  const ids = useId();
  const labels = useContext(Labels);
  const opener = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const choice = choiceOf(rest, labels);
  const button = buttonOf({ actions, actionsStay: rest.actionsStay });
  const shut =
    there(locked) ||
    button?.props.disabled === true ||
    (button !== undefined &&
      (isBusy(button.props) || Boolean(button.props.busy)));
  const name = useRef<HTMLSpanElement>(null);
  const beside = useRef<HTMLSpanElement>(null);
  const line = useRef<HTMLSpanElement>(null);
  // Before the cut is looked for: it is what the value has room for after this.
  useWholeValue(name, beside);
  const cut = useCut(line);
  // A value the row has no room for is whole in its window.
  const says = there(description) || there(meta) || there(details) || cut;
  const straight =
    !choice && !shut && (!says || opensAll || danger) ? button : undefined;
  const link =
    straight?.props.asChild &&
    isValidElement<ComponentProps<"a">>(straight.props.children)
      ? straight.props.children
      : undefined;
  const press = straight?.props.onClick;
  const opens =
    link !== undefined ||
    press !== undefined ||
    choice !== undefined ||
    there(actions) ||
    says ||
    there(locked);
  const picked =
    // What a switch is fixed at has words of its own: "always on".
    rest.control && !rest.control.props.disabled
      ? undefined
      : there(status)
        ? status
        : undefined;
  const chosen =
    picked === undefined
      ? choice?.options.find((one) => one.value === choice.value)
      : undefined;
  const value = picked ?? chosen?.label;
  const words = there(value) || warning;
  const over = {
    "data-slot": "setting-row-press",
    "aria-labelledby": `${ids}-title ${ids}-value`,
    ...(danger && { "aria-describedby": `${ids}-description` }),
    className:
      "absolute inset-0 cursor-pointer rounded-none focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:-outline-offset-2!",
  };
  return (
    <RowListItem
      id={id}
      tabIndex={id === undefined ? undefined : -1}
      data-slot={danger ? "danger-zone-row" : "setting-row"}
      className={cn(
        ROW,
        "relative flex-nowrap",
        // Two lines fit the row's height; only a danger row's grows with them.
        !danger && "py-0!",
        opens && "has-[>[data-slot=setting-row-press]:active]:bg-hover",
      )}
    >
      {/* The name breaks into two lines before the value is cut (useWholeValue). */}
      <span className="flex min-w-0 flex-auto flex-col gap-[var(--werft-row-line-gap)]">
        <span
          ref={name}
          // Broken only between phrases, a Japanese name can need a third line.
          className={cn(
            TITLE,
            "line-clamp-2 min-w-0 wrap-anywhere [:lang(ja)_&]:break-normal",
          )}
        >
          <span id={`${ids}-title`}>{title}</span>
          {/* On the name's last line, or the next: a line of its own under a
              name of two would be a third. */}
          {there(badge) ? (
            <>
              {"\u2002"}
              <span className="inline-flex flex-wrap gap-x-2 align-middle">
                {badge}
              </span>
            </>
          ) : null}
        </span>
        {danger ? (
          <span
            id={`${ids}-description`}
            className={cn(LINE, "text-pretty wrap-anywhere")}
          >
            {description}
            {there(meta) ? <span className="block">{meta}</span> : null}
          </span>
        ) : null}
      </span>
      <span
        // A warning has its own way to stay whole.
        ref={words && !warning ? beside : undefined}
        id={`${ids}-value`}
        data-slot="setting-row-value"
        className={cn(
          LINE,
          "flex shrink-9999 items-center justify-end gap-1",
          words && !warning && "min-w-16 data-whole:shrink-0",
        )}
      >
        <ValueMarks locked={locked} warning={warning} />
        {chosen?.mark}
        {warning ? (
          // The warning is whole however long the name is: only what stands
          // before it gives way.
          <span
            className={cn(
              "grid whitespace-nowrap text-right",
              there(value) && "grid-cols-[minmax(1.5rem,auto)_auto] gap-x-1",
            )}
          >
            {there(value) ? (
              <span ref={line} lang={chosen?.lang} className="truncate">
                {value}
              </span>
            ) : null}
            <span data-slot="setting-row-warning">
              {there(value) ? ` (${warning})` : warning}
            </span>
          </span>
        ) : words ? (
          <span
            ref={line}
            lang={chosen?.lang}
            className="min-w-0 truncate [&_wbr]:hidden"
          >
            {value}
          </span>
        ) : null}
      </span>
      {opens ? (
        <ChevronRight
          aria-hidden="true"
          className="-mr-1 size-4 shrink-0 text-muted-foreground"
        />
      ) : null}
      {link ? (
        cloneElement(link, over, <span className="sr-only">{title}</span>)
      ) : opens ? (
        <button
          ref={opener}
          type="button"
          {...over}
          onClick={press ?? (() => setOpen(true))}
        />
      ) : null}
      {opens && !link && !press ? (
        <RowWindow
          open={open}
          onOpenChange={setOpen}
          opener={opener}
          title={title}
          description={description}
          // The choices there name it whole themselves.
          value={
            cut && (!choice || warning || there(locked)) ? (
              <>
                {value}
                {warning ? ` (${warning})` : null}
              </>
            ) : undefined
          }
          meta={meta}
          details={details}
          locked={locked}
          // Nothing there looks as if it could be changed.
          choice={there(locked) ? undefined : choice}
          actions={there(locked) && button ? undefined : actions}
        />
      ) : null}
    </RowListItem>
  );
}

/**
 * A press whose answer is on the page or in a window of its own, so the row's
 * goes; not one that only opens a menu. That window stands beside the row, not
 * inside `actions`, or it would go too.
 */
function pressedToGo({ target, currentTarget }: MouseEvent): boolean {
  const pressed =
    target instanceof Element && target.closest("button,a,[role=menuitem]");
  return (
    pressed instanceof HTMLElement &&
    // React also hears the presses in a window one of these opened; closing
    // then would take that window away with its save under way.
    (currentTarget.contains(pressed) ||
      pressed.getAttribute("role") === "menuitem") &&
    !pressed.hasAttribute("aria-haspopup") &&
    // A copy is answered on its own button.
    !pressed.closest("[data-slot=copy-button]") &&
    !pressed.matches(":disabled,[aria-disabled=true]")
  );
}

/** What the row has no room for, and on a phone what is done there. */
function RowWindow({
  open,
  onOpenChange,
  opener,
  title,
  description,
  value,
  meta,
  details,
  locked,
  choice,
  actions,
}: Pick<
  SettingRowProps,
  "title" | "description" | "meta" | "details" | "locked" | "choice" | "actions"
> & {
  /** What the setting is now, where the row cuts it. */
  readonly value?: ReactNode | undefined;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly opener: RefObject<HTMLButtonElement | null>;
}) {
  const labels = useContext(Labels);
  const close = () => onOpenChange(false);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        ref={(dialog: HTMLElement | null) => {
          if (dialog && opener.current) openedBy(dialog, opener.current);
        }}
        onCloseAutoFocus={(event) => focusBack(opener.current)(event)}
        {...(!there(description) && { "aria-describedby": undefined })}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {there(description) ? (
            <DialogDescription>{description}</DialogDescription>
          ) : null}
        </DialogHeader>
        {there(value) ? (
          <p className="m-0 text-control wrap-anywhere">{value}</p>
        ) : null}
        {there(meta) || there(details) || there(locked) ? (
          <div className={cn("flex min-w-0 flex-col gap-2", LINE)}>
            {there(meta) ? <div>{meta}</div> : null}
            {details}
            {there(locked) ? (
              <p className="m-0">
                <Lock
                  aria-hidden="true"
                  className="mr-1 inline size-4 align-text-bottom"
                />
                {locked}
              </p>
            ) : null}
          </div>
        ) : null}
        {choice ? (
          <ul className="m-0 flex list-none flex-col rounded-card p-0 shadow-card">
            {choice.options.map((option) => {
              const on = option.value === choice.value;
              return (
                <li key={option.value} className="border-b last:border-b-0">
                  <button
                    type="button"
                    lang={option.lang}
                    aria-pressed={on}
                    disabled={choice.disabled || option.disabled}
                    aria-disabled={choice.busy || undefined}
                    className="flex min-h-12 w-full cursor-pointer items-center justify-between gap-3 px-4 py-2 text-left text-control focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:-outline-offset-2! active:bg-hover disabled:cursor-not-allowed disabled:text-muted-foreground"
                    onClick={() => {
                      if (choice.busy) return;
                      close();
                      if (!on) choice.onChange(option.value);
                    }}
                  >
                    {option.mark}
                    <span className="flex min-w-0 flex-1 flex-col gap-[var(--werft-row-line-gap)] wrap-anywhere">
                      {option.label}
                      {there(option.hint) ? (
                        <span className={LINE}>{option.hint}</span>
                      ) : null}
                    </span>
                    {on ? (
                      <Check aria-hidden="true" className="size-4 shrink-0" />
                    ) : null}
                  </button>
                </li>
              );
            })}
          </ul>
        ) : null}
        {there(actions) ? (
          // biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: it only hears the presses of the buttons in it
          <div
            className="flex flex-wrap items-center gap-2"
            onClick={(event) => {
              if (pressedToGo(event)) close();
            }}
          >
            {actions}
          </div>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={close}>
            {labels.close}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
