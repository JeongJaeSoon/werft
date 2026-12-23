import {
  Badge,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
  Text,
} from "@werft-ai/ui";
import type { JSX, ReactNode } from "react";

import type { ToolSort, ToolTableMessages } from "./messages.ts";
import { Value } from "./placeholders.tsx";
import type { UsageTool } from "./tools.ts";
import { UsageCard } from "./usage-card.tsx";
import { useOperationsMessages } from "./use-messages.ts";

const LOADING_ROWS = ["a", "b", "c"] as const;

type Figure = "calls" | "failed" | "failureRate" | "median" | "max" | "total";

const FIGURES: readonly Figure[] = [
  "calls",
  "failed",
  "failureRate",
  "median",
  "max",
  "total",
];

// A phone's one line under the name begins with what the rows are sorted by.
const PHONE_FIGURES: Readonly<Record<ToolSort, readonly Figure[]>> = {
  calls: ["calls", "failureRate", "median"],
  failed: ["failureRate", "failed", "calls"],
  time: ["total", "calls", "failureRate"],
  slow: ["median", "calls", "failureRate"],
};

export interface ToolTableProps {
  /** `GET /v1/usage/tools` `tools`, in the order to show; undefined while it is read. */
  readonly tools: readonly UsageTool[] | undefined;
  /** What `tools` is sorted by. */
  readonly sort: ToolSort;
  /** Opens one tool's calls. */
  readonly onOpen: (name: string) => void;
  /** What a tool does, such as "셸 명령". It is not an API field. */
  readonly describe: (name: string) => string | undefined;
  /** The search, agent and sort above the rows. */
  readonly filter: ReactNode;
  /** `tools` is a search's matches, so none means no match. */
  readonly searched: boolean;
  /** In place of the rows when they could not be read. */
  readonly error?: ReactNode | undefined;
  readonly messages?: Partial<ToolTableMessages> | undefined;
}

/** Every tool's calls, failures and durations. A tool's name opens its calls. */
export function ToolTable({
  tools,
  sort,
  onOpen,
  describe,
  filter,
  searched,
  error,
  messages: override,
}: ToolTableProps): JSX.Element {
  const { messages, format } = useOperationsMessages("toolTable", override);
  const figures = (tool: UsageTool): Readonly<Record<Figure, string>> => ({
    calls: format.count(tool.calls),
    failed: format.count(tool.failed),
    failureRate: format.percent(tool.failed, tool.calls),
    median: format.elapsed(tool.median_ms),
    max: format.elapsed(tool.max_ms),
    total: format.elapsed(tool.total_ms),
  });
  const columns = FIGURES.length + 2;
  return (
    <UsageCard
      card="tools"
      title={
        <span className="flex items-center gap-2">
          {messages.title}
          {error ? null : (
            <Badge>
              <Value loading={tools === undefined} width="0.75rem">
                {tools?.length}
              </Value>
            </Badge>
          )}
        </span>
      }
    >
      <div className="px-4">{filter}</div>
      {error ?? (
        <TableContainer label={messages.title}>
          <Table compact stackOnPhone aria-busy={tools === undefined}>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">{messages.name}</TableHead>
                {FIGURES.map((figure) => (
                  <TableHead key={figure} scope="col" variant="numeric">
                    {messages[figure]}
                  </TableHead>
                ))}
                <TableHead scope="col" ratio={3}>
                  {messages.about}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {tools === undefined
                ? LOADING_ROWS.map((row) => (
                    <TableRow key={row}>
                      <TableCell colSpan={columns}>
                        <Skeleton decorative width="60%" height="1lh" />
                      </TableCell>
                    </TableRow>
                  ))
                : tools.map((tool) => {
                    const shown = figures(tool);
                    return (
                      <TableRow key={tool.name}>
                        <TableCell
                          summary={PHONE_FIGURES[sort]
                            .map(
                              (figure) =>
                                `${messages[figure]} ${shown[figure]}`,
                            )
                            .join(" · ")}
                        >
                          <button
                            type="button"
                            className="max-w-full cursor-pointer truncate rounded-sm font-mono text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:-outline-offset-2"
                            onClick={() => onOpen(tool.name)}
                          >
                            {tool.name}
                          </button>
                        </TableCell>
                        {FIGURES.map((figure) => (
                          <TableCell key={figure} variant="numeric">
                            {shown[figure]}
                          </TableCell>
                        ))}
                        <TableCell className="text-muted-foreground">
                          {describe(tool.name)}
                        </TableCell>
                      </TableRow>
                    );
                  })}
              {tools?.length === 0 ? (
                <TableRow>
                  <TableCell
                    colSpan={columns}
                    className="text-muted-foreground"
                  >
                    {searched ? messages.noMatch : messages.empty}
                  </TableCell>
                </TableRow>
              ) : null}
            </TableBody>
          </Table>
        </TableContainer>
      )}
      <Text as="p" variant="meta" className="m-0 px-4">
        {messages.note}
      </Text>
    </UsageCard>
  );
}
