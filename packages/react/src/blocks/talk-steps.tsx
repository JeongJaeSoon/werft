import { StatusDot, TOUCH_CLASS } from "@werft-ai/ui";
import { Check, ChevronRight, Hand } from "lucide-react";
import { type JSX, type ReactNode, useId, useState } from "react";

import type { WorkStep } from "../work-steps.ts";
import { useBlockText } from "./text.ts";

const ROW =
  "grid min-h-6.5 w-full grid-cols-[--spacing(4)_minmax(0,1fr)_auto] items-center gap-2 text-left text-description max-md:min-h-8";
const MARK = "size-3.5 justify-self-center";

function Row({
  mark,
  now = false,
  children,
}: {
  readonly mark: ReactNode;
  readonly now?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <li
      aria-current={now ? "step" : undefined}
      className={`${ROW} text-muted-foreground aria-[current]:font-semibold aria-[current]:text-foreground`}
    >
      {mark}
      <span className="min-w-0 wrap-anywhere">{children}</span>
    </li>
  );
}

/**
 * How the work of a thread stands: `resting` goes on later, `finished` ended
 * by itself, and `stopped` by a person or a failure.
 */
export type WorkGoing =
  | "working"
  | "waiting"
  | "resting"
  | "finished"
  | "stopped";

/**
 * The to-do list the agent keeps for a thread's work: what is done folded,
 * what it is at, and what is left. Work that ended keeps what is done alone,
 * as its progress message in Slack does. A list of one says nothing the
 * thread's name does not.
 */
export function WorkSteps({
  steps,
  going,
}: {
  readonly steps: readonly WorkStep[];
  readonly going: WorkGoing;
}): JSX.Element | null {
  const { t } = useBlockText();
  const [open, setOpen] = useState(false);
  const pastId = useId();
  if (steps.length < 2) return null;
  const past = steps.filter(({ state }) => state === "completed");
  const ended = going === "finished" || going === "stopped";
  if (ended && past.length === 0) return null;
  const undone = steps.length - past.length;
  const left = ended ? [] : steps.filter(({ state }) => state !== "completed");
  const now = left.find(({ state }) => state === "in_progress") ?? left[0];
  const done = <Check aria-hidden="true" className={MARK} />;
  const rows = (of: readonly WorkStep[], mark: (step: WorkStep) => ReactNode) =>
    of.map((step, at) => (
      // A list written whole has no ids, and its lines keep their places.
      <Row key={step.id ?? at} mark={mark(step)} now={step === now}>
        {step.text}
      </Row>
    ));
  return (
    <div data-slot="talk-steps" className="flex-none border-b py-2">
      {past.length === 0 ? null : (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={pastId}
          onClick={() => setOpen(!open)}
          className={`${ROW} ${TOUCH_CLASS} cursor-pointer rounded-sm border-0 bg-transparent p-0 text-muted-foreground hover:text-foreground`}
        >
          {done}
          <span>
            {t(
              undone === 0
                ? "talk.steps.all"
                : going === "finished"
                  ? "talk.steps.done"
                  : going === "stopped"
                    ? "talk.steps.some"
                    : "talk.steps.past",
              { count: past.length, total: steps.length },
            )}
          </span>
          <ChevronRight
            aria-hidden="true"
            className={`${MARK} transition-transform motion-reduce:transition-none ${open ? "rotate-90" : ""}`}
          />
        </button>
      )}
      <ul
        id={pastId}
        hidden={!open}
        aria-label={t("talk.steps.done")}
        className="m-0 list-none p-0"
      >
        {rows(past, () => done)}
      </ul>
      {left.length === 0 ? null : (
        <ul aria-label={t("talk.steps")} className="m-0 list-none p-0">
          {rows(left, (step) =>
            step !== now ? (
              <span
                aria-hidden="true"
                className="size-2 justify-self-center rounded-full border"
              />
            ) : going === "waiting" ? (
              <Hand aria-hidden="true" className={`${MARK} text-link`} />
            ) : (
              <StatusDot
                status={going === "working" ? "run" : "idle"}
                className="justify-self-center"
              />
            ),
          )}
        </ul>
      )}
    </div>
  );
}
