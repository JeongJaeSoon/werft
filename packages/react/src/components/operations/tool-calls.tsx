import { Badge, EmptyState, Skeleton, TableTime, Text } from "@werft-ai/ui";
import type { JSX, ReactNode } from "react";

import { useWerft } from "../../provider.tsx";
import type { ToolCallsMessages } from "./messages.ts";
import type { UsageToolCall } from "./tools.ts";
import { useOperationsMessages } from "./use-messages.ts";

export const OUTCOME_BADGE = {
  ok: "green",
  failed: "red",
  unknown: "gray",
} as const;

export interface ToolCallsProps {
  /** `GET /v1/usage/tools/{name}/calls` `calls`; undefined while it is read. */
  readonly calls: readonly UsageToolCall[] | undefined;
  /** Only the failed calls were asked for, so none means none failed. */
  readonly failedOnly?: boolean | undefined;
  /** Placeholder rows while `calls` is read; the host says it is loading. */
  readonly loadingRows?: number | undefined;
  /** A link of this look to the model call that asked for the tool. */
  readonly modelCallLink?:
    | ((link: {
        readonly id: string;
        readonly className: string;
        readonly children: string;
      }) => ReactNode)
    | undefined;
  readonly messages?: Partial<ToolCallsMessages> | undefined;
}

const ROW =
  "grid min-h-10 grid-cols-[1fr_auto_72px] items-center gap-3 border-b py-1 last:border-b-0";

/**
 * One tool's calls in the sessions the viewer may read: the session, agent
 * and time, how long it took and how it ended. The note says the totals hold
 * more, to everyone alike. An unknown outcome is never drawn as success.
 */
export function ToolCalls({
  calls,
  failedOnly = false,
  loadingRows = 3,
  modelCallLink,
  messages: override,
}: ToolCallsProps): JSX.Element {
  const { messages, format } = useOperationsMessages("toolCalls", override);
  const { locale, renderLink } = useWerft();
  return (
    <div data-slot="tool-calls">
      <Text variant="meta" className="-mt-1 mb-2 leading-4">
        {messages.note}
      </Text>
      {calls === undefined ? (
        // A call row's two lines at their heights, so the list does not grow
        // when the calls come; no empty items for assistive tech.
        <ul aria-hidden="true" className="m-0 list-none p-0">
          {Array.from({ length: loadingRows }, (_, row) => row).map((row) => (
            <li key={row} className={ROW}>
              <span className="flex min-w-0 flex-col">
                <Skeleton
                  decorative
                  width="50%"
                  height="1lh"
                  className="justify-center"
                />
                <Skeleton
                  decorative
                  width="35%"
                  height="1rem"
                  className="justify-center"
                />
              </span>
            </li>
          ))}
        </ul>
      ) : calls.length === 0 ? (
        <EmptyState title={failedOnly ? messages.noFailed : messages.empty} />
      ) : (
        <ul className="m-0 list-none p-0">
          {calls.map((call) => (
            <li key={`${call.occurred_at}-${call.session_id}`} className={ROW}>
              <span className="flex min-w-0 flex-col max-md:whitespace-normal md:[&>*]:truncate">
                {renderLink({
                  to: "session",
                  id: call.session_id,
                  className:
                    "text-link no-underline hover:underline max-md:py-2.5",
                  children: call.title ?? call.session_id,
                })}
                <Text as="span" variant="meta" className="leading-4">
                  {call.agent_hidden && `${messages.hiddenAgent} · `}
                  {call.agent !== null && `${call.agent} · `}
                  <TableTime value={call.occurred_at} locale={locale} />
                </Text>
                {call.model_call_id === undefined
                  ? null
                  : modelCallLink?.({
                      id: call.model_call_id,
                      className:
                        "w-fit text-caption text-link leading-4 no-underline hover:underline max-md:py-3",
                      children: messages.modelCall,
                    })}
              </span>
              <span className="text-subtle-foreground tabular-nums">
                {call.duration_ms === null
                  ? messages.none
                  : format.toolTime(call.duration_ms)}
              </span>
              <span className="flex justify-end">
                <Badge variant={OUTCOME_BADGE[call.outcome]}>
                  {messages.outcome[call.outcome]}
                </Badge>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
