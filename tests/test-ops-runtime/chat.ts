import { expect } from "bun:test";
import {
  setUpChat,
  slackUserOf,
} from "../../scripts/seat-load/company-chat.ts";
import { deleteAtEnd, e2eOwnerCookie, poll, scripted } from "../e2e/client.ts";

/**
 * What the scenes of a single-server installation share: its model connection
 * on the fake Messages API, and one channel of the mock Slack whose agent
 * answers mentions.
 */
const TAG = "rt";
const MODEL = "claude-sonnet-5";

export type Channel = { agentId: string; appId: string; id: string };
export type Posted = {
  ts: string;
  method: string;
  threadTs: string | null;
  userId: string | null;
  text: string;
};

export async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const text = await response.text();
  if (!response.ok) throw new Error(`${url}: ${response.status} ${text}`);
  return (text === "" ? null : JSON.parse(text)) as T;
}

/** Makes the connection and the channel, as the first owner. */
export async function setUpChannel(
  apiUrl: string,
  slackUrl: string,
): Promise<Channel> {
  const cookie = await e2eOwnerCookie(apiUrl);
  const headers = {
    cookie,
    "content-type": "application/json",
    "x-requested-with": "werft-web",
  };
  const post = <T>(path: string, body: object) =>
    json<T>(`${apiUrl}${path}`, {
      method: "POST",
      headers: { ...headers, "idempotency-key": crypto.randomUUID() },
      body: JSON.stringify(body),
    });
  // The model connection, as an owner makes it; any key will do for the fake.
  const CONNECTIONS = "/v1/installation/settings/connections";
  const connection = { id: "scene", model: MODEL };
  await post(CONNECTIONS, {
    id: connection.id,
    kind: "anthropic",
    endpoint: "http://fake-messages:4010",
    auth_kind: "api_key",
    value: crypto.randomUUID(),
    acknowledge_private: true,
  });
  await post(`${CONNECTIONS}/${connection.id}/models`, {
    add_models: [connection.model],
  });
  const me = await json<{ user: { id: string }; workspace: { id: string } }>(
    `${apiUrl}/v1/auth/me`,
    { headers },
  );
  const makeAgent = async (slug: string) => {
    const { team } = await post<{ team: { id: string } }>("/v1/teams", {
      name: slug,
    });
    await post(`/v1/teams/${team.id}/members`, { user_id: me.user.id });
    const made = await post<{
      agent: { id: string; activation_revision: number };
      versions: { id: string }[];
    }>("/v1/agents", {
      slug,
      name: slug,
      managing_team_id: team.id,
      monthly_budget_usd: 1_000,
      card: {
        role: "scene",
        instructions: "Do what the scripted prompt says.",
        language: "ko",
        model: connection.model,
        capabilities: { mcp: null },
      },
    });
    deleteAtEnd(apiUrl, cookie, made.agent.id);
    const { settings } = await post<{ settings: { id: string } }>(
      `/v1/agents/${made.agent.id}/settings`,
      {
        version_id: made.versions[0]?.id,
        connection_id: connection.id,
      },
    );
    await post(`/v1/agents/${made.agent.id}/activate`, {
      settings_id: settings.id,
      expected_revision: made.agent.activation_revision,
    });
    return { agentId: made.agent.id };
  };
  const [channel] = await setUpChat({
    apiUrl,
    slackUrl,
    owner: { cookie },
    workspaceId: me.workspace.id,
    tag: TAG,
    chat: {
      channels: 1,
      people: 1,
      slots: 1,
      mentions: [],
      posts: [],
      replies: [],
    },
    makeAgent,
    person: () => ({ cookie }),
  });
  return channel as Channel;
}

/** What a scene says and reads in `channel`. */
export function chatIn(slackUrl: string, channel: () => Channel) {
  let mentions = 0;
  /** Everything the agent posted, oldest first. */
  const posted = async () =>
    (await json<{ messages: Posted[] }>(`${slackUrl}/fake/messages`)).messages;
  const postsIn = async (thread: string) =>
    (await posted()).filter((post) => post.threadTs === thread);
  return {
    posted,
    postsIn,
    /** A mention at the top of the channel; its answer is `answer <id>` after `ms`. */
    async mention(id: string, ms = 0): Promise<string> {
      mentions += 1;
      const { agentId, appId, id: channelId } = channel();
      const ts = `${Math.floor(Date.now() / 1000)}.${String(mentions).padStart(6, "0")}`;
      const sent = await json<{ status: number }>(`${slackUrl}/fake/events`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          url: `http://api:3000/v1/slack/events/${agentId}`,
          app_id: appId,
          event_id: `Ev${TAG}${ts.replace(".", "")}`,
          event: {
            type: "app_mention",
            user: slackUserOf(TAG, 0),
            channel: channelId,
            ts,
            event_ts: ts,
            text: `<@U${appId}BOT> ${scripted(
              id,
              [
                {
                  delayMs: ms,
                  tool: "mcp__conversation__reply",
                  input: { body: `answer ${id}`, reason: "asked" },
                },
              ],
              "done",
            )}`,
          },
        }),
      });
      expect(sent.status).toBe(200);
      return ts;
    },
    answered: (id: string, thread: string, ms = 240_000) =>
      poll(`the answer to ${id}`, ms, async () => {
        const posts = await postsIn(thread);
        return posts.some((post) => post.text.includes(`answer ${id}`))
          ? posts
          : null;
      }),
  };
}
