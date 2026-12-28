import type {
  SecretStore,
  SessionStartChannels,
  SurfaceAppLookup,
} from "@werft-ai/platform";
import { agentSlackBotToken } from "./slack-bot-token.ts";
import { SlackApiError, type SlackBotDirectory } from "./slack-config-api.ts";
import type { SlackInboxLogger } from "./slack-inbox.ts";

/** How long a name is kept before it is read again behind the answer. */
export const SLACK_BOT_NAME_TTL_MS = 3_600_000;
/** How long a failed read is kept, so a page does not ask Slack each time. */
export const SLACK_BOT_NAME_RETRY_MS = 60_000;
/** The longest a page waits for a name not read yet. */
export const SLACK_BOT_NAME_WAIT_MS = 500;

// Names held at once; past it the oldest goes first.
const NAMES_KEPT_MAX = 5_000;

/**
 * The names of the Slack bots that sent an instruction, and of the accounts a
 * text mentions, from `users.info`
 * with the agent's own bot token (`users:read`, which the app already has).
 * A page never fails on one and waits `waitMs` at most: a name that is late
 * or unreadable is null, and one that came late is there for the next read.
 * No name is written to a log.
 */
export function createSlackBotNames(deps: {
  apps: Pick<SurfaceAppLookup, "findForAgent">;
  secrets: Pick<SecretStore, "get">;
  slack: Pick<SlackBotDirectory, "findBot" | "accountName">;
  logger: Pick<SlackInboxLogger, "warn">;
  now?: () => number;
  waitMs?: number;
}): Required<Pick<SessionStartChannels, "botName" | "personName">> {
  return {
    botName: keptNames(
      deps,
      async (token, id) => (await deps.slack.findBot(token, id))?.name || null,
    ),
    personName: keptNames(
      deps,
      async (token, id) => (await deps.slack.accountName?.(token, id)) || null,
    ),
  };
}

function keptNames(
  deps: Parameters<typeof createSlackBotNames>[0],
  nameOf: (token: string, userId: string) => Promise<string | null>,
): SessionStartChannels["botName"] {
  const now = deps.now ?? Date.now;
  const waitMs = deps.waitMs ?? SLACK_BOT_NAME_WAIT_MS;
  const kept = new Map<string, { until: number; name: string | null }>();
  const reading = new Map<string, Promise<string | null>>();

  async function read(
    workspaceId: string,
    agentId: string,
    userId: string,
  ): Promise<string | null> {
    try {
      const token = await agentSlackBotToken(deps, workspaceId, agentId);
      if (token === null) return null;
      return await nameOf(token, userId);
    } catch (error) {
      deps.logger.warn("Slack bot name not read; shown without it", {
        event: "slack.bot_name.unread",
        workspace_id: workspaceId,
        agent_id: agentId,
        slack_user_id: userId,
        ...(error instanceof SlackApiError ? { slack_error: error.code } : {}),
      });
      return null;
    }
  }

  function refresh(
    key: string,
    question: { workspaceId: string; agentId: string; userId: string },
  ): Promise<string | null> {
    const running = reading.get(key);
    if (running !== undefined) return running;
    const started = read(
      question.workspaceId,
      question.agentId,
      question.userId,
    ).then((fresh) => {
      // A failed read does not take away a name read before.
      const name = fresh ?? kept.get(key)?.name ?? null;
      kept.delete(key);
      kept.set(key, {
        until:
          now() +
          (fresh === null ? SLACK_BOT_NAME_RETRY_MS : SLACK_BOT_NAME_TTL_MS),
        name,
      });
      if (kept.size > NAMES_KEPT_MAX) {
        const oldest = kept.keys().next().value;
        if (oldest !== undefined) kept.delete(oldest);
      }
      reading.delete(key);
      return name;
    });
    reading.set(key, started);
    return started;
  }

  return async (question) => {
    const key = `${question.workspaceId}/${question.agentId}/${question.userId}`;
    const hit = kept.get(key);
    if (hit !== undefined && now() < hit.until) return hit.name;
    const fresh = refresh(key, question);
    if (hit?.name) return hit.name;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), waitMs);
    });
    try {
      return await Promise.race([fresh, late]);
    } finally {
      clearTimeout(timer);
    }
  };
}
