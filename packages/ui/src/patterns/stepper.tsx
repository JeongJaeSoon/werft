import {
  type JSX,
  type KeyboardEvent,
  type ReactNode,
  useRef,
  useState,
} from "react";

import { cn } from "../foundations/cn.ts";
import { TOUCH_CLASS } from "../foundations/touch.ts";

/*
 * Not a shadcn item (shadcn has no stepper). The steps form one tab stop:
 * Tab lands on the current step, the arrow keys, Home and End move between
 * steps that can be selected, and Enter or Space selects one. Which steps a
 * user may go back or forward to is the screen's decision, passed in as
 * `disabled`; without `onStepSelect` the steps are only a progress display.
 *
 * The steps are one line of numbered names over a rule. Their order says
 * which are behind the reader; a screen reader is told so in a word.
 */

export interface StepperStep {
  readonly id: string;
  readonly label: ReactNode;
  readonly description?: ReactNode | undefined;
  readonly disabled?: boolean | undefined;
  /** A word shown after the name, e.g. "선택". A finished step says `completedLabel` instead. */
  readonly status?: ReactNode | undefined;
}

export interface StepperProps {
  readonly steps: readonly StepperStep[];
  readonly currentStepId: string;
  /** Names the step list for screen readers, e.g. "에이전트 만들기 단계". */
  readonly label: string;
  readonly onStepSelect?: ((id: string) => void) | undefined;
  /** Said after each step before the current one. */
  readonly completedLabel?: string | undefined;
  readonly className?: string | undefined;
}

type StepState = "complete" | "current" | "upcoming";

const NEXT_KEYS = new Set(["ArrowRight", "ArrowDown"]);
const PREVIOUS_KEYS = new Set(["ArrowLeft", "ArrowUp"]);

export function Stepper({
  steps,
  currentStepId,
  label,
  onStepSelect,
  completedLabel = "완료",
  className,
}: StepperProps): JSX.Element {
  const currentIndex = steps.findIndex((step) => step.id === currentStepId);
  const [focusId, setFocusId] = useState(currentStepId);
  // When the screen moves to another step, the tab stop follows it.
  const [shownStepId, setShownStepId] = useState(currentStepId);
  if (shownStepId !== currentStepId) {
    setShownStepId(currentStepId);
    setFocusId(currentStepId);
  }
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const selectable = steps.filter((step) => !step.disabled);
  const tabStopId = selectable.some((step) => step.id === focusId)
    ? focusId
    : (selectable.find((step) => step.id === currentStepId) ?? selectable[0])
        ?.id;

  const moveFocus = (event: KeyboardEvent, fromId: string): void => {
    const at = selectable.findIndex((step) => step.id === fromId);
    let target: StepperStep | undefined;
    if (NEXT_KEYS.has(event.key))
      target = selectable[(at + 1) % selectable.length];
    else if (PREVIOUS_KEYS.has(event.key))
      target = selectable[(at - 1 + selectable.length) % selectable.length];
    else if (event.key === "Home") target = selectable[0];
    else if (event.key === "End") target = selectable.at(-1);
    if (!target) return;
    event.preventDefault();
    setFocusId(target.id);
    buttons.current.get(target.id)?.focus();
  };

  return (
    <nav aria-label={label} data-slot="stepper" className={className}>
      <ol className="flex flex-wrap items-center gap-x-5 gap-y-1 max-lg:gap-y-6 max-md:gap-y-5 break-keep border-b pb-3 text-control">
        {steps.map((step, index) => {
          const state: StepState =
            index < currentIndex
              ? "complete"
              : index === currentIndex
                ? "current"
                : "upcoming";
          const status = state === "complete" ? completedLabel : step.status;
          const body = (
            <>
              <span>
                {index + 1}. {step.label}
              </span>
              {status ? (
                <span
                  data-slot="stepper-step-status"
                  className={
                    state === "complete"
                      ? "sr-only"
                      : "font-normal text-caption"
                  }
                >
                  <span className="sr-only">, </span>
                  {status}
                </span>
              ) : null}
              {step.description ? (
                <span className="font-normal text-caption">
                  {step.description}
                </span>
              ) : null}
            </>
          );
          const stepClass = cn(
            "inline-flex min-w-0 items-baseline gap-1.5",
            state === "current"
              ? "font-medium text-foreground"
              : "text-muted-foreground",
          );
          return (
            <li key={step.id} data-slot="stepper-step" data-state={state}>
              {onStepSelect ? (
                <button
                  type="button"
                  ref={(node) => {
                    if (node) buttons.current.set(step.id, node);
                    else buttons.current.delete(step.id);
                  }}
                  aria-current={state === "current" ? "step" : undefined}
                  disabled={step.disabled}
                  tabIndex={step.id === tabStopId ? 0 : -1}
                  onFocus={() => setFocusId(step.id)}
                  onKeyDown={(event) => moveFocus(event, step.id)}
                  onClick={() => onStepSelect(step.id)}
                  className={cn(
                    stepClass,
                    TOUCH_CLASS,
                    "rounded-control text-start enabled:cursor-pointer enabled:hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                  )}
                >
                  {body}
                </button>
              ) : (
                <div
                  aria-current={state === "current" ? "step" : undefined}
                  className={stepClass}
                >
                  {body}
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
