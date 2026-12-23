import type { SlackUserKind } from "@werft-ai/contracts";
import type {
  LinkedSurfaceAccount,
  LinkedSurfaceKind,
} from "./ports/linked-surface-people.ts";

// A guest of any team is a guest, whatever the others say.
const WIDEST = ["guest", "unconfirmed", "unreadable"] as const;

/** What a person is by what is known of each account they linked. */
export function linkedKindOf(
  kinds: readonly (LinkedSurfaceKind | SlackUserKind | null)[],
): LinkedSurfaceKind {
  return WIDEST.find((kind) => kinds.includes(kind)) ?? "member";
}

/** The same by what is stored alone, for where Slack is not to be asked. */
export const storedKindOf = (
  accounts: readonly Pick<LinkedSurfaceAccount, "kind" | "ask">[],
): LinkedSurfaceKind =>
  linkedKindOf(
    accounts.map(({ kind, ask }) => kind ?? (ask ? "unconfirmed" : null)),
  );
