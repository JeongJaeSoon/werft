import type { AgentCard } from "@werft-ai/contracts";
import { SessionServiceError } from "../access-control/index.ts";
import { maskSecrets } from "../text-checks.ts";

/**
 * Refuses a card whose `agents_md` holds a secret's shape. A release cannot
 * be changed once made, so the text is refused, never stored masked.
 */
export function assertAgentsMdWritable(card: AgentCard): void {
  const text = card.agents_md;
  if (text === undefined || maskSecrets(text) === text) return;
  throw new SessionServiceError(
    "BAD_REQUEST",
    "card.agents_md: secret_shape",
    undefined,
    { field: "card.agents_md", reason_code: "secret_shape" },
  );
}
