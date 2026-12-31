import type { JSX, ReactNode } from "react";

import { cn } from "../foundations/cn.ts";
import { TOUCH_GAP } from "../foundations/touch.ts";

export type ChatHeadProps = {
  /** The agent's face, 40px. A phone's header line has the name alone. */
  readonly face: ReactNode;
  readonly title: ReactNode;
  /** How it stands, beside the title. */
  readonly state?: ReactNode;
  /**
   * The state is said where the reader is looking, under the last message: it
   * keeps its room here and is not said twice.
   */
  readonly stateSaid?: boolean;
  /** Short marks that hold whatever the state, such as who may see it. */
  readonly tags?: ReactNode;
  /** The quiet line under the title. */
  readonly line?: ReactNode;
  /** Its buttons, at the end. */
  readonly actions?: ReactNode;
  /** The conversation has gone under the head: a line parts the two. */
  readonly under?: boolean;
};

/**
 * What a conversation is headed with: whose it is, what it is about, how it
 * stands. A title made of somebody's whole first message keeps to two lines.
 */
export function ChatHead({
  face,
  title,
  state,
  stateSaid = false,
  tags,
  line,
  actions,
  under = false,
}: ChatHeadProps): JSX.Element {
  return (
    <header
      data-slot="page-header"
      data-under={under || undefined}
      // A phone's room above is what a thumb needs to press the first line.
      className="flex min-w-0 flex-none items-center justify-between gap-4 border-b border-transparent pb-4 transition-colors data-under:border-border motion-reduce:transition-none max-md:items-start max-md:pt-2.5"
    >
      <div className="flex min-w-0 gap-3">
        <span className="mt-0.5 flex size-10 flex-none max-md:hidden">
          {face}
        </span>
        <div className="flex min-w-0 flex-col justify-center">
          <div className="flex min-w-0 items-baseline gap-3">
            <h1 className="m-0 min-w-0 font-semibold text-title max-md:sr-only">
              <span data-page-name="" className="line-clamp-2 wrap-anywhere">
                {title}
              </span>
            </h1>
            {state ? (
              <span
                data-slot="head-state"
                className={cn(
                  "flex-none transition-opacity duration-(--werft-motion-normal) motion-reduce:transition-none max-md:hidden",
                  stateSaid && "invisible opacity-0",
                )}
              >
                {state}
              </span>
            ) : null}
            <span className="flex flex-none items-center gap-1.5 empty:hidden">
              {tags}
            </span>
          </div>
          {line}
        </div>
      </div>
      <div
        // On a phone too, where a head of only a title takes no room.
        data-head-has=""
        className={cn(
          "flex flex-none items-center gap-2 empty:hidden",
          TOUCH_GAP,
        )}
      >
        {actions}
      </div>
    </header>
  );
}
