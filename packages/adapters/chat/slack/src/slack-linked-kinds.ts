import { type SlackUserKind, slackUserKindOf } from "@werft-ai/contracts";
import {
  type LinkedSurfaceAccount,
  type LinkedSurfaceAccountStore,
  type LinkedSurfaceKindCheckable,
  linkedStandingOf,
  type SurfacePeopleKindStore,
} from "@werft-ai/platform";
import { isTokenRefused } from "./slack-channel-join.ts";
import {
  SlackApiError,
  type SlackBotApi,
  SlackRateLimitedError,
} from "./slack-config-api.ts";
import type { SlackInboxLogger } from "./slack-inbox.ts";

/** An account Slack could not tell of is not asked about again for this long. */
const ASK_FAILED_HOLD_MS = 30_000;

export type SlackLinkedKinds = LinkedSurfaceKindCheckable & {
  /**
   * Asks Slack what the account is to its team and keeps the answer; or why
   * it could not tell. The same account is asked about once at a time.
   */
  ask(
    account: LinkedSurfaceAccount,
  ): Promise<SlackUserKind | "unconfirmed" | "unreadable">;
  /** `kindOf` over the store of one read; what Slack is asked is shared. */
  forOneRead(
    accounts: Pick<LinkedSurfaceAccountStore, "accountsOf">,
  ): LinkedSurfaceKindCheckable;
};

/**
 * What a person's linked Slack accounts are to their teams: as the people
 * kinds have it, which Slack's events keep and the slack role's pass fills
 * ahead. Only an account they hold nothing of is asked about while the
 * person waits.
 */
export function createSlackLinkedKinds(deps: {
  accounts: Pick<LinkedSurfaceAccountStore, "accountsOf">;
  people: Pick<SurfacePeopleKindStore, "applyChange">;
  slack: Pick<SlackBotApi, "userInfo">;
  tokenOf(workspaceId: string, agentId: string): Promise<string | null>;
  logger: Pick<SlackInboxLogger, "warn">;
  /** A failure of Werft's own store, rethrown rather than read as unknown. */
  storageUnavailable?: (error: unknown) => boolean;
  now?: () => number;
}): SlackLinkedKinds {
  const now = deps.now ?? Date.now;
  type Answer = Awaited<ReturnType<SlackLinkedKinds["ask"]>>;
  const asking = new Map<string, Promise<Answer>>();
  const held = new Map<string, { until: number; answer: Answer }>();

  async function read(
    account: LinkedSurfaceAccount,
    hold: (answer: Answer, ms?: number) => Answer,
  ): Promise<Answer> {
    // Another agent's app may still be let in where one is refused.
    for (const { installationId, agentId } of account.installs) {
      const began = new Date(now());
      try {
        const token = await deps.tokenOf(account.workspaceId, agentId);
        if (token === null) continue;
        const user = await deps.slack.userInfo(token, account.slackUserId);
        const kind = slackUserKindOf(user, account.teamId);
        await deps.people.applyChange({
          installationId,
          slackUserId: account.slackUserId,
          kind,
          seenAt: began,
        });
        return kind;
      } catch (error) {
        if (deps.storageUnavailable?.(error)) throw error;
        deps.logger.warn("Linked Slack account not confirmed", {
          event: "slack.linked_kind.unconfirmed",
          workspace_id: account.workspaceId,
          agent_id: agentId,
          ...(error instanceof SlackApiError
            ? { slack_error: error.code }
            : { error_name: error instanceof Error ? error.name : "unknown" }),
        });
        if (isTokenRefused(error)) continue;
        return hold(
          "unconfirmed",
          error instanceof SlackRateLimitedError
            ? error.retryAfterSeconds * 1000
            : undefined,
        );
      }
    }
    return hold("unreadable");
  }

  function ask(account: LinkedSurfaceAccount): Promise<Answer> {
    const key = `${account.workspaceId}/${account.teamId}/${account.slackUserId}`;
    const failed = held.get(key);
    if (failed !== undefined && failed.until > now()) {
      return Promise.resolve(failed.answer);
    }
    held.delete(key);
    const running = asking.get(key);
    if (running !== undefined) return running;
    const run = read(account, (answer, ms = 0) => {
      held.set(key, {
        until: now() + Math.max(ms, ASK_FAILED_HOLD_MS),
        answer,
      });
      return answer;
    }).finally(() => asking.delete(key));
    asking.set(key, run);
    return run;
  }

  const kindsIn = (
    store: Pick<LinkedSurfaceAccountStore, "accountsOf">,
  ): LinkedSurfaceKindCheckable => ({
    async kindOf({ workspaceId, userId }) {
      const accounts = await store.accountsOf(workspaceId, userId);
      return linkedStandingOf(
        await Promise.all(
          accounts.map(async (account) => {
            if (!account.ask) return account.kind;
            const answer = await ask(account);
            return answer === "unconfirmed" || answer === "unreadable"
              ? (account.kind ?? answer)
              : answer;
          }),
        ),
      );
    },
  });
  return { ask, ...kindsIn(deps.accounts), forOneRead: kindsIn };
}
