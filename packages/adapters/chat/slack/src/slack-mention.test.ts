import { expect, test } from "bun:test";
import { mentionsBot } from "./slack-mention.ts";

const BOT = "U0BOT";

test("a mention of the bot, with or without a display name, anywhere in the text", () => {
  for (const text of [
    "<@U0BOT>",
    "<@U0BOT> hi",
    "hi <@U0BOT>",
    "hi <@U0BOT|notes> there",
    "<@U2> and <@U0BOT>",
  ]) {
    expect([text, mentionsBot(text, BOT)]).toEqual([text, true]);
  }
});

test("a user whose id begins with the bot's is not the bot", () => {
  for (const text of [
    "<@U0BOTX>",
    "<@U0BOTX> hi",
    "<@U0BOTX|kim> hi",
    "<@U0BOT2> and <@U0BOTX>",
  ]) {
    expect([text, mentionsBot(text, BOT)]).toEqual([text, false]);
  }
});

test("what only looks like a mention is not one", () => {
  for (const text of [
    "",
    "U0BOT",
    "@U0BOT",
    "<U0BOT>",
    "<@U0BO>",
    "<@U0BOT",
    "&lt;@U0BOT&gt; typed out",
    "<@u0bot>",
  ]) {
    expect([text, mentionsBot(text, BOT)]).toEqual([text, false]);
  }
});
