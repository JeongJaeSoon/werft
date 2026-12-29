import type { ClassifierLimit } from "@werft-ai/contracts";
import { Text } from "@werft-ai/ui";
import type { JSX } from "react";

import type { PermissionRequest } from "./approval-card.tsx";

export interface ClassifierNoteMessages {
  readonly blocked: string;
  readonly unavailable: string;
  /** Takes auto mode's own words for why it refused. */
  readonly reason: (reason: string) => string;
  /** Said in place of the engine's words when it gave no verdict. */
  readonly unavailableReason: string;
  /** How many calls it refused before a person was asked. */
  readonly limit: (limit: ClassifierLimit) => string;
  /** What an allow does for such a call; left out where none can be given. */
  readonly once?: string | undefined;
}

/** Why auto mode refused the call and what one allow lets it do. */
export function ClassifierNote({
  request: { classifier, classifier_limit: limit },
  messages,
}: {
  readonly request: Pick<PermissionRequest, "classifier" | "classifier_limit">;
  readonly messages: ClassifierNoteMessages | undefined;
}): JSX.Element | null {
  if (classifier === undefined || messages === undefined) return null;
  return (
    <div data-slot="classifier-note" className="flex min-w-0 flex-col gap-1">
      <Text className="font-medium text-control text-foreground">
        {classifier.verdict === "blocked"
          ? messages.blocked
          : messages.unavailable}
      </Text>
      {limit === undefined ? null : (
        <Text variant="meta">{messages.limit(limit)}</Text>
      )}
      <Text variant="meta" className="[overflow-wrap:anywhere]">
        {classifier.verdict === "blocked"
          ? messages.reason(limit?.reason ?? classifier.reason)
          : messages.unavailableReason}
      </Text>
      {messages.once === undefined ? null : (
        <Text variant="meta">{messages.once}</Text>
      )}
    </div>
  );
}
