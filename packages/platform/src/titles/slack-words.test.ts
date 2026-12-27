import { expect, test } from "bun:test";
import {
  readableSlackText,
  slackTextWithoutNames,
  unnamedInTitle,
} from "./slack-words.ts";

const read = (text: string) =>
  readableSlackText(
    text,
    {
      person: async (id) => (id === "U0MINA" ? "Mina" : null),
      channel: async (id) => (id === "C0OPEN" ? "general" : null),
    },
    unnamedInTitle,
  );

test.each([
  ["<@U0MINA> <@U0LABEL|jun> <@U0NONE>", "@Mina @jun @…"],
  ["<#C0OPEN|old-name> <#C0PRIVATE|secret>", "#general #…"],
  ["<!here> <!subteam^S0TEAM|@design> <!subteam^S0TEAM>", "@here @design @…"],
  ["<https://example.com/x>", "https://example.com/x"],
  ["<https://example.com|example.com>", "https://example.com"],
  ["<mailto:a@example.com|a@example.com>", "a@example.com"],
  ["<!date^1700000000^{date}|Nov 14>", "Nov 14"],
  ["Map<string, U> and <div> a < b", "Map<string, U> and <div> a < b"],
])("%s", async (text, shown) => {
  expect(await read(text)).toBe(shown);
});

test("the title's model is shown no name Slack wrote beside a channel", async () => {
  expect(await slackTextWithoutNames("Move it to <#C0PRIVATE|secret>")).toBe(
    "Move it to #…",
  );
});
