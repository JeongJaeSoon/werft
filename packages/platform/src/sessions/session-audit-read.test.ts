import { expect, test } from "bun:test";
import type { Caller } from "../access-control/policy.ts";
import { sessionReads } from "./session-reads.ts";

const SESSION = "0b3f1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d";
const SOURCE = "0b3f1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2e";
const LINK = "https://example.slack.com/archives/C1/p1";

const turn = (channel: string, slack_permalink: string | null) => ({
  channel,
  slack_permalink,
  message: `from ${channel}`,
});

function auditRead(hiddenTitles: Set<string> | null) {
  const asked: string[][] = [];
  const reads = sessionReads(
    {
      authorization: {
        authorize: async () => ({ outcome: "allow" }),
      },
      reader: {
        listTurns: async () => ({
          // The second is a platform rerun of a Slack input: no link.
          items: [turn("slack", LINK), turn("slack", null), turn("web", null)],
          next_cursor: null,
        }),
        auditHiddenTitles: async (_owner: string, ids: string[]) => {
          asked.push(ids);
          return hiddenTitles;
        },
      },
    } as never,
    {
      detailOf: async () => ({
        title: "from slack",
        forked_from: { session_id: SOURCE, title: "source" },
        forks: [],
      }),
    } as never,
  );
  const caller = { ownerId: "w", subject: {} } as never as Caller;
  return {
    asked,
    read: reads.auditRead(caller, SESSION, { limit: 50 }),
  };
}

test("an audit read of a session leaves out Slack instructions and their titles while the setting is on", async () => {
  const { asked, read } = auditRead(new Set([SESSION]));
  const answer = await read;
  expect(asked).toEqual([[SESSION, SOURCE]]);
  expect(
    answer.turns.items.map((item) => [
      item.message,
      item.message_hidden,
      item.slack_permalink,
    ]),
  ).toEqual([
    ["", true, LINK],
    ["", true, null],
    ["from web", false, null],
  ]);
  expect(answer.title_hidden).toBe(true);
  expect(answer.session.title).toBeNull();
  expect(answer.session.forked_from?.title).toBe("source");
});

test("with the setting off an audit read of a session shows it all", async () => {
  const answer = await auditRead(null).read;
  expect(answer.turns.items.map((item) => item.message)).toEqual([
    "from slack",
    "from slack",
    "from web",
  ]);
  expect(answer.title_hidden).toBe(false);
  expect(answer.session.title).toBe("from slack");
});
