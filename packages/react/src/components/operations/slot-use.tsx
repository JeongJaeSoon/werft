import { cn, Meter, Skeleton } from "@werft-ai/ui";
import type { JSX } from "react";

import type { SessionCountsMessages } from "./messages.ts";
import { useOperationsMessages } from "./use-messages.ts";

export interface SlotUseFigures {
  readonly used: number;
  readonly limit: number;
  readonly line?:
    | { readonly waiting: number; readonly afterSlotReturn: number }
    | undefined;
}

export interface SlotUseProps {
  /**
   * GET /v1/limits `usage.execution_slots_used` and
   * `limits.execution_slot_limit`; `null` while it is first read. `line` is
   * `usage.sessions_in_line` and `usage.sessions_waiting_after_slot_return`,
   * which an older server lacks.
   */
  readonly slots: SlotUseFigures | null;
  readonly className?: string | undefined;
  readonly messages?: Partial<SessionCountsMessages> | undefined;
}

/** The installation's slots in use against the limit, and who waits for one. */
export function SlotUse({
  slots,
  className,
  messages: override,
}: SlotUseProps): JSX.Element {
  const { messages, format } = useOperationsMessages("sessionCounts", override);
  const [used, rest] = slots
    ? messages.slotsUsed(format.count(slots.used), format.count(slots.limit))
    : ["", ""];
  return (
    <div
      data-slot="slot-use"
      className={cn("flex flex-col gap-2 p-4", className)}
    >
      <div className="flex items-center justify-between gap-3">
        <span className="text-muted-foreground">{messages.slots}</span>
        {slots ? (
          <span className="tabular-nums">
            <b className="font-bold">{used}</b>
            {rest}
          </span>
        ) : (
          <span aria-hidden="true" className="inline-block w-16">
            <Skeleton height="1lh" className="justify-center" decorative />
          </span>
        )}
      </div>
      {slots ? (
        <>
          <Meter
            value={slots.used}
            max={slots.limit}
            label={messages.slotsMeter}
          />
          {slots.line ? (
            <span className="text-caption text-muted-foreground tabular-nums">
              {messages.slotsLine(
                format.count(slots.line.waiting),
                format.count(slots.line.afterSlotReturn),
              )}
            </span>
          ) : null}
        </>
      ) : (
        <span aria-hidden="true" className="block">
          <Skeleton height="0.5rem" className="justify-center" decorative />
        </span>
      )}
    </div>
  );
}
