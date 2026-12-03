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
  /** What an allow does for such a call. */
  readonly once: string;
}

/** Why auto mode refused the call and what one allow lets it do. */
export function ClassifierNote({
  classifier,
  messages,
}: {
  readonly classifier: PermissionRequest["classifier"];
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
      <Text variant="meta" className="[overflow-wrap:anywhere]">
        {classifier.verdict === "blocked"
          ? messages.reason(classifier.reason)
          : messages.unavailableReason}
      </Text>
      <Text variant="meta">{messages.once}</Text>
    </div>
  );
}
