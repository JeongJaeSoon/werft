import { describe, expect, test } from "bun:test";
import { parseSlackChannelId } from "./team-channel.ts";

describe("the channel id a person pasted", () => {
  test.each([
    ["a channel id", "C0123ABCD", "C0123ABCD"],
    ["a private channel's id", "G0123ABCD", "G0123ABCD"],
    ["an id with spaces around it", "  C0123ABCD  ", "C0123ABCD"],
    [
      "a link Slack's Copy link gives",
      "https://acme.slack.com/archives/C0123ABCD",
      "C0123ABCD",
    ],
    [
      "a link with a trailing slash",
      "https://acme.slack.com/archives/C0123ABCD/",
      "C0123ABCD",
    ],
    [
      "a link with a query",
      "https://acme.slack.com/archives/C0123ABCD?x=1",
      "C0123ABCD",
    ],
    [
      "a link with a fragment",
      "https://acme.slack.com/archives/C0123ABCD#top",
      "C0123ABCD",
    ],
  ])("%s names its channel", (_label, text, id) => {
    expect(parseSlackChannelId(text)).toBe(id);
  });

  test.each([
    ["a channel's name", "general"],
    ["a name with its hash", "#general"],
    ["a direct message", "D0123ABCD"],
    ["a lower case id", "c0123abcd"],
    ["a half id", "C01"],
    ["an empty text", ""],
    // The id has to end where a path segment ends: a longer word after it is
    // another id, or none.
    [
      "a link whose id runs on into other letters",
      "https://acme.slack.com/archives/C0123ABCD-x",
    ],
    [
      "a link whose id runs on into a word",
      "https://acme.slack.com/archives/C0123ABCDextra!",
    ],
  ])("%s names none", (_label, text) => {
    expect(parseSlackChannelId(text)).toBeNull();
  });
});
