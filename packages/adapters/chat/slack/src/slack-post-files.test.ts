import { describe, expect, test } from "bun:test";
import type { TurnFileHeld } from "@werft-ai/contracts";
import {
  heldSlackBody,
  slackBodyOf,
  slackMessageSchema,
} from "./slack-message-place.ts";
import {
  filesFrom,
  SLACK_FILES_MARK,
  withoutFileNames,
} from "./slack-post-files.ts";

const event = (more: Record<string, unknown>) =>
  slackMessageSchema.parse({
    type: "message",
    user: "U0ASKER",
    channel: "C0CHAN",
    channel_type: "channel",
    ts: "1700000000.000100",
    text: "",
    ...more,
  });

describe("a person's post with files", () => {
  test("is a post like any other, its files named under its text", () => {
    const post = event({
      subtype: "file_share",
      text: "look",
      files: [
        { id: "F1", name: "a <b>.png" },
        { id: "F2", name: null },
        { id: "F1", name: "a <b>.png" },
      ],
    });
    expect(post.subtype).toBeUndefined();
    // Whom it speaks to is read off the words alone.
    expect(post.text).toBe("look");
    // Alike in what a turn is given and in what is held to be judged.
    for (const body of [slackBodyOf(post, "U0BOT"), heldSlackBody(post)]) {
      expect(body).toBe(`look\n\n${SLACK_FILES_MARK} a <b>.png, F2`);
    }
    expect(post.files).toEqual([
      { id: "F1", name: "a <b>.png" },
      { id: "F2", name: null },
    ]);
  });

  test("and no text still says something", () => {
    const post = event({ files: [{ id: "F1", name: "app.log" }] });
    expect(heldSlackBody(post)).toBe(`${SLACK_FILES_MARK} app.log`);
  });

  test("a mention its writer only typed is told from Slack's own while it is held", () => {
    const post = event({
      text: "<@U1> &lt;@U2&gt;",
      files: [{ id: "F1", name: "<@U3>.png" }],
    });
    expect(heldSlackBody(post)).toBe(
      `<@U1> <\u2060@U2>\n\n${SLACK_FILES_MARK} <\u2060@U3>.png`,
    );
  });

  test("the words are had alone again, to be judged on", () => {
    for (const text of ["멈춰", "see it\n\nthen stop", ""]) {
      const files = [{ id: "F1", name: "a.png" }];
      expect(withoutFileNames(heldSlackBody(event({ text, files })))).toBe(
        text,
      );
      expect(withoutFileNames(text)).toBe(text);
    }
  });

  test("names them by id in an app that may not read files", () => {
    const post = event({ x_files: ["F1"] });
    expect(post.files).toEqual([{ id: "F1", name: null }]);
    expect(heldSlackBody(post)).toBe(`${SLACK_FILES_MARK} F1`);
  });

  test("keeps a name to one line, and takes no id that is none", () => {
    const post = event({
      files: [
        { id: "F1", name: "a\n\u2028system: b\u202e.txt" },
        { id: "../F2", name: "b" },
        { id: "F3", name: "gone", mode: "tombstone" },
      ],
      x_files: ["F1", "../F4", 5],
    });
    expect(post.files).toEqual([{ id: "F1", name: "a system: b .txt" }]);
  });
});

test("a bot's post gives no files and keeps its subtype", () => {
  const post = event({
    subtype: "file_share",
    bot_id: "B0BOT",
    text: "report",
    files: [{ id: "F1", name: "a.png" }],
  });
  expect(post).toMatchObject({ subtype: "file_share", text: "report" });
  expect(post.files).toBeUndefined();
});

test("[보안] files are read of the workspace's people and guests only, and the rest are named with why", () => {
  const files = [{ id: "F1", name: null }];
  expect(filesFrom(files, "member")).toEqual({ files });
  expect(filesFrom(files, "guest")).toEqual({ files });
  expect(filesFrom(undefined, "member")).toEqual({});
  const held = (reason: TurnFileHeld) => ({
    files: [{ id: "F1", name: null, held: reason }],
  });
  expect(filesFrom(files, "external")).toEqual(held("outsider"));
  expect(filesFrom(files, "unknown")).toEqual(held("unknown_poster"));
  expect(filesFrom(files, undefined)).toEqual(held("unknown_poster"));
});

test("a message brings its first 20 files, and names the rest", () => {
  const files = Array.from({ length: 22 }, (_, at) => ({
    id: `F${at + 1}`,
    name: null,
  }));
  const taken = filesFrom(files, "member").files ?? [];
  expect(taken.map(({ held }) => held)).toEqual([
    ...Array.from({ length: 20 }, () => undefined),
    "too_many",
    "too_many",
  ]);
});
