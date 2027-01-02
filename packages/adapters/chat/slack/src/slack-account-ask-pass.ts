import {
  DEFAULT_USER_LOCALE,
  isChannelThread,
  type SlackNoticeName,
  type SlackSaid,
  slackAccountSaid,
  type UserLocale,
} from "@werft-ai/contracts";
import {
  type AccountAskDue,
  type AccountAskPassStore,
  type AnswerMembership,
  type AttachedTurnUnposted,
  type ChannelSharingReadable,
  OPEN_RECHECKED,
  ownAccountStep,
  type SurfaceOutboxWriter,
  surfaceDmRow,
} from "@werft-ai/platform";
import {
  type McpAskCardKind,
  mcpAskOffered,
  slackAccountDeclined,
  slackMcpAskCard,
} from "./slack-account-ask.ts";
import type { SlackInboxLogger } from "./slack-inbox.ts";
import { sessionUrl } from "./slack-outbox-render.ts";
import { escapeMrkdwn } from "./slack-prompts.ts";
import { slackWerftSaid } from "./slack-werft-said.ts";

type Said = SlackSaid & { blocks?: unknown[] };

/** One of Werft's own lines, with the mentions and links written in it. */
const lineOf = (tells: SlackNoticeName, text: string): Said => ({
  tells,
  text,
  blocks: slackWerftSaid(tells, text) ?? [],
});

/** What the person is told of where their work came to. */
const TOLD = {
  checking: "account.checking",
  not_in_channel: "account.notInChannel",
  not_checked: "account.notChecked",
  unconfirmed: "account.postUnconfirmed",
  post_failed: "account.postFailedToMe",
  unshown: "account.unshown",
  outsiders: "account.outsiders",
  disconnected: "account.disconnected",
  failed: "account.failedToMe",
  halted: "account.halted",
  silent: "account.silent",
} as const satisfies Record<AttachedTurnUnposted["stand"], SlackNoticeName>;

/**
 * Those of a private channel they may not be in, by direct message: Slack
 * shows them nothing in a channel they left.
 */
const BY_DM: ReadonlySet<AttachedTurnUnposted["stand"]> = new Set([
  "checking",
  "not_in_channel",
  "not_checked",
]);

/**
 * Asks the people whose turns in a channel's thread needed an account of
 * their own, each alone, once the turn's answer is in the thread; and does
 * what they chose where the press that chose it could not. One who chose
 * here before is not asked again: a server they said to use goes on in their
 * own session, a declined one gets a line that says so. So does one whose own
 * session ended the work with nothing posted, or whose post did not get to the
 * thread. A question that may be answered no more is closed.
 */
export function createSlackAccountAskPass(deps: {
  store: Pick<
    AccountAskPassStore,
    | "unposted"
    | "due"
    | "open"
    | "standing"
    | "opened"
    | "asBefore"
    | "drop"
    | "close"
    | "undone"
  >;
  sharing: ChannelSharingReadable;
  /** Whether the person is in the channel they are asked in, as Slack last said. */
  membership(ask: AccountAskDue): Promise<AnswerMembership>;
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
    key: "mcp_ask" | "mcp_ask_connected" | "mcp_ask_still" | "mcp_ask_not_here",
    said: Said,
  ) => ({
    ...alone(due, said),
    sessionLinkId: due.sessionLinkId,
    dedupeKey: `${key}:${due.id}`,
    sources: due.sources,
    sourcesTurn: due.turn,
  });

  const connectUrl = (serverName: string) =>
    deps.connectUrl === ""
      ? undefined
      : `${deps.connectUrl}?server=${encodeURIComponent(serverName)}`;

  async function tellUnposted(turn: AttachedTurnUnposted): Promise<void> {
    const { stand, serverName } = turn;
    const locale = turn.locale ?? DEFAULT_USER_LOCALE;
    const url =
      stand === "disconnected"
        ? connectUrl(serverName ?? "")
        : sessionUrl(deps.consoleOrigin, turn.sessionId);
    const { tells, text } = slackAccountSaid(locale, TOLD[stand], {
      inChannel: isChannelThread(turn.threadTs),
      server: escapeMrkdwn(serverName ?? ""),
      ...(url !== undefined && { url }),
    });
    const row = alone(turn, lineOf(tells, text));
    await deps.outbox.enqueue({
      ...row,
      body: { ...row.body, ...(BY_DM.has(stand) && { by_dm: true }) },
      sessionLinkId: null,
      dedupeKey: turn.dedupeKey,
    });
  }

  const standingOf = async (due: AccountAskDue) => {
    // What Slack says is kept where the standing is read from; an answer
    // that does not come leaves what is kept.
    await Promise.allSettled([
      deps.sharing.sharingOf(due.workspaceId, due.agentId, due.channelId),
    ]);
    return store.standing(due);
  };

  /** They cannot be asked where they are: outsiders read it, or may. */
  const tellNotHere = (due: AccountAskDue) => {
    const { tells, text } = slackAccountSaid(
      due.locale ?? DEFAULT_USER_LOCALE,
      "account.notHere",
      {},
    );
    return deps.outbox.enqueue(
      toRequester(due, "mcp_ask_not_here", lineOf(tells, text)),
    );
  };

  /** Closes a question that could not be asked now, where that is known. */
  async function recheck(due: AccountAskDue): Promise<void> {
    const { askable, place } = await standingOf(due);
    const left = (await deps.membership(due)) === "not_member";
    if (askable && place !== "external" && !left) return;
    if (askable && !left) await tellNotHere(due);
    await store.close(due.id);
  }

  async function ask(due: AccountAskDue): Promise<void> {
    const standing = await standingOf(due);
    const next = ownAccountStep({ ...due, ...standing });
    const locale = due.locale ?? DEFAULT_USER_LOCALE;
    switch (next.step) {
      case "wait":
        return;
      case "drop":
        if (standing.askable) await tellNotHere(due);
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
        const { tells, text } = slackAccountDeclined(locale, due);
        await deps.outbox.enqueue(
          toRequester(due, "mcp_ask_still", lineOf(tells, text)),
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
      connectUrl: connectUrl(due.serverName),
    });
    // The card first: one queued twice is one, and a question open with no
    // card would never be answered.
    const tells = kind === "connect" ? "account.connect" : "account.ask";
    const key = due.connectedSince ? "mcp_ask_connected" : "mcp_ask";
    const row = toRequester(due, key, { tells, ...card });
    // Once its day is over no question follows the account.
    const { text: over } = slackAccountSaid(
      locale,
      "account.connectLapsed",
      {},
    );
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
    await each(
      await store.open(OPEN_RECHECKED),
      ({ id }) => id,
      by.deadline,
      recheck,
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
