// Asks Slack ahead what each linked account is to its team, one a pass, so
// nobody waits for it, or is held as a guest for it, when they open the
// console: those nothing is known of first, then those last told a day ago.
import type { StructuredLogger } from "@werft-ai/observability";
import type {
  LinkedSurfaceAccount,
  LinkedSurfaceAccountStore,
} from "@werft-ai/platform";
import type { SlackLinkedKinds } from "../wiring/chat-slack.ts";

/** Under Slack's 100 `users.info` calls a minute, with room for the role's own. */
export const LINKED_KIND_SPACING_MS = 1_200;
/** How soon a list with none left is read again, and how long a failure waits. */
export const LINKED_KIND_PAUSE_MS = 60_000;
const READ_AT_ONCE = 500;

/** What a process keeps between passes. */
export type LinkedKindFillState = {
  queue: LinkedSurfaceAccount[];
  nextAt: number;
};

export const linkedKindFillState = (): LinkedKindFillState => ({
  queue: [],
  nextAt: 0,
});

const shared = linkedKindFillState();

/** One pass's step. One that fails is logged and leaves the pass its others. */
export async function slackLinkedKindFill(deps: {
  accounts: Pick<LinkedSurfaceAccountStore, "due">;
  kinds: Pick<SlackLinkedKinds, "ask">;
  logger: Pick<StructuredLogger, "warn">;
  state?: LinkedKindFillState;
  now?: () => number;
}): Promise<void> {
  const state = deps.state ?? shared;
  const at = (deps.now ?? Date.now)();
  if (at < state.nextAt) return;
  state.nextAt = at + LINKED_KIND_PAUSE_MS;
  try {
    if (state.queue.length === 0) {
      state.queue = await deps.accounts.due(READ_AT_ONCE);
    }
    const account = state.queue.shift();
    if (account === undefined) return;
    const answer = await deps.kinds.ask(account);
    if (answer === "unreadable") {
      state.queue = state.queue.filter(
        (one) =>
          one.workspaceId !== account.workspaceId ||
          one.teamId !== account.teamId,
      );
    }
    // Slack not answering, or a rate limit, keeps the pause.
    if (answer !== "unconfirmed" && state.queue.length > 0) {
      state.nextAt = at + LINKED_KIND_SPACING_MS;
    }
  } catch (error) {
    deps.logger.warn("Linked Slack accounts could not be checked", {
      error_name: error instanceof Error ? error.name : typeof error,
    });
  }
}
