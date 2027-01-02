import {
  DEFAULT_USER_LOCALE,
  isChannelThread,
  type SlackNoticeName,
  type SlackSaid,
  slackLineText,
  slackMcpRefusalSaid,
  slackOwnAccountText,
  type UserLocale,
} from "@werft-ai/contracts";
import {
  type AccountAskDue,
  type AccountAskPassStore,
  type AttachedTurnUnposted,
  type ChannelSharingReadable,
  ownAccountStep,
  type SurfaceOutboxWriter,
  surfaceDmRow,
} from "@werft-ai/platform";
import {
  type McpAskCardKind,
  mcpAskOffered,
  slackMcpAskCard,
} from "./slack-account-ask.ts";
import type { SlackInboxLogger } from "./slack-inbox.ts";
import { sessionUrl } from "./slack-outbox-render.ts";
import { escapeMrkdwn, mention } from "./slack-prompts.ts";
import { slackWerftSaid } from "./slack-werft-said.ts";

type Said = SlackSaid & { blocks?: unknown[] };

/** One of Werft's own lines, with the mentions and links written in it. */
const lineOf = (tells: SlackNoticeName, text: string): Said => ({
  tells,
  text,
  blocks: slackWerftSaid(tells, text) ?? [],
});

/** What is said of a post held for its person's place in a private channel. */
const PLACE_LINES: {
  [End in NonNullable<AttachedTurnUnposted["post"]>["end"]]?: {
    tells: "account.checking" | "account.notInChannel" | "account.notChecked";
    key: string;
  };
} = {
  checking: { tells: "account.checking", key: "thread_post_checking" },
  not_in_channel: { tells: "account.notInChannel", key: "thread_post_end" },
  not_checked: { tells: "account.notChecked", key: "thread_post_end" },
};

/**
 * Asks the people whose turns in a channel's thread needed an account of
 * their own, each alone, once the turn's answer is in the thread; and does
 * what they chose where the press that chose it could not. One who chose
 * here before is not asked again: a server they said to use goes on in their
 * own session, a declined one gets a line that says so. So does one whose own
 * session ended a turn with nothing posted, or whose post did not get to the
 * thread.
 */
export function createSlackAccountAskPass(deps: {
  store: Pick<
    AccountAskPassStore,
    "unposted" | "due" | "standing" | "opened" | "asBefore" | "drop" | "undone"
  >;
  sharing: ChannelSharingReadable;
  outbox: Pick<SurfaceOutboxWriter, "enqueue">;
  carryOut(askId: string): Promise<void>;
  /** Where a person connects a server; empty for an install with no address. */
  connectUrl: string;
  /** The console's address; null for an install with none. */
  consoleOrigin: string | null;
  logger: Pick<SlackInboxLogger, "warn">;
}) {
  const { store } = deps;

  const alone = (to: AccountAskDue | AttachedTurnUnposted, said: Said) => ({
    workspaceId: to.workspaceId,
    agentId: to.agentId,
    appId: to.slackAppId,
    installationId: to.installationId,
    // For one person: never posted to the thread when Slack will not show it.
    kind: "notice" as const,
    surfaceUserId: to.requesterSlackUserId,
    channelId: to.channelId,
    threadTs: to.threadTs,
    sessionId: to.sessionId,
    body: { ...said, locale: to.locale ?? DEFAULT_USER_LOCALE },
  });
  const toRequester = (
    due: AccountAskDue,
    key: "mcp_ask" | "mcp_ask_connected" | "mcp_ask_still",
    said: Said,
  ) => ({
    ...alone(due, said),
    sessionLinkId: due.sessionLinkId,
    dedupeKey: `${key}:${due.id}`,
    sources: due.sources,
    sourcesTurn: due.turn,
  });

  async function tellUnposted(turn: AttachedTurnUnposted): Promise<void> {
    const web = sessionUrl(deps.consoleOrigin, turn.sessionId);
    const locale = turn.locale ?? DEFAULT_USER_LOCALE;
    const held = turn.post && PLACE_LINES[turn.post.end];
    if (turn.post && held) {
      // By direct message: Slack shows them nothing in a channel they left.
      const row = alone(turn, {
        tells: held.tells,
        text: slackLineText(locale, held.tells, {}),
      });
      await deps.outbox.enqueue({
        ...row,
        body: {
          ...row.body,
          by_dm: true,
          ...(web !== undefined && { link_url: web }),
        },
        sessionLinkId: null,
        dedupeKey: `${held.key}:${turn.post.id}`,
      });
      return;
    }
    const [tells, word] =
      turn.post === undefined
        ? (["account.silent", "silent"] as const)
        : turn.post.end === "unreviewed"
          ? (["account.changed", "changed"] as const)
          : (["account.dropped", "notSent"] as const);
    const said =
      turn.post?.end === "unconfirmed"
        ? lineOf(
            "answer.unconfirmed",
            slackLineText(locale, "answer.unconfirmed", {}),
          )
        : lineOf(
            tells,
            slackOwnAccountText(
              locale,
              word,
              web === undefined ? {} : { web },
              isChannelThread(turn.threadTs),
            ),
          );
    await deps.outbox.enqueue({
      ...alone(turn, said),
      sessionLinkId: null,
      dedupeKey:
        turn.post === undefined
          ? `thread_post_none:${turn.sessionId}:${turn.turn}`
          : `thread_post_end:${turn.post.id}`,
    });
  }

  async function ask(due: AccountAskDue): Promise<void> {
    // What Slack says is kept where the standing is read from; an answer
    // that does not come leaves what is kept.
    await Promise.allSettled([
      deps.sharing.sharingOf(due.workspaceId, due.agentId, due.channelId),
    ]);
    const next = ownAccountStep({ ...due, ...(await store.standing(due)) });
    const locale = due.locale ?? DEFAULT_USER_LOCALE;
    switch (next.step) {
      case "wait":
        return;
      case "drop":
        return store.drop(due.id);
      case "ask_to_connect":
        return show(due, locale, "connect");
      case "ask_to_use":
        return show(due, locale, "open");
      case "as_before":
        if (await store.asBefore(due.id, next.choice)) {
          await deps.carryOut(due.id);
        }
        return;
      case "tell_declined": {
        const text = slackOwnAccountText(
          locale,
          "still",
          {
            name: mention(due.requesterSlackUserId),
            server: escapeMrkdwn(due.serverName),
          },
          isChannelThread(due.threadTs),
        );
        await deps.outbox.enqueue(
          toRequester(due, "mcp_ask_still", lineOf("account.declined", text)),
        );
        return store.drop(due.id);
      }
    }
  }

  async function show(
    due: AccountAskDue,
    locale: UserLocale,
    kind: McpAskCardKind,
  ): Promise<void> {
    const card = slackMcpAskCard({
      locale,
      askId: due.id,
      requesterSlackUserId: due.requesterSlackUserId,
      serverName: due.serverName,
      threadTs: due.threadTs,
      kind,
      asked: due.asked,
      movedOn: due.movedOn,
      ...(deps.connectUrl === ""
        ? {}
        : {
            connectUrl: `${deps.connectUrl}?server=${encodeURIComponent(due.serverName)}`,
          }),
    });
    // The card first: one queued twice is one, and a question open with no
    // card would never be answered.
    const tells = kind === "connect" ? "account.connect" : "account.ask";
    const key = due.connectedSince ? "mcp_ask_connected" : "mcp_ask";
    const row = toRequester(due, key, { tells, ...card });
    // Once its day is over no question follows the account.
    const { text: over } = slackMcpRefusalSaid(locale, {
      reason: "not_connected",
      server: due.serverName,
    });
    await deps.outbox.enqueue(row);
    await deps.outbox.enqueue(
      surfaceDmRow(
        kind === "connect" ? { ...row, body: { ...row.body, over } } : row,
        true,
      ),
    );
    await store.opened(due.id, mcpAskOffered(kind));
  }

  const each = async <T>(
    items: readonly T[],
    idOf: (item: T) => string,
    deadline: number,
    work: (item: T) => Promise<void>,
  ): Promise<number> => {
    let done = 0;
    for (const item of items) {
      if (Date.now() >= deadline) break;
      try {
        await work(item);
        done += 1;
      } catch (error) {
        deps.logger.warn("Own-account step left for the next pass", {
          event: "slack.own_account.retry",
          id: idOf(item),
          error: error instanceof Error ? error.name : "error",
        });
      }
    }
    return done;
  };

  return async function pass(by: {
    limit: number;
    deadline: number;
  }): Promise<{ asked: number; carriedOut: number; toldUnposted: number }> {
    const toldUnposted = await each(
      await store.unposted(by.limit),
      ({ sessionId }) => sessionId,
      by.deadline,
      tellUnposted,
    );
    const due = await store.due(by.limit);
    const asked = await each(due, ({ id }) => id, by.deadline, ask);
    const undone = await store.undone(by.limit);
    const carriedOut = await each(
      undone,
      (id) => id,
      by.deadline,
      deps.carryOut,
    );
    return { asked, carriedOut, toldUnposted };
  };
}
