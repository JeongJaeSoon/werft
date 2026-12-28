import { expect, test } from "bun:test";
import { withEditedText } from "./slack-edited-text.ts";

const BOT = "U0BOT";
const at = new Date("2026-12-27T00:00:00.000Z");

const edited = (event: Record<string, unknown>, text: string) =>
  withEditedText({ event_id: "Ev1", event }, { text, at }, BOT);

const mention = {
  type: "app_mention",
  channel: "C0CHAN",
  ts: "1.2",
  user: "U0P",
  text: `<@${BOT}> do this`,
  blocks: [{ type: "rich_text", elements: ["do this"] }],
};

test("a mention kept by the edit stays one, with the edited text alone", () => {
  expect(edited(mention, `<@${BOT}> do that`)).toEqual({
    payload: {
      event_id: "Ev1",
      event: {
        type: "app_mention",
        channel: "C0CHAN",
        ts: "1.2",
        user: "U0P",
        text: `<@${BOT}> do that`,
        text_edited_at: at.toISOString(),
      },
    },
    stopWord: false,
  });
});

test("a mention the edit took away is a plain message", () => {
  expect(edited(mention, "never mind").payload.event.type).toBe("message");
});

test("whether the message stops work is read from the edited text", () => {
  expect(edited(mention, `<@${BOT}> stop`).stopWord).toBe(true);
  expect(
    edited({ ...mention, text: `<@${BOT}> stop` }, `<@${BOT}> go on`).stopWord,
  ).toBe(false);
  expect(
    edited({ ...mention, bot_id: "B0OTHER" }, `<@${BOT}> stop`).stopWord,
  ).toBe(false);
});
