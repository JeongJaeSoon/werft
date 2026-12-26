import type { PendingRequest } from "@werft-ai/contracts";
import { CodeBlock, KeyValueList } from "@werft-ai/ui";
import type { JSX } from "react";

import { inputText } from "./input-text.ts";

type PermissionRequest = Extract<PendingRequest, { kind: "permission" }>;

/** The names of a tool request's values, in the screen's language. */
export interface InputViewNames {
  readonly tool: string;
  readonly change: string;
  readonly reason: string;
  readonly title: string;
  readonly openedBy: string;
}

/**
 * A tool request's input: its values by name, then the raw input, because the
 * target line above may cut a long command short.
 */
export function InputView({
  request,
  names,
  rawLabel,
}: {
  readonly request: PermissionRequest;
  readonly names: InputViewNames;
  /** Folds the raw input under this label, for a view that is always open. */
  readonly rawLabel?: string;
}): JSX.Element {
  const details = request.summary?.details ?? [];
  const raw = (
    <CodeBlock className="max-h-60 overflow-y-auto">
      {inputText(request.input, request.tool)}
    </CodeBlock>
  );
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <KeyValueList
        variant="grid"
        className="grid-cols-[max-content_minmax(0,1fr)] gap-x-6"
        items={[
          {
            id: "tool",
            label: names.tool,
            value:
              rawLabel === undefined ? (
                <span className="font-mono text-caption [overflow-wrap:anywhere]">
                  {request.tool}
                </span>
              ) : (
                <span className="[overflow-wrap:anywhere]">{request.tool}</span>
              ),
          },
          ...details.map(({ name, value }) => ({
            id: name,
            label: names[name],
            value: <span className="[overflow-wrap:anywhere]">{value}</span>,
          })),
        ]}
      />
      {rawLabel === undefined ? (
        raw
      ) : (
        <details className="min-w-0">
          <summary className="w-fit cursor-pointer rounded-control py-0.5 text-caption text-muted-foreground hover:text-foreground">
            {rawLabel}
          </summary>
          <div className="mt-2">{raw}</div>
        </details>
      )}
    </div>
  );
}
