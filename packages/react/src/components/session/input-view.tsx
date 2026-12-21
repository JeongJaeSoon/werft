import type { PendingRequest } from "@werft-ai/contracts";
import { CodeBlock, KeyValueList } from "@werft-ai/ui";
import type { JSX } from "react";

import { inputText } from "./input-text.ts";

type PermissionRequest = Extract<PendingRequest, { kind: "permission" }>;

/** The names of a tool request's values, in the screen's language. */
export interface InputViewNames {
  readonly tool: string;
  readonly change: string;
  readonly branch: string;
  readonly reason: string;
}

/**
 * The folded view of a tool request's input: its values by name. A server
 * that sent no named values leaves the raw input to read instead.
 */
export function InputView({
  request,
  names,
}: {
  readonly request: PermissionRequest;
  readonly names: InputViewNames;
}): JSX.Element {
  const details = request.summary?.details ?? [];
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <KeyValueList
        variant="grid"
        className="grid-cols-[max-content_minmax(0,1fr)] gap-x-6"
        items={[
          {
            id: "tool",
            label: names.tool,
            value: (
              <span className="font-mono text-caption">{request.tool}</span>
            ),
          },
          ...details.map(({ name, value }) => ({
            id: name,
            label: names[name],
            value: <span className="[overflow-wrap:anywhere]">{value}</span>,
          })),
        ]}
      />
      {details.length > 0 ? null : (
        <CodeBlock className="max-h-60 overflow-y-auto">
          {inputText(request.input)}
        </CodeBlock>
      )}
    </div>
  );
}
