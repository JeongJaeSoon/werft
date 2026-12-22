import { Text } from "@werft-ai/ui";
import { Lock } from "lucide-react";

/** Why the control above is locked, under the control it describes. */
export function LockedNote({
  id,
  reason,
}: {
  readonly id: string;
  readonly reason: string | undefined;
}) {
  return reason === undefined ? null : (
    <Text id={id} variant="sub">
      <Lock aria-hidden="true" className="mr-1 inline size-4" />
      {reason}
    </Text>
  );
}
