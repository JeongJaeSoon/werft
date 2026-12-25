import { StatCard } from "@werft-ai/ui";
import type { JSX } from "react";

import type { FindingsMessages } from "./messages.ts";
import { Value } from "./placeholders.tsx";
import type { UsageToolFindingKind, UsageToolsResponse } from "./tools.ts";
import { useOperationsMessages } from "./use-messages.ts";

const KINDS: readonly UsageToolFindingKind[] = [
  "most_time",
  "fails_often",
  "slowest",
];

export interface FindingsProps {
  /** `GET /v1/usage/tools`; undefined while it is read. */
  readonly data: UsageToolsResponse | undefined;
  readonly messages?: Partial<FindingsMessages> | undefined;
}

/**
 * The tools to look at: the one that took the most time, the one that fails
 * most often and the one with the slowest median, a card each. A card stays
 * in its place when no tool stands out.
 */
export function Findings({
  data,
  messages: override,
}: FindingsProps): JSX.Element {
  const { messages, format } = useOperationsMessages("findings", override);
  return (
    <div
      data-slot="findings"
      className="grid grid-cols-2 gap-4 sm:grid-cols-3 max-sm:gap-2 max-sm:[&>:last-child]:col-span-2"
    >
      {KINDS.map((kind) => {
        const finding = data?.findings.find((row) => row.kind === kind);
        // A finding may name a tool past the listed ones; it then carries
        // the figures itself, unless an older server sent none.
        const tool =
          data?.tools.find((row) => row.name === finding?.name) ??
          finding?.figures;
        const figure =
          tool &&
          {
            most_time: format.toolTime(tool.total_ms),
            fails_often: format.percent(tool.failed, tool.calls),
            slowest: format.toolTime(tool.median_ms),
          }[kind];
        return (
          <StatCard
            key={kind}
            label={messages[kind]}
            muted={data !== undefined && figure === undefined}
            value={
              <Value loading={data === undefined}>
                {finding === undefined || figure === undefined ? (
                  messages.none
                ) : (
                  <span
                    className="block truncate font-mono text-title"
                    title={finding.name}
                  >
                    {finding.name}
                  </span>
                )}
              </Value>
            }
            description={
              <Value loading={data === undefined}>
                {figure === undefined ? "" : messages.detail[kind](figure)}
              </Value>
            }
          />
        );
      })}
    </div>
  );
}
