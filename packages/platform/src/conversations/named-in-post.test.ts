import { describe, expect, test } from "bun:test";
import { endsAsking, namedInPost, type TeamBots } from "./named-in-post.ts";

/**
 * U0BOT is the agent, U0NEXT another agent, U0APP another app's bot, U0OLD an
 * agent and U0GONE an app Slack lists as deleted, U0DARK an account and U0DIM
 * an agent it does not tell of.
 */
function team(
  own: readonly string[] = ["U0BOT"],
  question: string | null = null,
) {
  const asked: string[] = [];
  const before: string[] = [];
  const bots: TeamBots = {
    own,
    known: ["U0BOT", "U0NEXT", "U0OLD", "U0DIM"],
    accountOf: async (id) => {
      asked.push(id);
      if (id === "U0DARK" || id === "U0DIM") return null;
      if (id === "U0OLD" || id === "U0GONE") return "gone";
      return id === "U0APP" || id === "U0NEXT" ? "bot" : "person";
    },
    questionBefore: async (ts) => {
      before.push(ts);
      return question;
    },
  };
  return { asked, before, bots };
}

const post = (body: string) => ({ ts: "2.0", body });

describe("whom a post names", () => {
  test.each([
    ["no one", "and on Friday?", "none"],
    ["the agent", "<@U0BOT> and on Friday?", "none"],
    ["the agent beside another", "<@U0NEXT> <@U0BOT> and you two?", "none"],
    ["the agent beside a person", "<@U0ANN> ask <@U0BOT>", "none"],
    ["another agent", "<@U0NEXT> and you?", "bots"],
    ["another agent by id and name", "<@U0NEXT|next> and you?", "bots"],
    ["another app's bot", "<@U0APP> deploy", "bots"],
    ["another agent and another app's bot", "<@U0NEXT> <@U0APP>", "bots"],
    ["a person", "<@U0ANN> what do you think?", "others"],
    ["another agent and a person", "<@U0NEXT> <@U0ANN>", "others"],
    ["a group of people", "<!subteam^S0OPS|@ops> look", "others"],
    ["another agent and a group", "<@U0NEXT> <!subteam^S0OPS>", "others"],
    ["another agent and everyone here", "<@U0NEXT> <!here> look", "others"],
    ["everyone here alone", "<!here> look", "none"],
    ["a mention in Slack's escapes", "&lt;@U0NEXT&gt; look", "none"],
    ["an account Slack does not tell of", "<@U0DARK> look", "others"],
    ["an agent Slack does not tell of", "<@U0DIM> look", "bots"],
  ] as const)("%s", async (_name, body, names) => {
    expect(await namedInPost(post(body), team().bots)).toEqual({ names });
  });

  test.each([
    ["a deleted app's bot", "<@U0GONE> look", "none"],
    ["a deleted agent of the installation", "<@U0OLD> look", "none"],
    ["two of them", "<@U0GONE> <@U0OLD> look", "none"],
    ["one of them and an agent still there", "<@U0GONE> <@U0NEXT>", "bots"],
    ["an agent still there and one of them", "<@U0NEXT> <@U0GONE>", "bots"],
    ["one of them and a person", "<@U0GONE> <@U0ANN>", "others"],
  ] as const)("a bot that is gone: %s", async (_name, body, names) => {
    expect(await namedInPost(post(body), team().bots)).toEqual({ names });
  });

  test.each([
    ["as Slack sends it", "&gt; <@U0NEXT> is down\ncan you look?", "none"],
    ["once decoded", "> <@U0NEXT> is down\ncan you look?", "none"],
    ["below the request", "can you look?\n> <@U0NEXT> is down", "none"],
    ["to the end", "can you look?\n&gt;&gt;&gt; a\n<@U0NEXT> b", "none"],
    ["everyone here in it", "> <!here> down\n<@U0NEXT> look", "bots"],
    ["the agent in it", "> <@U0BOT> is down\n<@U0NEXT> look", "bots"],
    ["a mention beside it", "> it is down\n<@U0NEXT> look", "bots"],
    ["a sign inside a line", "a > b <@U0NEXT> look", "bots"],
  ] as const)(
    "a quote's mentions are not its writer's: %s",
    async (_name, body, names) => {
      expect(await namedInPost(post(body), team().bots)).toEqual({ names });
    },
  );

  test("another agent alone, right after the agent's own question, may be its answer", async () => {
    const { bots, before } = team(["U0BOT"], "Which bot?");
    const question = "Which bot?";
    // No word beside the mention, or one.
    for (const [body, names] of [
      ["<@U0NEXT>", "bare_answer"],
      ["*<@U0NEXT|next>*!\n&gt; Which bot?", "bare_answer"],
      ["<@U0NEXT> please", "answer"],
      ["<@U0NEXT> 로", "answer"],
      ["<@U0NEXT> 2", "answer"],
    ] as const) {
      expect(await namedInPost(post(body), bots)).toEqual({ names, question });
    }
    expect(before).toHaveLength(5);
    // Asked of no other post.
    for (const body of ["<@U0ANN>", "hi", "<@U0GONE>", "<@U0NEXT> <@U0BOT>"]) {
      await namedInPost(post(body), bots);
    }
    expect(before).toEqual(Array(5).fill("2.0"));
  });

  test("asks Slack of each account once", async () => {
    const { bots, asked } = team();
    await namedInPost(post("<@U0NEXT> <@U0APP> <@U0APP>"), bots);
    expect(asked).toEqual(["U0NEXT", "U0APP"]);
  });

  test("with the agent's own bot user not known, no post is said to leave it out", async () => {
    const { bots, asked } = team([]);
    expect(await namedInPost(post("<@U0NEXT> and you?"), bots)).toEqual({
      names: "none",
    });
    expect(asked).toEqual([]);
  });
});

describe("whether a text ends as a question", () => {
  test.each([
    "Which bot?",
    "어느 봇으로 할까요?",
    "どのボットにしますか？",
    "*Which bot?*",
    "He asked “which?”",
    "Which one (this or that?)\n",
  ])("%s: it does", (text) => {
    expect(endsAsking(text)).toBe(true);
  });

  test.each([
    "",
    "Done.",
    "Which bot? Tell me.",
    "Which bot?\n- one\n- two",
    "어느 봇으로 할지 알려 주세요",
    "https://example.com/?q=1",
  ])("%s: it does not", (text) => {
    expect(endsAsking(text)).toBe(false);
  });
});
