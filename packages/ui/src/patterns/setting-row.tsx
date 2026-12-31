import {
  type ComponentProps,
  isValidElement,
  type JSX,
  type ReactNode,
} from "react";

import { cn } from "../foundations/cn.ts";
import { Field, FieldDescription, FieldLabel } from "../primitives/field.tsx";
import { RowListItem } from "../primitives/row-list.tsx";
import { Switch } from "../primitives/switch.tsx";

export type SettingRowProps = Omit<ComponentProps<"li">, "title"> & {
  readonly title: ReactNode;
  /** A Badge after the title, outside the control's name. */
  readonly badge?: ReactNode | undefined;
  readonly description?: ReactNode | undefined;
  /** Lines under the description, such as a value or a time. */
  readonly meta?: ReactNode | undefined;
  /**
   * Words for the control's state, before it. Not part of its name; hidden
   * below 640px, and beside a switch the reader can press, which says it.
   */
  readonly status?: ReactNode | undefined;
  /**
   * One form control (Switch, NativeSelect). The title becomes its name and
   * the description its description.
   */
  readonly control?: ReactNode | undefined;
  /** Buttons. They keep their own names. */
  readonly actions?: ReactNode | undefined;
  /**
   * In a card narrower than 544px, on whatever screen, the right column goes
   * under the text: a value at the left and its button at the right end, a
   * dropdown or segments over the whole width. For a value beside a button and
   * for a wide control. The width is the card's, so a narrow column on a tablet
   * does the same.
   */
  readonly stackOnPhone?: boolean | undefined;
};

const TITLE = "m-0 font-medium text-control leading-5";
const DESCRIPTION =
  "m-0 text-pretty text-description text-muted-foreground leading-5";

// A control keeps an id its caller gave it, so the title must point there
// instead of at the Field's generated one.
function ownId(control: ReactNode): string | undefined {
  if (!isValidElement<{ id?: unknown }>(control)) return undefined;
  return typeof control.props.id === "string" ? control.props.id : undefined;
}

/** A switch that can be pressed shows its own state; a disabled one looks alike. */
function saysItself(control: ReactNode): boolean {
  return (
    isValidElement<{ disabled?: unknown }>(control) &&
    control.type === Switch &&
    !control.props.disabled
  );
}

/**
 * One setting in a `RowList variant="joined"`, or one action in a
 * DangerZone: title and description on the left, the control or buttons on
 * the right. At every width the text keeps to its column and the right
 * column is centred on the whole row; nothing drops under the text unless the
 * row sets `stackOnPhone` (styles.css lays it out). The status words drop out
 * below 640px, since the control's own state says the same.
 */
export function SettingRow({
  title,
  badge,
  description,
  meta,
  status: words,
  control,
  actions,
  stackOnPhone = false,
  className,
  ...props
}: SettingRowProps): JSX.Element {
  const status = saysItself(control) ? null : words;
  const labelled = control !== undefined && control !== null;
  const below = Boolean(description) || (meta !== undefined && meta !== null);
  const body = (
    <>
      <span className="col-start-1 row-start-1 flex min-w-0 flex-wrap items-center gap-2 self-center leading-5">
        {labelled ? (
          <FieldLabel htmlFor={ownId(control)} className={TITLE}>
            {title}
          </FieldLabel>
        ) : (
          <span className={TITLE}>{title}</span>
        )}
        {badge}
      </span>
      {below ? (
        <span
          data-slot="setting-row-below"
          // Beside the control, a long address must break, not run under it.
          className="col-start-1 row-start-2 flex min-w-0 flex-col gap-[var(--werft-row-line-gap)] wrap-anywhere leading-4 max-md:leading-5"
        >
          {description ? (
            labelled ? (
              <FieldDescription className={cn(DESCRIPTION, "mt-0!")}>
                {description}
              </FieldDescription>
            ) : (
              <p className={DESCRIPTION}>{description}</p>
            )
          ) : null}
          {meta}
        </span>
      ) : null}
      {labelled || status || actions ? (
        <div
          data-slot="setting-row-end"
          data-stack={stackOnPhone || undefined}
          className={cn(
            // The 2px more keeps a menu's 44px off the switch beside it. A
            // control is taller than the words; the row keeps their height.
            "col-start-2 row-start-1 -my-1 flex flex-wrap items-center justify-end gap-2 self-center max-lg:gap-2.5",
            below && "row-span-2",
          )}
        >
          {status ? <span className="hidden sm:contents">{status}</span> : null}
          {control}
          {actions}
        </div>
      ) : null}
    </>
  );
  return (
    <RowListItem
      data-slot="setting-row"
      className={cn(
        "grid grid-cols-[minmax(0,1fr)_auto] content-center items-center gap-y-[var(--werft-row-line-gap)]",
        className,
      )}
      {...props}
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
