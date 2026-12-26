import { describe, expect, test } from "bun:test";
import { createTeamBots } from "./m1-judgments.ts";

const SUBJECT = {
  workspaceId: "ws",
  agentId: "agent",
  teamId: "T1",
  channelId: "C1",
  threadTs: "1.0",
};

/** Slack says `user` of any account, or refuses; `hasToken`: the agent has one. */
function team(scene: { hasToken?: boolean; teamId?: string } = {}) {
  const state = {
    now: 0,
    user: { is_bot: true } as Record<string, unknown> | "refused",
    asked: [] as string[],
    reads: [] as unknown[],
    places: [] as unknown[],
    warned: 0,
  };
  const bots = createTeamBots({
    allowedBots: async () => ({
      install: { teamId: scene.teamId ?? "T1", botUserId: "U0BOT" },
      werftBotUserIds: ["U0BOT", "U0NEXT"],
    }),
    token: async () => (scene.hasToken === false ? null : "bot"),
    slack: {
      userInfo: async (_bot, id) => {
        state.asked.push(id);
        if (state.user === "refused") throw new Error("refused");
        return { id, team_id: "T1", ...state.user };
      },
      threadReplies: async (_bot, input) => {
        state.reads.push(input);
        if (state.user === "refused") throw new Error("refused");
        return {
          messages: [{ ts: "1.5", botId: "B0BOT", text: "Which bot?" }],
          nextCursor: null,
        };
      },
    },
    ownPosts: async (place, tss) => {
      state.places.push(place);
      return [...tss];
    },
    logger: {
      warn: () => {
        state.warned += 1;
      },
    },
    now: () => state.now,
  });
  return { state, bots };
}

describe("whom an agent's Slack team has, for its judgments", () => {
  test("a person, a bot and a deleted bot are told apart", async () => {
    const { state, bots } = team();
    const { accountOf, own, known } = await bots(SUBJECT);
    expect({ own, known }).toEqual({
      own: ["U0BOT"],
      known: ["U0BOT", "U0NEXT"],
    });
    expect(await accountOf("U1")).toBe("bot");
    state.user = { is_bot: true, deleted: true };
    expect(await accountOf("U2")).toBe("gone");
    // A person whose account is deactivated is no bot that is gone.
    state.user = { deleted: true };
    expect(await accountOf("U3")).toBe("person");
  });

  test("a bot is asked of again in a while, as it may be deleted; a person is not", async () => {
    const { state, bots } = team();
    const { accountOf } = await bots(SUBJECT);
    expect(await accountOf("U1")).toBe("bot");
    state.user = { is_bot: true, deleted: true };
    state.now = 10 * 60_000 - 1;
    expect(await accountOf("U1")).toBe("bot");
    state.now += 1;
    expect(await accountOf("U1")).toBe("gone");
    state.user = {};
    expect(await accountOf("U2")).toBe("person");
    state.now = Number.MAX_SAFE_INTEGER;
    expect(await accountOf("U2")).toBe("person");
    expect(state.asked).toEqual(["U1", "U1", "U2"]);
  });

  test("what Slack refuses is not known, said, and asked again", async () => {
    const { state, bots } = team();
    const { accountOf, questionBefore } = await bots(SUBJECT);
    state.user = "refused";
    expect(await accountOf("U1")).toBeNull();
    expect(await questionBefore("2.0")).toBeNull();
    expect(state.warned).toBe(2);
    state.user = {};
    expect(await accountOf("U1")).toBe("person");
    const none = team({ hasToken: false });
    expect(await (await none.bots(SUBJECT)).accountOf("U1")).toBeNull();
    expect(none.state.asked).toEqual([]);
  });

  test("the agent's question is read in a reply's thread alone", async () => {
    const { state, bots } = team();
    expect(await (await bots(SUBJECT)).questionBefore("2.0")).toBe(
      "Which bot?",
    );
    expect(state.reads).toMatchObject([{ channelId: "C1", threadTs: "1.0" }]);
    expect(state.places).toEqual([
      { workspaceId: "ws", agentId: "agent", channelId: "C1" },
    ]);
    const { threadTs: _, ...batch } = SUBJECT;
    expect(await (await bots(batch)).questionBefore("2.0")).toBeNull();
    const other = team({ teamId: "T2" });
    const elsewhere = await other.bots(SUBJECT);
    expect(elsewhere.own).toEqual([]);
    expect(await elsewhere.questionBefore("2.0")).toBeNull();
    expect([state.reads.length, other.state.reads.length]).toEqual([1, 0]);
  });
});
