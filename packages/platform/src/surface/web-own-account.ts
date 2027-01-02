import {
  type SessionId,
  type SessionOwnAccountWork,
  scopesForRole,
  type WorkspaceId,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  callerFor,
  consoleUserOf,
  ownAccountStep,
  requirePermitted,
  SessionServiceError,
} from "../access-control/index.ts";
import { RETRYABLE_SESSION_CODES } from "../conversations/index.ts";
import type { SessionService } from "../sessions/index.ts";
import { GIVE_UP_AFTER_MS, withEarlier } from "./own-account-work.ts";
import type {
  SessionOwnWork,
  WebAccountAskChosen,
  WebAccountAskDue,
  WebOwnAccountStore,
} from "./ports/web-own-account-store.ts";

/**
 * Asks the people whose turns on the web needed an account of their own, where
 * others read the session too, and does what they chose: the rules of
 * `ownAccountStep`, and a session of theirs alone, as in a channel's thread.
 * The question itself is shown in the session, from what is kept here.
 */
export function createWebOwnAccountPass(deps: {
  store: Omit<WebOwnAccountStore, "list">;
  sessions: Pick<SessionService, "createSession" | "appendMessage">;
  /** Their role in the workspace now; null for one who left it. */
  roleOf(userId: string, workspaceId: string): Promise<WorkspaceRole | null>;
  /** Has Slack asked again who shares the channel (`ThreadPostChannels`). */
  askSharing(
    workspaceId: string,
    agentId: string,
    channelId: string,
  ): Promise<unknown>;
  logger: { warn(message: string, fields?: Record<string, unknown>): void };
}) {
  const { store } = deps;

  async function ask(due: WebAccountAskDue): Promise<void> {
    await Promise.allSettled(
      due.channelIds.map((channelId) =>
        deps.askSharing(due.workspaceId, due.agentId, channelId),
      ),
    );
    const next = ownAccountStep({ ...due, ...(await store.standing(due)) });
    switch (next.step) {
      case "wait":
        return;
      case "drop":
        return store.drop(due.id);
      case "ask_to_connect":
        return store.opened(due.id, ["decline"]);
      case "ask_to_use":
        return store.opened(due.id, ["review", "decline"]);
      case "as_before":
        await store.asBefore(due.id, next.choice);
        return carryOut(due.id);
      case "tell_declined":
        return store.asBefore(due.id, "decline");
    }
  }

  async function start(ask: WebAccountAskChosen): Promise<void> {
    const role = await deps.roleOf(ask.requesterUserId, ask.workspaceId);
    if (
      role === null ||
      !ask.stands ||
      ask.words === null ||
      ask.releaseId === null ||
      ask.webSessionId === null
    ) {
      return store.done(ask.id);
    }
    const caller = callerFor(
      {
        kind: "user",
        id: ask.requesterUserId,
        workspace_id: ask.workspaceId,
        role,
        scopes: [...scopesForRole(role)],
      },
      { kind: "web" },
      crypto.randomUUID(),
      undefined,
      ask.webSessionId,
    );
    const idempotencyKey = `mcp_ask:${ask.id}`;
    const { text, earlier } = ask.words;
    const { message } = withEarlier(
      text,
      earlier.map((each) => ({ text: each })),
    );
    if (ask.attachedSessionId === null) {
      // The session, what it is of and the question's end are written together.
      await deps.sessions.createSession(caller, {
        idempotencyKey,
        body: { agent_release_id: ask.releaseId, message },
        titleFrom: text,
        shareScope: "private",
        accountAskId: ask.id,
      });
      return;
    }
    await store.attach(ask.id, ask.attachedSessionId);
    await deps.sessions.appendMessage(caller, ask.attachedSessionId, {
      idempotencyKey,
      body: { message, mode: "enqueue" },
    });
    await store.done(ask.id);
  }

  async function carryOut(id: string): Promise<void> {
    const ask = await store.chosen(id);
    if (ask === null) return;
    try {
      await start(ask);
    } catch (error) {
      const final =
        error instanceof SessionServiceError &&
        !RETRYABLE_SESSION_CODES.has(error.code);
      // Another try of the same question may have opened the session first.
      if ((await store.chosen(id)) === null) return;
      if (!final && ask.waitedMs < GIVE_UP_AFTER_MS) throw error;
      deps.logger.warn("Own-account work not started", {
        event: "web.own_account.not_started",
        ask_id: id,
        error: final ? error.code : "gave_up",
      });
      await store.done(id);
    }
  }

  return async function pass(by: {
    limit: number;
    deadline: number;
  }): Promise<{ asked: number; carriedOut: number }> {
    const each = async <T>(items: readonly T[], work: (item: T) => unknown) => {
      let done = 0;
      for (const item of items) {
        if (Date.now() >= by.deadline) break;
        try {
          await work(item);
          done += 1;
        } catch (error) {
          deps.logger.warn("Own-account step left for the next pass", {
            event: "web.own_account.retry",
            error: error instanceof Error ? error.name : "error",
          });
        }
      }
      return done;
    };
    await store.settlePosts();
    return {
      asked: await each(await store.due(by.limit), ask),
      carriedOut: await each(await store.undone(by.limit), carryOut),
    };
  };
}

/** What those who did not ask are told of it: never more than these two. */
const OTHERS_SEE = {
  ask: "waiting",
  connect: "waiting",
  working: "waiting",
  review: "waiting",
  posted: "posted",
  declined: "stopped",
  unposted: "stopped",
  stopped: "stopped",
} as const satisfies Record<SessionOwnWork["step"], string>;

const RANK = { stopped: 0, posted: 1, waiting: 2 };

/**
 * Work of a session that waits on a person's own account, for whoever reads
 * the session. What the question is of, which service it is and where the
 * answer waits are told to its person alone; the rest learn whom it waits for,
 * that it stopped, and what was posted.
 */
export function createSessionOwnAccountWorkService(deps: {
  authorization: AuthorizationPolicy;
  store: Pick<WebOwnAccountStore, "list">;
}) {
  return {
    async list(
      caller: Caller,
      sessionId: SessionId,
    ): Promise<SessionOwnAccountWork> {
      await requirePermitted(deps.authorization, caller, "session.read", {
        kind: "session",
        id: sessionId,
      });
      const { work, posts } = await deps.store.list(
        caller.ownerId as WorkspaceId,
        sessionId,
      );
      // A key, whoever made it, is nobody's to be asked by.
      const me = consoleUserOf(caller)?.id.toLowerCase() ?? null;
      const items: SessionOwnAccountWork["items"] = [];
      for (const one of work) {
        const item = {
          turn_id: String(one.turn),
          status: OTHERS_SEE[one.step],
          requester: {
            user_id: one.requester.userId,
            name: one.requester.name,
          },
        };
        if (one.requester.userId.toLowerCase() === me) {
          items.push({
            ...item,
            yours: {
              ask_id: one.askId,
              step: one.step,
              server_name: one.serverName,
              session_id: one.ownSessionId,
              ...(one.heldBackFor !== null && {
                held_back_for: one.heldBackFor,
              }),
              ...(one.postsToSlack !== null && {
                posts_to_slack: one.postsToSlack,
              }),
            },
          });
          continue;
        }
        // One line a turn, which does not tell how many services it needs.
        const told = items.find(
          (other) =>
            other.turn_id === item.turn_id &&
            other.requester.user_id === item.requester.user_id,
        );
        if (told === undefined) items.push({ ...item, yours: null });
        else if (RANK[item.status] > RANK[told.status]) {
          told.status = item.status;
        }
      }
      return {
        items,
        posts: posts.map((post) => ({
          id: post.id,
          turn_id: String(post.turn),
          requester: {
            user_id: post.requester.userId,
            name: post.requester.name,
          },
          text: post.text,
          server_names: post.servers,
          posted_at: post.at.toISOString(),
        })),
      };
    },
  };
}
export type SessionOwnAccountWorkService = ReturnType<
  typeof createSessionOwnAccountWorkService
>;
