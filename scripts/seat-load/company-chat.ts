/**
 * The chat side of a company scene (FORMAT.md `chat`), on a stack
 * tests/e2e/run.sh started with E2E_SLACK=1: one agent per channel, every
 * person a member linked to a mock Slack user of its own, and the scene's
 * mentions, posts and replies sent as Slack events through the mock, which
 * signs them. A mention's first answer is the first bot post in its thread.
 *
 * What the scene does not say is fixed here: a person mentions the agent of
 * channel `person % channels`; a post is judged quiet; a reply goes to the
 * latest answered mention thread and is judged speak, as a person answering
 * the agent would be; `open` (a reply to an open task) is not told apart.
 */
import { pct, RequestError } from "./report.ts";
import {
  type ChatSpec,
  CONVERSATION_CELLS_MIN,
  type ModelCall,
} from "./scenario.ts";

// FORMAT.md: a judgment call is 4,000 in and 150 out, a conversation turn
// 12,000 and 600. A turn that replies makes two calls (the reply tool, then
// its end), so each carries half.
const JUDGE: ModelCall = { in_tok: 4000, out_tok: 150, class: 2 };
const TURN_CALL = { in_tok: 6000, out_tok: 300 };
const ANSWER_WAIT_SEC = 120;
// Slack's own redelivery of an event its endpoint did not take (no 2xx, or
// no answer): nearly at once, then 1 and 5 minutes on, each try numbered in
// X-Slack-Retry-Num; it sends no fourth.
const SLACK_RETRY_WAITS_SEC = [0, 60, 300];

/**
 * Person i's Slack user. The run's tag is in it: a Slack account links to one
 * member only, and the next scene on the same stack has members of its own.
 */
export const slackUserOf = (tag: string, index: number) =>
  `U${tag.toUpperCase()}P${index}`;

export type ChatEvent = {
  at: number;
  kind: "mention" | "post" | "reply";
  /** The person of a mention, the channel of a post, `open` of a reply. */
  who: number;
};

export function chatEvents(chat: ChatSpec): ChatEvent[] {
  return [
    ...chat.mentions.map(([at, who]) => ({
      at,
      kind: "mention" as const,
      who,
    })),
    ...chat.posts.map(([at, who]) => ({ at, kind: "post" as const, who })),
    ...chat.replies.map(([at, who]) => ({ at, kind: "reply" as const, who })),
  ].sort((a, b) => a.at - b.at);
}

const gateSpec = (id: string, klass: number) =>
  `GATE-SPEC ${JSON.stringify({
    id,
    steps: [
      {
        tool: "mcp__conversation__reply",
        input: { body: "load answer", reason: "asked directly" },
      },
    ],
    final: "done",
    usage: {
      input_tokens: TURN_CALL.in_tok,
      output_tokens: TURN_CALL.out_tok,
    },
    class: klass,
  })}`;

const callSpec = (id: string, answer: object, klass: number) =>
  `CALL-SPEC ${JSON.stringify({
    id,
    reply: JSON.stringify(answer),
    usage: { input_tokens: JUDGE.in_tok, output_tokens: JUDGE.out_tok },
    class: klass,
  })}`;

/** A mention: the conversation turn replies at once (class 0, a person waits). */
export function mentionText(botUserId: string, id: string): string {
  return `<@${botUserId}> load mention ${gateSpec(id, 0)}`;
}

/** An overheard post: the judgment says quiet (class 2). */
export function postText(id: string): string {
  return `load post ${callSpec(id, { decision: "quiet", reason: "human_conversation" }, JUDGE.class)}`;
}

/** A reply in the agent's thread: judged speak, then a turn that replies (class 1). */
export function replyText(id: string, ts: string): string {
  return `load reply ${callSpec(id, { decision: "speak", reason: "needs_agent", reply_to: ts }, 1)} ${gateSpec(`${id}-turn`, 1)}`;
}

export type Stats = {
  n: number;
  p50: number | null;
  p95: number | null;
  p99: number | null;
  max: number | null;
  mean: number | null;
};

const two = (value: number | null) =>
  value === null ? null : Number(value.toFixed(2));

export function stats(values: number[]): Stats {
  return {
    n: values.length,
    p50: two(pct(values, 0.5)),
    p95: two(pct(values, 0.95)),
    p99: two(pct(values, 0.99)),
    max: two(values.length === 0 ? null : Math.max(...values)),
    mean: two(
      values.length === 0
        ? null
        : values.reduce((sum, v) => sum + v, 0) / values.length,
    ),
  };
}

/** One delivery of an event: 0 the first, then Slack's retry number. */
export type EventTry = {
  retryNum: number;
  /** Epoch ms it went to the mock. */
  sentMs: number;
  /** The events endpoint's status; null when the mock got no answer. */
  status: number | null;
};

export type Asked = {
  /** Scene seconds. */
  at: number;
  /** Epoch ms the event went to the mock. */
  sentMs: number;
  /** Epoch ms the first bot post in its thread was seen, if any. */
  answeredMs: number | null;
  tries: EventTry[];
};

/**
 * Retries of any event that went at or after the scene's end, which hold the
 * run's end back (up to Slack's last wait, 5 min), and when the last retry
 * went, in seconds from the scene's start.
 */
export function retriesAfterEnd(
  tries: EventTry[],
  startedMs: number,
  stopAtMs: number,
) {
  const retries = tries.filter((t) => t.retryNum > 0);
  const last = retries.reduce<number | null>(
    (latest, t) => (latest === null ? t.sentMs : Math.max(latest, t.sentMs)),
    null,
  );
  return {
    retries: retries.filter((t) => t.sentMs >= stopAtMs).length,
    last_retry_sec: last === null ? null : two((last - startedMs) / 1000),
  };
}

/** Each mention in send order, in seconds from the scene's start. */
export function mentionRows(asked: Asked[], startedMs: number) {
  const sec = (ms: number | null) =>
    ms === null ? null : two((ms - startedMs) / 1000);
  return asked.map((a) => ({
    at: a.at,
    sent_sec: sec(a.sentMs),
    responses: a.tries.map((t) => ({
      retry_num: t.retryNum,
      t_sec: sec(t.sentMs),
      status: t.status,
    })),
    answered_sec: sec(a.answeredMs),
  }));
}

/** FORMAT.md `chat` of the result, from the mentions after `warmSec`. */
export function chatResult(
  asked: Omit<Asked, "tries">[],
  warmSec: number,
  endMs: number,
) {
  const counted = asked.filter((a) => a.at >= warmSec);
  const waits = counted.flatMap((a) =>
    a.answeredMs === null ? [] : [(a.answeredMs - a.sentMs) / 1000],
  );
  return {
    asked: counted.length,
    answered: waits.length,
    // Answered after 120 s, or still unanswered 120 s on.
    failed_120s: counted.filter(
      (a) => (a.answeredMs ?? endMs) - a.sentMs > ANSWER_WAIT_SEC * 1000,
    ).length,
    unanswered_at_end: counted.filter((a) => a.answeredMs === null).length,
    over_10s: waits.filter((w) => w > 10).length,
    first_answer: stats(waits),
  };
}

type Cookie = { cookie: string };
type Agent = { agentId: string };

export type ChatSetup = {
  apiUrl: string;
  slackUrl: string;
  owner: Cookie;
  workspaceId: string;
  /** The managing team of the run's agents. */
  teamId: string;
  tag: string;
  chat: ChatSpec;
  makeAgent: (slug: string) => Promise<Agent>;
  /** The member cookie of person i (owner `p<i>`). */
  person: (index: number) => Cookie;
};

type Channel = { agentId: string; appId: string; id: string };

async function send(
  apiUrl: string,
  cookie: string,
  method: string,
  path: string,
  body: unknown,
  expect: number,
) {
  const response = await fetch(`${apiUrl}${path}`, {
    method,
    headers: {
      cookie,
      "x-requested-with": "werft-web",
      "content-type": "application/json",
      ...(method === "POST" ? { "idempotency-key": crypto.randomUUID() } : {}),
    },
    body: method === "GET" ? null : JSON.stringify(body),
  });
  const text = await response.text();
  if (response.status !== expect)
    throw new RequestError(
      method,
      path,
      response.status,
      `${method} ${path} answered ${response.status}, expected ${expect}: ${text.slice(0, 200)}`,
    );
  return {
    json: (text === "" ? null : JSON.parse(text)) as Record<string, unknown>,
    headers: response.headers,
  };
}

async function mock(slackUrl: string, path: string, body?: unknown) {
  const method = body === undefined ? "GET" : "POST";
  const response = await fetch(`${slackUrl}${path}`, {
    method,
    ...(body === undefined
      ? {}
      : {
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
  });
  if (!response.ok)
    throw new RequestError(
      method,
      path,
      response.status,
      `mock Slack ${path} answered ${response.status}`,
    );
  return (await response.json()) as Record<string, unknown>;
}

/** The mock's own address for a URL the stack built on its internal name. */
const onMock = (slackUrl: string, url: string) => {
  const parsed = new URL(url);
  return `${slackUrl}${parsed.pathname}${parsed.search}`;
};

/**
 * The workspace's Slack setup, as the console's steps do it: the config
 * token, then per channel an agent with its app installed, bound to the
 * channel with listening on and rolled out; every person linked.
 */
export async function setUpChat(setup: ChatSetup): Promise<Channel[]> {
  const { apiUrl, slackUrl, owner, chat } = setup;
  const ownerSend = (
    method: string,
    path: string,
    body: unknown = {},
    expect = 200,
  ) => send(apiUrl, owner.cookie, method, path, body, expect);
  // An agent's own calls (the judgments of overheard posts) are refused
  // while its team has no budget limit: one the scene never reaches.
  await ownerSend("PUT", `/v1/teams/${setup.teamId}/budget-limit`, {
    cost_usd: null,
    tokens: 1_000_000_000_000,
  });
  const minted = await mock(slackUrl, "/fake/config-tokens", {});
  await ownerSend(
    "PUT",
    `/v1/workspaces/${setup.workspaceId}/slack/config-token`,
    { value: minted.refresh_token },
  );
  const people = Array.from({ length: chat.people }, (_, index) =>
    slackUserOf(setup.tag, index),
  );
  const channels: Channel[] = [];
  // One at a time: each install rewrites the workspace's Slack state.
  for (let index = 0; index < chat.channels; index += 1) {
    const { agentId } = await setup.makeAgent(`seat-${setup.tag}-ch${index}`);
    await ownerSend("POST", `/v1/agents/${agentId}/slack/app`);
    const app = (await ownerSend("GET", `/v1/agents/${agentId}/slack/app`)).json
      .slack_app as { app_id: string };
    const start = await ownerSend(
      "POST",
      `/v1/agents/${agentId}/slack/install/start`,
    );
    const grant = await mock(
      slackUrl,
      `/fake/oauth/authorize${new URL(String(start.json.authorize_url)).search}`,
    );
    await ownerSend("POST", "/v1/slack/install/complete", {
      agent_id: agentId,
      state: grant.state,
      code: grant.code,
    });
    const made = await mock(slackUrl, "/fake/channels", {
      app_id: app.app_id,
      channels: [
        {
          name: `seat-${setup.tag}-c${index}`.toLowerCase(),
          bot_member: true,
          user_ids: people,
        },
      ],
    });
    const id = (made.channels as { id: string }[])[0]?.id;
    if (!id) throw new Error("the mock made no channel");
    await ownerSend("PUT", `/v1/agents/${agentId}/slack-bindings`, {
      channel_id: id,
      mode: "on",
      listen: "free",
      m1_judgments_per_hour: 60,
    });
    for (const rollout of ["shadow", "on"])
      await ownerSend("POST", `/v1/agents/${agentId}/slack/notice/rollout`, {
        rollout,
      });
    channels.push({ agentId, appId: app.app_id, id });
  }
  for (const [index, user] of people.entries()) {
    const member = setup.person(index);
    const start = await send(
      apiUrl,
      member.cookie,
      "POST",
      "/v1/linked-accounts/slack/start",
      {},
      200,
    );
    const link = start.headers
      .getSetCookie()
      .find((v) => v.startsWith("werft_slack_link="))
      ?.split(";")[0];
    if (!link) throw new Error("the link start set no state cookie");
    const consent = await fetch(
      `${onMock(slackUrl, String(start.json.authorize_url))}&mock_user=${user}`,
      { redirect: "manual" },
    );
    const back = new URL(consent.headers.get("location") ?? "").searchParams;
    await send(
      apiUrl,
      `${member.cookie}; ${link}`,
      "POST",
      "/v1/linked-accounts/slack/callback",
      { code: back.get("code"), state: back.get("state") },
      201,
    );
  }
  await ownerSend("PATCH", "/v1/installation-config", {
    conversation_cells: conversationCellsOf(chat),
  });
  return channels;
}

/** The scene's chat slots, raised to the product's least. */
export const conversationCellsOf = (chat: ChatSpec) =>
  Math.max(CONVERSATION_CELLS_MIN, chat.slots);

export type ChatPlay = {
  slackUrl: string;
  chat: ChatSpec;
  channels: Channel[];
  tag: string;
  /** Epoch ms of scene second 0. */
  startedMs: number;
  stopAtMs: number;
  random: () => number;
  onError: (error: unknown) => void;
};

/**
 * Sends every event at its scene second until `stopAtMs`, again as Slack
 * would when the endpoint does not take it, watching the mock's posts for
 * answers, then waits up to 120 s more for the last mentions'.
 */
export async function playChat(play: ChatPlay) {
  const { slackUrl, chat, channels } = play;
  const asked = new Map<string, Asked>();
  const answeredThreads: { key: string; channel: Channel; ts: string }[] = [];
  const replies = { sent: 0, skipped: 0, answered: 0 };
  const replyWaits = new Map<string, number>();
  const replyAnswers: number[] = [];
  let posts = 0;
  let counter = 0;
  const nextTs = () => {
    counter += 1;
    return `${Math.floor(Date.now() / 1000)}.${String(counter).padStart(6, "0")}`;
  };
  const everyTry: EventTry[] = [];
  // Every failed try is one error of the run; the last one goes unretried.
  const sendEvent = async (
    channel: Channel,
    event: object,
    tries: EventTry[],
  ) => {
    const path = `/v1/slack/events/${channel.agentId}`;
    const eventId = `Ev${play.tag}${counter}`;
    for (let retryNum = 0; ; retryNum += 1) {
      const sentMs = Date.now();
      const status = await mock(slackUrl, "/fake/events", {
        url: `http://api:3000${path}`,
        app_id: channel.appId,
        event_id: eventId,
        event,
        ...(retryNum === 0 ? {} : { retry_num: retryNum }),
      }).then(
        (sent) => Number(sent.status),
        (error) => {
          play.onError(error);
          return null;
        },
      );
      tries.push({ retryNum, sentMs, status });
      everyTry.push({ retryNum, sentMs, status });
      if (status !== null && status >= 200 && status < 300) return;
      if (status !== null)
        play.onError(
          new RequestError(
            "POST",
            path,
            status,
            `the events endpoint answered ${status}`,
          ),
        );
      const wait = SLACK_RETRY_WAITS_SEC[retryNum];
      if (wait === undefined) return;
      await Bun.sleep(wait * 1000);
    }
  };

  let seen = 0;
  let watching = true;
  const byKey = new Map(channels.map((c) => [c.id, c]));
  const watch = async () => {
    while (watching) {
      try {
        const { messages } = (await mock(
          slackUrl,
          `/fake/messages?after=${seen}`,
        )) as {
          messages: {
            method: string;
            channelId: string;
            threadTs: string | null;
          }[];
        };
        const now = Date.now();
        seen += messages.length;
        for (const message of messages) {
          if (message.method !== "chat.postMessage" || !message.threadTs)
            continue;
          const key = `${message.channelId}:${message.threadTs}`;
          const mention = asked.get(key);
          if (mention && mention.answeredMs === null) {
            mention.answeredMs = now;
            const channel = byKey.get(message.channelId);
            if (channel)
              answeredThreads.push({ key, channel, ts: message.threadTs });
          }
          const replied = replyWaits.get(key);
          if (replied !== undefined) {
            replyWaits.delete(key);
            replies.answered += 1;
            replyAnswers.push((now - replied) / 1000);
          }
        }
      } catch (error) {
        play.onError(error);
      }
      await Bun.sleep(500);
    }
  };
  const watcher = watch();

  const pending: Promise<void>[] = [];
  for (const event of chatEvents(chat)) {
    const due = play.startedMs + event.at * 1000;
    if (due >= play.stopAtMs) break;
    await Bun.sleep(Math.max(0, due - Date.now()));
    const person = Math.floor(play.random() * chat.people);
    const ts = nextTs();
    const id = `chat-${play.tag}-${counter}`;
    let channel: Channel | undefined;
    let body: object;
    const tries: EventTry[] = [];
    if (event.kind === "mention") {
      channel = channels[event.who % channels.length];
      if (!channel) continue;
      body = {
        type: "app_mention",
        user: slackUserOf(play.tag, event.who),
        channel: channel.id,
        ts,
        event_ts: ts,
        text: mentionText(`U${channel.appId}BOT`, id),
      };
      asked.set(`${channel.id}:${ts}`, {
        at: event.at,
        sentMs: Date.now(),
        answeredMs: null,
        tries,
      });
    } else if (event.kind === "post") {
      channel = channels[event.who % channels.length];
      if (!channel) continue;
      posts += 1;
      body = {
        type: "message",
        channel_type: "channel",
        user: slackUserOf(play.tag, person),
        channel: channel.id,
        ts,
        event_ts: ts,
        text: postText(id),
      };
    } else {
      const thread = answeredThreads.at(-1);
      if (!thread) {
        replies.skipped += 1;
        continue;
      }
      channel = thread.channel;
      replies.sent += 1;
      replyWaits.set(thread.key, Date.now());
      body = {
        type: "message",
        channel_type: "channel",
        user: slackUserOf(play.tag, person),
        channel: channel.id,
        ts,
        event_ts: ts,
        thread_ts: thread.ts,
        text: replyText(id, ts),
      };
    }
    const target = channel;
    pending.push(sendEvent(target, body, tries).catch(play.onError));
  }
  await Promise.all(pending);
  await Bun.sleep(Math.max(0, play.stopAtMs - Date.now()));
  const deadline = Date.now() + ANSWER_WAIT_SEC * 1000;
  while (
    Date.now() < deadline &&
    [...asked.values()].some((a) => a.answeredMs === null)
  )
    await Bun.sleep(1000);
  watching = false;
  await watcher;
  return {
    ...chatResult([...asked.values()], chat.warm_sec ?? 0, Date.now()),
    mentions: mentionRows([...asked.values()], play.startedMs),
    retries_after_end: retriesAfterEnd(everyTry, play.startedMs, play.stopAtMs),
    posts,
    replies: { ...replies, answer: stats(replyAnswers) },
  };
}
