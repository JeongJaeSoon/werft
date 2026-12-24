import { describe, expect, test } from "bun:test";
import type { SlackChannelSharing, SlackUser } from "@werft-ai/contracts";
import type { AskedAuthor } from "@werft-ai/platform";
import {
  createCarriedAuthors,
  standingsOf,
  writtenPosts,
} from "./slack-carried-authors.ts";
import { SlackApiError, SlackRateLimitedError } from "./slack-config-api.ts";

const TEAM = "T0ACME";
const AGENT = { workspaceId: "ws-1", agentId: "agent-1" };

/** What Slack answers of each user and bot now; an error is thrown. */
function slackWith(
  users: Record<string, Partial<SlackUser> | Error>,
  bots: Record<string, string | null | Error> = {},
) {
  const calls: string[] = [];
  return {
    calls,
    api: {
      userInfo: async (_token: string, id: string) => {
        calls.push(`users.info ${id}`);
        const user = users[id];
        if (user instanceof Error) throw user;
        return { id, team_id: TEAM, ...user };
      },
      botUserOf: async (_token: string, id: string) => {
        calls.push(`bots.info ${id}`);
        const user = bots[id] ?? null;
        if (user instanceof Error) throw user;
        return user;
      },
    },
  };
}

const logger = { warn: () => {} };
const person = (id: string, channelIds = ["C0OPS"]): AskedAuthor => ({
  kind: "slack_user",
  teamId: TEAM,
  id,
  channelIds,
});
const bot = (id: string | null, channelIds = ["C0OPS"]): AskedAuthor => ({
  ...person("", channelIds),
  kind: "bot",
  id,
});

/** Asks what the authors are; `sharing` is what Slack says of each channel. */
async function ask(
  authors: AskedAuthor[],
  slack: ReturnType<typeof slackWith>,
  sharing: Record<string, SlackChannelSharing | null> = {},
  token: string | null = "a-token",
) {
  const fresh: unknown[] = [];
  const carried = createCarriedAuthors({
    authorsOf: async () => authors,
    botToken: async () => token,
    slack: slack.api,
    audience: {
      channelSharing: async (question) => {
        fresh.push(question.fresh);
        return sharing[question.channelId] ?? null;
      },
    },
    logger,
  });
  const answered = await carried(AGENT, null);
  expect(fresh.every((one) => one === true)).toBe(true);
  return answered.map(({ id, standing }) => [id, standing]);
}

describe("what the authors of carried posts are now", () => {
  test("each person as Slack says, and unknown when it does not", async () => {
    const slack = slackWith({
      U1: {},
      U2: { is_restricted: true },
      U3: { team_id: "T0PARTNER" },
      U4: new SlackApiError("users.info", "user_not_found", true),
    });
    expect(
      await ask(
        ["U1", "U2", "U3", "U4"].map((id) => person(id)),
        slack,
      ),
    ).toEqual([
      ["U1", "member"],
      ["U2", "guest"],
      ["U3", "external"],
      ["U4", "unknown"],
    ]);
  });

  test("a bot by its own user's team, wherever its posts are", async () => {
    const slack = slackWith(
      { U0OURS: {}, U0THEIRS: { team_id: "T0PARTNER" } },
      { B1: "U0OURS", B2: "U0THEIRS" },
    );
    expect(
      await ask([bot("B1"), bot("B2")], slack, { C0OPS: "external" }),
    ).toEqual([
      ["B1", "member"],
      ["B2", "external"],
    ]);
  });

  test("a bot that names no team is the workspace's only while no channel of its posts is shared", async () => {
    const sharing = {
      C0OPS: "internal",
      C0SHARED: "external",
      C0UNREAD: null,
    } as const;
    expect(
      await ask(
        [
          bot("B1"),
          bot("B2", ["C0OPS", "C0SHARED"]),
          bot("B3", ["C0UNREAD"]),
          bot(null),
        ],
        slackWith({}),
        sharing,
      ),
    ).toEqual([
      ["B1", "member"],
      ["B2", "external"],
      ["B3", "external"],
      [null, "member"],
    ]);
  });

  test("a bot Slack does not answer for is unknown, and its rate limit is the caller's to wait for", async () => {
    expect(
      await ask(
        [bot("B1")],
        slackWith(
          {},
          { B1: new SlackApiError("bots.info", "fatal_error", true) },
        ),
        { C0OPS: "internal" },
      ),
    ).toEqual([["B1", "unknown"]]);
    const limited = new SlackRateLimitedError("bots.info", 30);
    await expect(ask([bot("B1")], slackWith({}, { B1: limited }))).rejects.toBe(
      limited,
    );
    await expect(ask([person("U1")], slackWith({ U1: limited }))).rejects.toBe(
      limited,
    );
  });

  test("nothing is asked with no author, and none is named with no token", async () => {
    const slack = slackWith({});
    expect(await ask([], slack)).toEqual([]);
    expect(await ask([person("U1")], slack, {}, null)).toEqual([]);
    expect(slack.calls).toEqual([]);
  });
});

describe("the posts a turn is about to take", () => {
  const place = { teamId: TEAM, channelId: "C0OPS" };
  const posts = [
    { ts: "1.0", slackUserId: "U1" },
    { ts: "2.0", slackUserId: "U0BOT", botId: "B1" },
    { ts: "3.0", slackUserId: "U1" },
  ];

  test("are kept with who wrote each, a bot by its bot id", () => {
    expect(writtenPosts(place, posts)).toEqual([
      {
        place: { ...place, ts: "1.0" },
        writer: { kind: "slack_user", id: "U1" },
      },
      {
        place: { ...place, ts: "2.0" },
        writer: { kind: "bot", id: "B1", userId: "U0BOT" },
      },
      {
        place: { ...place, ts: "3.0" },
        writer: { kind: "slack_user", id: "U1" },
      },
    ]);
  });

  test("have each author asked once, a bot through its user", async () => {
    const slack = slackWith({ U1: { is_restricted: true } });
    expect(
      await standingsOf(
        { slack: slack.api, logger },
        { agentId: "agent-1", teamId: TEAM, botToken: "a-token" },
        posts,
      ),
    ).toEqual([
      { kind: "slack_user", teamId: TEAM, id: "U1", standing: "guest" },
      { kind: "bot", teamId: TEAM, id: "B1", standing: "member" },
    ]);
    expect(slack.calls).toEqual(["users.info U1", "users.info U0BOT"]);
  });
});
