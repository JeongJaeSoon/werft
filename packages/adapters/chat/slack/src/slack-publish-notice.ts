import type { UserLocale } from "@werft-ai/contracts";
import {
  type PublishDmStore,
  type PublishDmTarget,
  type PublishNoticeStore,
  type PublishNoticeTarget,
  publishDmKey,
  publishNoticeKey,
  type SurfaceChannelLifecycle,
  type SurfaceOutboxEntry,
  type SurfaceOutboxWriter,
} from "@werft-ai/platform";
import type {
  ChannelGuests,
  SlackGuestQuestion,
} from "./slack-channel-guests.ts";
import { joinSlackChannel } from "./slack-channel-join.ts";
import type { SlackBotApi } from "./slack-config-api.ts";
import type { SlackInboxLogger } from "./slack-inbox.ts";
import { escapeMrkdwn, plain } from "./slack-prompts.ts";

// Product copy: the card that tells a team's channel one of its agents is
// published. No sentence is made of a name and a particle, so no language
// has to know how its words end. `listens` says what the channel
// introduction does in a channel the agent is invited to: it only listens for
// the first day, then offers help (kept in step with the shadow day).
type Copy = {
  title: (name: string) => string;
  dmTitle: (name: string) => string;
  publisher: string;
  team: string;
  howTitle: string;
  how: (name: string, emoji: boolean) => string;
  copyTitle: string;
  copyText: (name: string, summary: string | null) => string;
};

const COPY: Readonly<Record<UserLocale, Copy>> = {
  ko: {
    title: (name) => `새 에이전트가 게시됐습니다: ${name}`,
    dmTitle: (name) => `게시를 마쳤습니다: ${name}`,
    publisher: "게시한 사람",
    team: "담당 팀",
    howTitle: "부르는 법",
    how: (name, emoji) =>
      `채널에서 멘션하${emoji ? `거나(@${name}) 글에 🤖를 붙이면` : `면(@${name})`} 스레드에서 답해요. 개인 대화가 켜져 있으면 앱을 열어 DM으로도 쓸 수 있어요. 처음 앱을 열면 홈 탭에 안내가 보여요.`,
    copyTitle: "공지에 붙일 소개 문안 (코드 블록의 복사 단추로 복사하세요)",
    copyText: (name, summary) =>
      `${name} 에이전트가 게시됐습니다.${summary === null ? "" : ` ${summary}`}\n쓰려면 채널에서 @${name} 멘션하세요. 초대된 채널에서는 처음 하루 동안 대화를 듣기만 하고, 그 뒤 도울 만한 때 제안합니다.`,
  },
  en: {
    title: (name) => `A new agent is published: ${name}`,
    dmTitle: (name) => `Your agent is published: ${name}`,
    publisher: "Published by",
    team: "Responsible team",
    howTitle: "How to reach it",
    how: (name, emoji) =>
      `Mention it in a channel (@${name})${emoji ? " or put 🤖 on a message" : ""} and it answers in a thread. With direct messages on, open the app and message it there too. The first time you open the app, its Home tab shows an introduction.`,
    copyTitle:
      "Introduction to paste into an announcement (use the code block's copy button)",
    copyText: (name, summary) =>
      `${name} is published.${summary === null ? "" : ` ${summary}`}\nTo use it, mention @${name} in a channel. In a channel it is invited to, it only listens for the first day, then offers help when it can.`,
  },
  ja: {
    title: (name) => `新しいエージェントを公開しました: ${name}`,
    dmTitle: (name) => `公開が完了しました: ${name}`,
    publisher: "公開した人",
    team: "担当チーム",
    howTitle: "呼び方",
    how: (name, emoji) =>
      `チャンネルでメンションする${emoji ? `か（@${name}）、投稿に🤖を付ける` : ""}と${emoji ? "" : `（@${name}）`}、スレッドで返信します。個人チャットが有効なら、アプリを開いて DM でも使えます。最初にアプリを開くと、ホームタブに案内が表示されます。`,
    copyTitle:
      "お知らせに貼る紹介文（コードブロックのコピーボタンでコピーできます）",
    copyText: (name, summary) =>
      `${name} を公開しました。${summary ?? ""}\n使うにはチャンネルで @${name} をメンションしてください。招待されたチャンネルでは、最初の1日は会話を聞くだけで、その後、手伝えそうなときに提案します。`,
  },
};

const clip = (value: string, max: number) => {
  const chars = [...value];
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : value;
};

// A person's words in a mrkdwn line: Slack's three controls escaped, so a name
// mentions no one and opens no link.
const say = (value: string, max: number) => escapeMrkdwn(clip(value, max));

// Inside a code block the controls stay escaped, and a backtick cannot end it.
const inCode = (value: string) => escapeMrkdwn(value.replaceAll("`", "'"));

/**
 * What the publish notice says, in blocks: `head` (the title and who
 * published it for which team) and `tail` (how to reach it and the
 * introduction to paste). A channel introduction that carries the notice puts
 * the agent's words and tasks between the two.
 */
export function publishCardParts(
  target: Pick<
    PublishNoticeTarget,
    "agentName" | "agentSummary" | "emoji" | "teamName" | "locale"
  >,
  audience: "channel" | "publisher",
  publisherName: string | null,
): { title: string; head: unknown[]; tail: unknown[] } {
  const copy = COPY[target.locale];
  const name = clip(target.agentName, 100);
  const title =
    audience === "publisher" ? copy.dmTitle(name) : copy.title(name);
  const summary =
    target.agentSummary === null || target.agentSummary.trim() === ""
      ? null
      : clip(target.agentSummary.trim(), 200);
  const fields = [
    ...(publisherName === null
      ? []
      : [
          {
            type: "mrkdwn",
            text: `*${copy.publisher}*\n${say(publisherName, 100)}`,
          },
        ]),
    { type: "mrkdwn", text: `*${copy.team}*\n${say(target.teamName, 100)}` },
  ];
  return {
    title,
    head: [
      { type: "header", text: plain(title, 150) },
      { type: "section", fields },
    ],
    tail: [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: `*${copy.howTitle}*\n${say(copy.how(name, target.emoji), 600)}`,
        },
      },
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: `*${copy.copyTitle}*\n\`\`\`${inCode(copy.copyText(name, summary))}\`\`\``,
        },
      },
    ],
  };
}

// The card of the team's channel and the publisher's DM share all but the
// title and the publisher's field, which the publisher does not need told.
function card(
  target: Pick<
    PublishNoticeTarget,
    "agentName" | "agentSummary" | "emoji" | "teamName" | "locale"
  >,
  audience: "channel" | "publisher",
  publisherName: string | null,
): { text: string; blocks: unknown[]; locale: UserLocale } {
  const { title, head, tail } = publishCardParts(
    target,
    audience,
    publisherName,
  );
  return {
    text: escapeMrkdwn(title),
    blocks: [...head, ...tail],
    locale: target.locale,
  };
}

/** The card, as the outbox row's body: its notification text and its blocks. */
export function publishNoticeBody(
  target: Pick<
    PublishNoticeTarget,
    | "agentName"
    | "agentSummary"
    | "emoji"
    | "publisherName"
    | "teamName"
    | "locale"
  >,
) {
  return card(target, "channel", target.publisherName);
}

/** The row that tells the person who first published an agent, in a direct message. */
export function publishDmEntry(target: PublishDmTarget): SurfaceOutboxEntry {
  return {
    workspaceId: target.workspaceId,
    agentId: target.agentId.toLowerCase(),
    appId: target.appId,
    installationId: target.installationId,
    kind: "publish_dm",
    channelId: target.slackUserId,
    threadTs: "",
    surfaceUserId: null,
    sessionId: null,
    sessionLinkId: null,
    body: card(target, "publisher", null),
    dedupeKey: publishDmKey(target.agentId),
  };
}

/** The row that puts an agent's publish notice in its team's channel. */
export function publishNoticeEntry(
  target: PublishNoticeTarget,
): SurfaceOutboxEntry {
  return {
    workspaceId: target.workspaceId,
    agentId: target.agentId.toLowerCase(),
    appId: target.appId,
    installationId: target.installationId,
    kind: "publish_notice",
    channelId: target.channelId,
    threadTs: "",
    surfaceUserId: null,
    sessionId: null,
    sessionLinkId: null,
    body: publishNoticeBody(target),
    dedupeKey: publishNoticeKey(target.agentId),
  };
}

export type PublishNoticeSweep = {
  sent: number;
  waiting: number;
  next: string | null;
};

/**
 * The publish notice: an agent that is published, whose team named a Slack
 * channel for it and whose own app is installed, tells that channel once. The
 * app joins a public channel first, unless a person removed it from there; a
 * private one it is not in, or a public one it was removed from, waits for an
 * invite, and the agent list says so until the app is in. A channel with a
 * guest or someone from another organization in it, or one that cannot be
 * told yet, hears nothing and is asked again later. What is owed is read from
 * the database, so a channel named late, an agent published late, an app
 * installed late and an invite all end the same way: the next sweep sends it,
 * and the key lets one go out per agent.
 */
export function createSlackPublishNotice(deps: {
  store: PublishNoticeStore;
  slack: Pick<SlackBotApi, "channelMembership" | "joinChannel">;
  bindings: Pick<SurfaceChannelLifecycle, "botRemovedFrom">;
  botToken(workspaceId: string, agentId: string): Promise<string | null>;
  guests(question: SlackGuestQuestion): Promise<ChannelGuests>;
  logger: Pick<SlackInboxLogger, "info" | "warn">;
  /**
   * When each agent whose notice waited may be asked again, kept by the
   * caller across passes, so Slack is asked about it once per
   * `retryAfterMs`, not once per pass.
   */
  retryAt: Map<string, number>;
  now?: () => number;
  /** How long an agent whose notice waited is left alone. */
  retryAfterMs?: number;
}) {
  const now = deps.now ?? Date.now;
  const retryAfterMs = deps.retryAfterMs ?? 60_000;
  const { retryAt } = deps;

  async function tell(
    target: PublishNoticeTarget,
  ): Promise<"sent" | "waiting"> {
    const token = await deps.botToken(target.workspaceId, target.agentId);
    if (token === null) return "waiting";
    // As with the agent's own channels, only an invite brings the app back
    // to a public channel a person removed it from.
    const membership = await joinSlackChannel(
      deps.slack,
      token,
      target.channelId,
      async () =>
        !(await deps.bindings.botRemovedFrom(
          target.installationId,
          target.channelId,
        )),
    );
    // Slack did not answer: nothing is known, so nothing is recorded.
    if (membership === null) return "waiting";
    if (membership.state !== "joined") {
      if (membership.state === "awaiting_invite") {
        await deps.store.hold(target.appId, target.channelId, "invite_needed");
      } else {
        deps.logger.warn("Publish notice channel not joined", {
          agent_id: target.agentId,
          channel_id: target.channelId,
          state: membership.state,
          error: membership.error,
        });
      }
      return "waiting";
    }
    // The app is in: no invite is needed, whatever the guests hold back.
    await deps.store.hold(target.appId, target.channelId, null);
    const guests = await deps.guests({
      workspaceId: target.workspaceId,
      agentId: target.agentId,
      installationId: target.installationId,
      channelId: target.channelId,
      teamId: target.slackTeamId,
    });
    if (guests !== "absent") return "waiting";
    // A channel introduction may have taken the notice since the page was read.
    if (
      (await deps.store.enqueueAtomic(publishNoticeEntry(target))) !==
      "enqueued"
    ) {
      return "waiting";
    }
    deps.logger.info("Publish notice enqueued", {
      agent_id: target.agentId,
      channel_id: target.channelId,
    });
    return "sent";
  }

  return {
    /**
     * One page of the agents that owe a notice after `after`, each told or
     * left for later. `next` is where the following sweep starts: null
     * after the last page, so every agent that waits comes round.
     */
    async sweep(options: {
      limit: number;
      after: string | null;
    }): Promise<PublishNoticeSweep> {
      const page = await deps.store.due(options.limit, options.after);
      const result: PublishNoticeSweep = {
        sent: 0,
        waiting: 0,
        next:
          page.length < options.limit ? null : (page.at(-1)?.agentId ?? null),
      };
      for (const target of page) {
        if ((retryAt.get(target.agentId) ?? 0) > now()) continue;
        let outcome: "sent" | "waiting";
        try {
          outcome = await tell(target);
        } catch (error) {
          deps.logger.warn("Publish notice failed", {
            agent_id: target.agentId,
            error: error instanceof Error ? error.message : "error",
          });
          outcome = "waiting";
        }
        if (outcome === "sent") {
          retryAt.delete(target.agentId);
          result.sent += 1;
        } else {
          retryAt.set(target.agentId, now() + retryAfterMs);
          result.waiting += 1;
        }
      }
      return result;
    },
  };
}

export type SlackPublishNotice = ReturnType<typeof createSlackPublishNotice>;

/**
 * The publish DM: whoever first published an agent whose app is installed in
 * their Slack team hears so once, in a direct message from the agent. What is
 * owed is read from the database alone, so there is nothing to ask Slack and
 * nothing to wait on: a later install or account link ends the same way, the
 * next sweep sends it, and the key lets one go out per agent.
 */
export function createSlackPublishDm(deps: {
  store: PublishDmStore;
  outbox: Pick<SurfaceOutboxWriter, "enqueue">;
  logger: Pick<SlackInboxLogger, "info" | "warn">;
  now?: () => number;
}) {
  const now = deps.now ?? Date.now;
  return {
    /** One page after `after`; `next` is null after the last page. */
    async sweep(options: {
      limit: number;
      after: string | null;
    }): Promise<{ sent: number; next: string | null }> {
      const page = await deps.store.due(
        options.limit,
        options.after,
        new Date(now()),
      );
      let sent = 0;
      for (const target of page) {
        try {
          if (
            (await deps.outbox.enqueue(publishDmEntry(target))) === "enqueued"
          )
            sent += 1;
        } catch (error) {
          deps.logger.warn("Publish DM failed", {
            agent_id: target.agentId,
            error: error instanceof Error ? error.message : "error",
          });
        }
      }
      return {
        sent,
        next:
          page.length < options.limit ? null : (page.at(-1)?.agentId ?? null),
      };
    },
  };
}
