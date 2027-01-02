import {
  Children,
  Fragment,
  isValidElement,
  type JSX,
  type ReactNode,
} from "react";

import { cn } from "../foundations/cn.ts";
import { CopyButton } from "./copy-button.tsx";

/*
 * Something done in order, top to bottom. A line joins the numbers. The
 * buttons of every step share one column at the right end, as wide as the
 * widest of them, so both their edges line up; what a step copies or asks for
 * takes the whole width under its words. Where there is no room for that
 * column the buttons come under the words.
 */

/**
 * `done` only for what the server knows. `now` is the one to do next, `todo`
 * waits for it, and `open` is a step nobody can tell is done. `unknown`:
 * whether it is done could not be read.
 */
export type StepsItemState = "done" | "now" | "todo" | "open" | "unknown";

export interface StepsItem {
  readonly id: string;
  readonly title: ReactNode;
  readonly description?: ReactNode | undefined;
  readonly state?: StepsItemState | undefined;
  /** Buttons, a `CopyField` or inputs, under the words. */
  readonly body?: ReactNode | undefined;
}

export interface StepsProps {
  readonly items: readonly StepsItem[];
  /** Read out after each done item; the circle's check mark is not. */
  readonly completedLabel?: string | undefined;
  readonly nowLabel?: string | undefined;
  readonly unknownLabel?: string | undefined;
  readonly className?: string | undefined;
}

const CIRCLE: Readonly<Record<StepsItemState, string>> = {
  done: "border border-(color:--werft-tone-success-border) bg-(color:--werft-tone-success-bg) text-(color:--werft-tone-success-fg)",
  now: "border-2 border-foreground text-foreground",
  todo: "border border-dashed border-border-strong text-muted-foreground",
  open: "border border-border-strong text-foreground",
  unknown: "border border-dashed border-border-strong text-muted-foreground",
};

/** A step's buttons, and the rest of what it holds. */
function parts(body: ReactNode): readonly [ReactNode, readonly ReactNode[]] {
  if (!isValidElement<{ readonly children?: ReactNode }>(body))
    return [null, body ? [body] : []];
  if (body.type === StepActions) return [body, []];
  if (body.type !== Fragment) return [null, [body]];
  const all = Children.toArray(body.props.children);
  const [first, ...rest] = all;
  return isValidElement(first) && first.type === StepActions
    ? [first, rest]
    : [null, all];
}

export function Steps({
  items,
  completedLabel = "완료",
  nowLabel,
  unknownLabel = "확인할 수 없음",
  className,
}: StepsProps): JSX.Element {
  return (
    <div data-slot="steps-frame" className="@container">
      <ol
        data-slot="steps"
        className={cn(
          "m-0 grid list-none grid-cols-[1.5rem_minmax(0,1fr)] gap-x-3 p-0 @min-[36rem]:grid-cols-[1.5rem_minmax(0,1fr)_auto]",
          className,
        )}
      >
        {items.map((item, index) => {
          const state = item.state ?? "open";
          const spoken =
            state === "done"
              ? completedLabel
              : state === "unknown"
                ? unknownLabel
                : state === "now"
                  ? nowLabel
                  : undefined;
          const [actions, rest] = parts(item.body);
          return (
            <li
              key={item.id}
              data-slot="steps-item"
              data-state={state}
              aria-current={state === "now" ? "step" : undefined}
              className="group/step relative col-span-full grid grid-cols-subgrid items-start pb-8 last:pb-0"
            >
              <span
                aria-hidden="true"
                className="absolute start-3 top-7 bottom-1 w-px -translate-x-1/2 bg-border-strong group-last/step:hidden"
              />
              <span
                aria-hidden="true"
                title={state === "unknown" ? unknownLabel : undefined}
                className={cn(
                  "grid size-6 place-content-center rounded-full font-medium text-caption tabular-nums",
                  CIRCLE[state],
                )}
              >
                {state === "done" ? "✓" : state === "unknown" ? "?" : index + 1}
              </span>
              <div
                className={cn("min-w-0", !actions && "@min-[36rem]:col-span-2")}
              >
                <div
                  className={cn(
                    "text-control leading-6!",
                    state === "now"
                      ? "font-semibold"
                      : state === "done"
                        ? "font-normal"
                        : "font-medium",
                    state === "todo" && "text-muted-foreground",
                  )}
                >
                  {item.title}
                  {spoken ? <span className="sr-only">, {spoken}</span> : null}
                </div>
                {item.description || state === "unknown" ? (
                  <div className="text-description text-muted-foreground leading-5!">
                    {item.description}
                    {state === "unknown" ? (
                      <span aria-hidden="true">
                        {item.description ? " · " : null}
                        {unknownLabel}
                      </span>
                    ) : null}
                  </div>
                ) : null}
              </div>
              {actions ? (
                <div
                  data-slot="steps-actions"
                  className="col-start-2 mt-3 @min-[36rem]:col-start-3 @min-[36rem]:row-start-1 @min-[36rem]:-mt-1 @min-[36rem]:[&>*>:only-child]:w-full @min-[36rem]:[&>*>input[hidden]+button]:w-full"
                >
                  {actions}
                </div>
              ) : null}
              {rest.length > 0 ? (
                <div
                  data-slot="steps-body"
                  className="col-start-2 col-end-[-1] mt-3 grid min-w-0 grid-cols-subgrid gap-y-3 [&>*]:col-span-full"
                >
                  {rest}
                </div>
              ) : null}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** The buttons of one step. */
export function StepActions({
  children,
}: {
  readonly children: ReactNode;
}): JSX.Element {
  return (
    <div
      data-slot="step-actions"
      className="flex flex-wrap items-center gap-2 [&>*]:min-w-(--werft-step-action) [[data-slot=steps-body]_&]:@min-[36rem]:justify-end"
    >
      {children}
    </div>
  );
}

/** A value to take elsewhere, all of it in sight, and Copy. */
export function CopyField({
  value,
  name,
  label,
  copiedLabel,
  caption,
}: {
  readonly value: string;
  /** What the value is, for a screen reader at the button. */
  readonly name: string;
  readonly label: string;
  readonly copiedLabel: string;
  /** Shown above it when the step's words do not say where it goes. */
  readonly caption?: string;
}): JSX.Element {
  return (
    <div
      data-slot="copy-field"
      className="grid grid-cols-[minmax(0,1fr)] items-start justify-items-stretch gap-x-3 gap-y-2 @max-[36rem]:[&>button]:justify-self-start @min-[36rem]:gap-y-1 @min-[36rem]:grid-cols-subgrid"
    >
      {caption ? (
        <span className="col-span-full font-medium text-control">
          {caption}
        </span>
      ) : null}
      <code className="grid min-h-(--werft-control-height) min-w-0 select-all content-center rounded-control border border-input bg-surface-sunken px-3 py-1.5 font-mono text-caption leading-4! wrap-anywhere">
        {value.split(/(?<=\/)/).map((part, at) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one fixed value.
          <Fragment key={at}>
            {at > 0 ? <wbr /> : null}
            {part}
          </Fragment>
        ))}
      </code>
      <CopyButton
        value={value}
        label={label}
        description={name}
        copiedLabel={copiedLabel}
        className="min-w-(--werft-step-action)"
        variant="outline"
      />
    </div>
  );
}
