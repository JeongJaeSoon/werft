import type { JSX } from "react";

import type { FindingsMessages } from "./messages.ts";
import { Value } from "./placeholders.tsx";
import type { UsageToolFindingKind, UsageToolsResponse } from "./tools.ts";
import { FIGURE_GRID, UsageFigure } from "./usage-figures.tsx";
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
    <div data-slot="findings" className="@container/figures min-w-0">
      <div className={FIGURE_GRID[3]}>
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
            <UsageFigure
              key={kind}
              label={messages[kind]}
              value={
                <Value loading={data === undefined}>
                  {finding === undefined || figure === undefined ? (
                    <span className="text-subtle-foreground">
                      {messages.none}
                    </span>
                  ) : (
                    <span
                      className="block min-w-0 truncate max-md:text-part"
                      title={finding.name}
                    >
                      {finding.name}
                    </span>
                  )}
                </Value>
              }
              note={
                <Value loading={data === undefined}>
                  {figure === undefined ? "" : messages.detail[kind](figure)}
                </Value>
              }
            />
          );
        })}
      </div>
    </div>
  );
}
