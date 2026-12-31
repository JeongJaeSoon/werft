import {
  CHANNEL_HERE,
  type ChannelReadMethod,
  type ConversationChannelRead,
  type ConversationReadToolRefusal,
  type ConversationTurnId,
  type UserLocale,
} from "@werft-ai/contracts";
import { resolvedTimeZone, zonedTimeText } from "../routines/index.ts";
import type {
  ChannelReadGate,
  ChannelReadGateRefusal,
} from "./channel-read-gate.ts";
import { cutPost } from "./context-assembler.ts";
import { fittedReadResult, writtenPost } from "./conversation-read-tools.ts";
import type {
  ChannelPostReader,
  FoundChannelPost,
} from "./ports/channel-post-reader.ts";
import type {
  ChannelReadStore,
  TurnChannelRead,
} from "./ports/channel-read-store.ts";
import type {
  ConversationReadToolStore,
  ConversationThreadMessage,
  ConversationToolTurn,
  PostPlace,
} from "./ports/conversation-read-tool-store.ts";
import { placeSource, type SourcePlace } from "./source-sets.ts";

const DAY_MS = 86_400_000;

// A channel's id, bare or in the link a post carries it in.
const CHANNEL_ID = /^(?:<#)?([CG][A-Z0-9]{2,40})(?:\|[^>]*)?>?$/;

// A post's ts is the moment it was written, in seconds.
const timeOf = (ts: string) => new Date(Number(ts) * 1000);
const tsOf = (at: Date) => (at.getTime() / 1000).toFixed(6);

/** Said in place of an answer that kept copying a post a search found. */
const SEARCH_COPIED: Record<UserLocale, string> = {
  ko: "찾은 글을 그대로 옮기지 않고는 답을 쓰지 못했습니다. 원래 글은 Slack 검색에서 봐 주세요.",
  en: "I could not write an answer without copying the posts I found. Please look the original posts up with Slack search.",
  ja: "見つけた投稿をそのまま写さずに回答を書くことができませんでした。元の投稿はSlackの検索でご確認ください。",
};

type ChannelReadOutcome =
  | { outcome: "read"; text: string }
  | {
      outcome: "refused";
      reason:
        | ConversationReadToolRefusal
        | Exclude<ChannelReadGateRefusal, "external_shared">;
    }
  | { outcome: "not_holder" };

/**
 * A turn's reads of its chat's other channels. Each is judged by the gate
 * before a post is asked for, and kept with the turn, its posts among the
 * turn's sources, before the model sees one: a post deleted later takes the
 * answer with it. What a post said is handed on and kept nowhere.
 */
export function createChannelReads(deps: {
  gate: Pick<ChannelReadGate, "judge" | "searchRefusal" | "foundRefusal">;
  store: Pick<
    ChannelReadStore,
    "record" | "historyOf" | "searchOf" | "teamOf" | "localeOf"
  >;
  /** Opens the sealed pass a turn may search with; null when it cannot. */
  openPass(agentId: string, sealed: string): Promise<string | null>;
  turns: Pick<
    ConversationReadToolStore,
    "addDirectSources" | "keepUpdatesTold" | "withheldAmong"
  >;
  posts: ChannelPostReader;
  /** The zone the turn was told its "today" in; null for UTC. */
  timeZoneOf(turnId: ConversationTurnId): Promise<string | null>;
  now?: () => Date;
}) {
  const now = deps.now ?? (() => new Date());

  async function refuse(
    turn: ConversationToolTurn,
    reason: ChannelReadGateRefusal,
    channel: TurnChannelRead["channel"],
    method: ChannelReadMethod = "history",
  ): Promise<ChannelReadOutcome> {
    const kept = await deps.store.record(turn.turnId, {
      channel,
      method,
      since: null,
      until: null,
      posts: 0,
      refused: reason,
    });
    return kept === "turn_ended"
      ? { outcome: "not_holder" }
      : {
          outcome: "refused",
          reason:
            reason === "external_shared" ? "external_shared_channel" : reason,
        };
  }

  const channelIdOf = async (
    {
      workspaceId,
      agentId,
      place,
    }: Pick<ConversationToolTurn, "workspaceId" | "agentId"> &
      Partial<Pick<ConversationToolTurn, "place">>,
    channel: string,
  ) => {
    if (channel.replace(/^#/, "").toLowerCase() === CHANNEL_HERE) {
      return place?.kind === "channel" ? place.channelId : null;
    }
    return (
      CHANNEL_ID.exec(channel)?.[1] ??
      deps.posts.channelIdOf({ workspaceId, agentId, name: channel })
    );
  };

  /** The posts no one deleted or hid, each by the place it is at. */
  async function standing<T extends { ts: string }>(
    turn: ConversationToolTurn,
    posts: readonly T[],
    placeOf: (post: T) => PostPlace,
  ): Promise<T[]> {
    const keyOf = ({ channelId, ts }: SourcePlace) => `${channelId}/${ts}`;
    const places = posts.map(placeOf);
    const withheld = new Set(
      (await deps.turns.withheldAmong(turn.workspaceId, places)).map(keyOf),
    );
    return posts.filter((post) => !withheld.has(keyOf(placeOf(post))));
  }

  const shownPost = ({ ts, author, text }: ConversationThreadMessage) => ({
    ts,
    author: author.kind === "person" ? author.slackUserId : "bot",
    text: cutPost(text),
  });

  /**
   * Posts of the public channels, those the agent is not in too. What a
   * search says of a channel is not taken for what the channel is: each is
   * judged by the gate, and one named by the caller is the only one kept.
   */
  async function search(
    turn: ConversationToolTurn,
    args: Extract<ConversationChannelRead, { tool: "search_channels" }>["args"],
  ): Promise<ChannelReadOutcome> {
    const { workspaceId, agentId } = turn;
    const no = (reason: ChannelReadGateRefusal) =>
      refuse(turn, reason, null, "search");
    const may = await deps.store.searchOf(turn);
    if (!may.on) return no("search_off");
    // Slack said to wait: the turn goes on with what it has.
    if (may.rateLimited) return no("search_rate_limited");
    const refusal = await deps.gate.searchRefusal(turn);
    if (refusal !== null) return no(refusal);
    const pass =
      may.pass === null ? null : await deps.openPass(agentId, may.pass);
    const teamId = await deps.store.teamOf(turn);
    if (pass === null || teamId === null) return no("search_call_again");
    let only: string | null = null;
    if (args.channel !== undefined) {
      only = await channelIdOf(turn, args.channel);
      if (only === "unavailable") return no("unavailable");
      const refusal = await deps.gate.foundRefusal(turn, only);
      if (refusal !== null) return no(refusal);
    }
    const found = await deps.posts.search({
      workspaceId,
      agentId,
      teamId,
      pass,
      query: args.query,
      channelId: only,
    });
    if (found.outcome !== "found") {
      return no(
        (
          {
            off: "search_off",
            expired: "search_call_again",
            rate_limited: "search_rate_limited",
            unavailable: "unavailable",
          } as const
        )[found.outcome],
      );
    }
    const named = found.posts.filter(
      ({ channel }) => only === null || channel.id === only,
    );
    const open = new Set<string>();
    await Promise.all(
      [...new Set(named.map(({ channel }) => channel.id))].map(async (id) => {
        if ((await deps.gate.foundRefusal(turn, id)) === null) open.add(id);
      }),
    );
    const placeOf = (post: FoundChannelPost) => ({
      teamId,
      channelId: post.channel.id,
      ts: post.ts,
      threadTs: post.threadTs,
    });
    const posts = await standing(
      turn,
      named.filter(({ channel }) => open.has(channel.id)),
      placeOf,
    );
    const zone =
      resolvedTimeZone((await deps.timeZoneOf(turn.turnId)) ?? "") ?? "UTC";
    const text = fittedReadResult(
      { read: "search", days_in: zone },
      "posts",
      posts.map((post) => {
        const { ts, ...said } = shownPost(post);
        const day = zonedTimeText(timeOf(ts), zone).slice(0, 10);
        return { channel: post.channel, day, ...said };
      }),
      // The nearest are first.
      (items) => items.pop(),
    );
    const kept = posts.slice(
      0,
      (JSON.parse(text) as { posts: unknown[] }).posts.length,
    );
    // Slack lets nothing its search gave be stored, so where a post is does
    // not join the turn's sources: a later delete of it is not followed. Nor is
    // who wrote it: that the turn searched says it was someone inside
    // (`unnamedInsideAuthor`), as no other's post comes this far. Of the
    // agent's own, only what Werft has of its work is kept.
    if (
      kept.length > 0 &&
      !(await deps.turns.keepUpdatesTold(turn.turnId, {
        posts: kept.map(placeOf),
      }))
    ) {
      return { outcome: "not_holder" };
    }
    for (const id of new Set(kept.map(({ channel }) => channel.id))) {
      const ofIt = kept.filter(({ channel }) => channel.id === id);
      const recorded = await deps.store.record(turn.turnId, {
        channel: { teamId, id, name: ofIt[0]?.channel.name ?? null },
        method: "search",
        since: null,
        until: null,
        posts: ofIt.length,
        refused: null,
      });
      if (recorded === "turn_ended") return { outcome: "not_holder" };
    }
    return { outcome: "read", text };
  }

  return {
    /** The channel a person names, by its name, id or link; null for none. */
    channelIdOf,

    localeOf: (turnId: ConversationTurnId) => deps.store.localeOf(turnId),

    searchCopied: async (turnId: ConversationTurnId) =>
      SEARCH_COPIED[await deps.store.localeOf(turnId)],

    async call(
      turn: ConversationToolTurn,
      read: ConversationChannelRead,
    ): Promise<ChannelReadOutcome> {
      if (read.tool === "search_channels") return search(turn, read.args);
      const { args } = read;
      const { workspaceId, agentId } = turn;
      // A report's turn reads its one channel, whatever it named.
      const channelId =
        turn.channelReport?.channelId ??
        (await channelIdOf(turn, args.channel));
      if (channelId === "unavailable") return refuse(turn, "unavailable", null);
      const judged = await deps.gate.judge(turn, channelId);
      if (judged.outcome === "refused") {
        const { reason, channel } = judged;
        return refuse(
          turn,
          reason,
          channel && {
            teamId: channel.teamId,
            id: channel.channelId,
            name: null,
          },
        );
      }
      const { teamId } = judged.channel;
      const place = { teamId, id: judged.channel.channelId };
      const settings = await deps.store.historyOf(workspaceId);
      const until = args.before === undefined ? now() : timeOf(args.before);
      const since =
        turn.channelReport?.since ??
        new Date(until.getTime() - (args.days ?? settings.days) * DAY_MS);
      const page = await deps.posts.posts({
        workspaceId,
        agentId,
        teamId,
        channelId: place.id,
        after: tsOf(since),
        before: args.before ?? tsOf(until),
        size: settings.posts,
      });
      if (page.outcome === "unavailable") {
        return refuse(turn, "unavailable", { ...place, name: null });
      }
      const sourceOf = (ts: string) => ({ teamId, channelId: place.id, ts });
      const found = await standing(turn, page.posts, (post) => ({
        ...sourceOf(post.ts),
        threadTs: post.threadTs,
      }));
      const zone = await deps.timeZoneOf(turn.turnId);
      let posts = found.map((post) => ({
        ...shownPost(post),
        at: zonedTimeText(timeOf(post.ts), zone),
      }));
      let { earlierBefore } = page;
      let text: string;
      // Until what is said of the oldest post is said of the oldest kept.
      for (;;) {
        text = fittedReadResult(
          {
            read: "channel",
            channel: { id: place.id, name: page.name },
            since: zonedTimeText(since, zone),
            until: zonedTimeText(until, zone),
            count: posts.length,
            ...(page.withheld === 0 ? {} : { withheld: page.withheld }),
            ...(earlierBefore === null
              ? {}
              : { earlier_before: earlierBefore }),
          },
          "posts",
          posts,
          (items) => items.shift(),
        );
        const kept = (JSON.parse(text) as { posts: typeof posts }).posts;
        if (kept.length === posts.length) break;
        posts = kept;
        earlierBefore = kept[0]?.ts ?? null;
      }
      // Past what the set holds, the channel's own deletes tell: see
      // lockedTurnReadDeleted.
      const kept = new Set(posts.map(({ ts }) => ts));
      const written = found.flatMap((post) =>
        kept.has(post.ts) ? [writtenPost(sourceOf(post.ts), post)] : [],
      );
      const held = await deps.turns.addDirectSources(
        turn.turnId,
        written.map((post) => placeSource(post.place)),
        written,
      );
      if (!held) return { outcome: "not_holder" };
      const recorded = await deps.store.record(turn.turnId, {
        channel: { ...place, name: page.name },
        method: "history",
        since: earlierBefore === null ? since : timeOf(earlierBefore),
        until,
        posts: posts.length,
        refused: null,
      });
      return recorded === "turn_ended"
        ? { outcome: "not_holder" }
        : { outcome: "read", text };
    },
  };
}
export type ChannelReads = ReturnType<typeof createChannelReads>;
