import { describe, expect, test } from "bun:test";
import { namedInPost } from "./named-in-post.ts";

/** U0BOT is the agent, U0NEXT another agent, U0APP another app's bot. */
function team(own: readonly string[] = ["U0BOT"]) {
  const asked: string[] = [];
  return {
    asked,
    bots: {
      own,
      known: ["U0BOT", "U0NEXT"],
      isBot: async (id: string) => {
        asked.push(id);
        return id === "U0APP";
      },
    },
  };
}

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
  ] as const)("%s", async (_name, body, named) => {
    expect(await namedInPost(body, team().bots)).toBe(named);
  });

  test("asks Slack only of ids it does not know, each once", async () => {
    const { bots, asked } = team();
    await namedInPost("<@U0NEXT> <@U0APP> <@U0APP>", bots);
    expect(asked).toEqual(["U0APP"]);
  });

  test("with the agent's own bot user not known, no post is said to leave it out", async () => {
    const { bots, asked } = team([]);
    expect(await namedInPost("<@U0NEXT> and you?", bots)).toBe("none");
    expect(asked).toEqual([]);
  });
});
