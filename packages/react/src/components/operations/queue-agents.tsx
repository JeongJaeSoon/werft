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

/** Each agent's sessions waiting for a slot now, longest wait first. */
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
                </tr>
              </thead>
              <tbody>
                {agents.map(({ agent, seat_line }) => (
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
                    <td>{format.count(seat_line.waiting)}</td>
                    <td>{format.elapsed(seat_line.oldest_wait_sec * 1000)}</td>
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
