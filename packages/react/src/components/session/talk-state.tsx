import type { SessionState } from "@werft-ai/contracts/session-state";
import type { CharacterState } from "@werft-ai/ui";
import { type JSX, type ReactNode, useEffect, useRef } from "react";

import { AgentFigure, type FacedAgent } from "../agent-face.tsx";

/** What the character does while its session is at each state. */
const DOING: Record<SessionState, CharacterState> = {
  ended: "done",
  ending: "wait",
  stopping: "wait",
  stopped: "stuck",
  resuming: "wait",
  needs_approval: "wait",
  needs_input: "wait",
  needs_look: "stuck",
  cut_off: "stuck",
  background: "work",
  idle: "done",
  queued: "wait",
  running: "work",
};

export interface TalkStateProps {
  readonly agent: FacedAgent | null | undefined;
  readonly state: SessionState;
  /** The state in words. */
  readonly children: ReactNode;
  /** Whether it is in sight, so the head does not say the state too. */
  readonly onSeen?: ((seen: boolean) => void) | undefined;
}

/**
 * How the work stands, under the last message: the agent at it, as small as
 * its face beside its words and in the same place, and the word for it. Every
 * state takes the same height, so nothing moves when one follows another.
 */
export function TalkState({
  agent,
  state,
  children,
  onSeen,
}: TalkStateProps): JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element || !onSeen || typeof IntersectionObserver === "undefined")
      return;
    const observer = new IntersectionObserver(
      ([entry]) => onSeen(entry?.isIntersecting === true),
      { threshold: 0.5 },
    );
    observer.observe(element);
    return () => {
      observer.disconnect();
      onSeen(false);
    };
  }, [onSeen]);
  return (
    <div
      ref={ref}
      data-slot="talk-state"
      data-state={state}
      className="flex min-h-8 flex-none items-center gap-3 text-caption text-muted-foreground"
    >
      {agent ? (
        <AgentFigure
          agent={agent}
          state={DOING[state]}
          className="size-8 flex-none"
        />
      ) : null}
      {/* The picture says the kind of state: no dot beside the word. */}
      <span className="inline-flex min-w-0 flex-wrap items-center gap-x-2 [&_[data-slot=status-dot]]:hidden">
        {children}
      </span>
    </div>
  );
}
