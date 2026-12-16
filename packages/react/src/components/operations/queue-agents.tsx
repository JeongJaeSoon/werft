import type { ExecutionQueueAgent } from "@werft-ai/contracts/execution-queue";
import { Card, CardContent, Section } from "@werft-ai/ui";
import type { JSX } from "react";

import { useWerft } from "../../provider.tsx";
import { OPERATIONS_MESSAGES } from "./messages.ts";
import { Box } from "./placeholders.tsx";
import {
  QUEUE_AGENTS_MESSAGES,
  type QueueAgentsMessages,
} from "./queue-agents-messages.ts";

export interface QueueAgentsProps {
  /** `GET /v1/execution-queue` `agents`; undefined while it is read. */
  readonly agents: readonly ExecutionQueueAgent[] | undefined;
  readonly messages?: Partial<QueueAgentsMessages> | undefined;
}

/** None waiting in that line: 0 and no wait, never left blank. */
function LineCells({
  wait,
  format,
  none,
}: {
  readonly wait: ExecutionQueueAgent["seat_line"];
  readonly format: (typeof OPERATIONS_MESSAGES)["ko"]["format"];
  readonly none: string;
}) {
  return (
    <>
      <td>{format.count(wait?.waiting ?? 0)}</td>
      <td>
        {wait === null ? (
          <span className="text-muted-foreground">{none}</span>
        ) : (
          format.elapsed(wait.oldest_wait_sec * 1000)
        )}
      </td>
    </>
  );
}

/**
 * Each agent's sessions waiting for a slot and model calls waiting in a
 * provider's line now, longest wait first.
 */
export function QueueAgents({
  agents,
  messages: override,
}: QueueAgentsProps): JSX.Element {
  const { locale } = useWerft();
  const messages = { ...QUEUE_AGENTS_MESSAGES[locale], ...override };
  const { format } = OPERATIONS_MESSAGES[locale];
  return (
    <Section
      data-slot="queue-agents"
      title={messages.title}
      description={messages.description}
    >
      <Card>
        <CardContent>
          {agents === undefined ? (
            <Box height="4rem" />
          ) : agents.length === 0 ? (
            <p className="text-muted-foreground text-sm">{messages.empty}</p>
          ) : (
            <table className="w-full text-left text-sm tabular-nums">
              <thead className="text-caption text-muted-foreground">
                <tr>
                  <th scope="col" className="font-normal">
                    {messages.agent}
                  </th>
                  <th scope="col" className="font-normal">
                    {messages.waiting}
                  </th>
                  <th scope="col" className="font-normal">
                    {messages.oldestWait}
                  </th>
                  <th scope="col" className="font-normal">
                    {messages.modelWaiting}
                  </th>
                  <th scope="col" className="font-normal">
                    {messages.modelOldestWait}
                  </th>
                </tr>
              </thead>
              <tbody>
                {agents.map(({ agent, seat_line, model_line }) => (
                  <tr key={agent?.id ?? ""}>
                    <th scope="row" className="py-1 font-normal">
                      {agent === null ? (
                        <span className="text-muted-foreground">
                          {messages.noAgent}
                        </span>
                      ) : (
                        <>
                          {agent.name}{" "}
                          <span className="text-muted-foreground">
                            {agent.slug}
                          </span>
                        </>
                      )}
                    </th>
                    <LineCells
                      wait={seat_line}
                      format={format}
                      none={messages.none}
                    />
                    <LineCells
                      wait={model_line}
                      format={format}
                      none={messages.none}
                    />
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>
    </Section>
  );
}
