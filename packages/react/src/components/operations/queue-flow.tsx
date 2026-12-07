import { Section, StatCard } from "@werft-ai/ui";
import type { JSX, ReactNode } from "react";

import type { QueueFlowMessages } from "./messages.ts";
import { Value } from "./placeholders.tsx";
import { useOperationsMessages } from "./use-messages.ts";

/** GET /v1/execution-queue: each figure is null when no turn is behind it. */
export interface QueueFlowFigures {
  readonly ended_turns: number | null;
  readonly claim_wait_p95_ms: number | null;
}

export interface QueueFlowProps {
  /** GET /v1/execution-queue; undefined while it is first read. */
  readonly flow: QueueFlowFigures | undefined;
  /** An ApiErrorState in place of the figures when they cannot be read. */
  readonly error?: ReactNode;
  readonly messages?: Partial<QueueFlowMessages> | undefined;
}

/** How the execution queue moved over the last hour, installation-wide. */
export function QueueFlow({
  flow,
  error,
  messages: override,
}: QueueFlowProps): JSX.Element {
  const { messages, format } = useOperationsMessages("queueFlow", override);
  const loading = flow === undefined;
  const figure = (value: number | null | undefined, shown: string) => (
    <Value loading={loading} width="4rem">
      {value === null ? (
        <span className="font-sans">{messages.notMeasured}</span>
      ) : (
        shown
      )}
    </Value>
  );
  return (
    <Section
      data-slot="queue-flow"
      title={messages.title}
      description={messages.description}
    >
      {error ?? (
        <div
          aria-busy={loading || undefined}
          className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,14rem),1fr))] gap-4"
        >
          <StatCard
            label={messages.ended}
            value={figure(
              flow?.ended_turns,
              format.count(flow?.ended_turns ?? 0),
            )}
            muted={flow?.ended_turns === null}
            description={
              flow?.ended_turns === null ? messages.noTurn : messages.endedNote
            }
          />
          <StatCard
            label={messages.waitP95}
            value={figure(
              flow?.claim_wait_p95_ms,
              format.elapsed(flow?.claim_wait_p95_ms ?? 0),
            )}
            muted={flow?.claim_wait_p95_ms === null}
            description={
              flow?.claim_wait_p95_ms === null
                ? messages.noTurn
                : messages.waitP95Note
            }
          />
          {/* A screen that announces its own loading passes `loading: ""`. */}
          {messages.loading ? (
            <output className="sr-only">
              {loading ? messages.loading : ""}
            </output>
          ) : null}
        </div>
      )}
    </Section>
  );
}
