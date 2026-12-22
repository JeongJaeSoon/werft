import { expect, test } from "bun:test";
import type { Caller } from "../access-control/policy.ts";
import { sessionReads } from "./session-reads.ts";

const SESSION = "0b3f1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d";
const SOURCE = "0b3f1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2e";
const LINK = "https://example.slack.com/archives/C1/p1";

const turn = (
  channel: string,
  slack_permalink: string | null,
  turn_id = "0",
) => ({
  turn_id,
  channel,
  slack_permalink,
  source_deleted_at: null as string | null,
  message: `from ${channel}`,
  terminal_reason: null,
});

// Every other read gives a turn whose Slack instruction was deleted like this.
const deletedTurn = {
  ...turn("slack", LINK, "4"),
  source_deleted_at: "2026-12-07T05:00:00.000Z",
  message: "",
};

const LINK_ITEMS = [
  turn("slack", LINK),
  // A platform rerun of a Slack input: no link.
  turn("slack", null),
  turn("web", null),
];

function auditRead(hiddenTitles: Set<string> | null, items = LINK_ITEMS) {
  const asked: string[][] = [];
  const reads = sessionReads(
    {
      authorization: {
        authorize: async () => ({ outcome: "allow" }),
      },
      reader: {
        listTurns: async () => ({ items, next_cursor: null }),
        auditDeletedTexts: async (
          _owner: string,
          _session: string,
          ids: string[],
        ) =>
          new Map(
            ids.map((id) => [
              id,
              { message: "deleted in Slack", terminal_reason: "because" },
            ]),
          ),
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

test("an audit read shows what Slack deleted, unless the setting hides it", async () => {
  const shown = await auditRead(null, [deletedTurn]).read;
  expect(shown.turns.items[0]).toMatchObject({
    message: "deleted in Slack",
    terminal_reason: "because",
    source_deleted_at: deletedTurn.source_deleted_at,
  });
  const hidden = await auditRead(new Set(), [deletedTurn]).read;
  expect(hidden.turns.items[0]).toMatchObject({
    message: "",
    message_hidden: true,
    terminal_reason: "because",
  });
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
