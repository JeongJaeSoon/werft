import { writesToAgent } from "@werft-ai/contracts";
import { Text } from "@werft-ai/ui";
import type { JSX } from "react";

/** Under what a request sends another agent, what may be in it and how long an allow lasts. */
export function ToAgentNote({
  tool,
  note,
}: {
  readonly tool: string;
  readonly note: string | undefined;
}): JSX.Element | null {
  if (note === undefined || !writesToAgent(tool)) return null;
  return (
    <Text data-slot="to-agent-note" variant="meta">
      {note}
    </Text>
  );
}
