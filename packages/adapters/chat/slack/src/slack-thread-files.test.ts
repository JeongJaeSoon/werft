import { expect, test } from "bun:test";
import type {
  SlackChannelSharing,
  SlackUnheardReason,
} from "@werft-ai/contracts";
import type { SessionThread } from "@werft-ai/platform";
import {
  SlackApiError,
  SlackRateLimitedError,
  type SlackThreadMessage,
} from "./slack-config-api.ts";
import { createSlackThreadFiles } from "./slack-thread-files.ts";

const THREAD: SessionThread = {
  workspaceId: "w-1",
  agentId: "agent-1",
  teamId: "T0ACME",
  channelId: "C0OPS",
  threadTs: "100.0",
  dm: false,
  turn: 2,
};

const file = (id: string) => ({ id, name: `${id}.xlsx` });

function readerOf(options: {
  pages?: (SlackThreadMessage[] | Error)[];
  sharing?: SlackChannelSharing | null;
  unheard?: Record<string, SlackUnheardReason>;
  token?: null;
}) {
  const asked: string[] = [];
  const pages = options.pages ?? [];
  const reader = createSlackThreadFiles({
    slack: {
      async threadReplies(_token, { cursor }) {
        const page = Number(cursor ?? 0);
        asked.push(`page ${page}`);
        const messages = pages[page] ?? [];
        if (messages instanceof Error) throw messages;
        return {
          messages,
          nextCursor: page + 1 < pages.length ? String(page + 1) : null,
        };
      },
      botUserOf: async () => "U0BOT",
    },
    audience: {
      async channelSharing() {
        asked.push("sharing");
        return options.sharing === undefined ? "internal" : options.sharing;
      },
      authorUnheardReason: async ({ slackUserId }) =>
        options.unheard?.[slackUserId] ?? null,
    },
    botToken: async () => (options.token === null ? null : "bot"),
    logger: { warn: () => {} },
  });
  return { reader, asked };
}

test("a thread's files are listed page by page, each with who posted it", async () => {
  const { reader } = readerOf({
    pages: [
      [
        { ts: "100.0", user: "U1", text: "here", files: [file("F1")] },
        { ts: "101.0", user: "U2", text: "thanks" },
      ],
      [{ ts: "102.0", user: "U2", text: "", files: [file("F2"), file("F3")] }],
    ],
  });
  expect(await reader.read(THREAD)).toEqual({
    files: [
      { ...file("F1"), post: { ts: "100.0", slackUserId: "U1" } },
      { ...file("F2"), post: { ts: "102.0", slackUserId: "U2" } },
      { ...file("F3"), post: { ts: "102.0", slackUserId: "U2" } },
    ],
    closed: 0,
    more: false,
  });
});

test("[보안] a file of a guest, an outsider, a person not told of or a bot is counted, never named", async () => {
  const from = (user: string, id: string): SlackThreadMessage => ({
    ts: `10${id.slice(1)}.0`,
    user,
    text: "",
    files: [file(id)],
  });
  const { reader } = readerOf({
    pages: [
      [
        from("U0GUEST", "F1"),
        from("U0THEIRS", "F2"),
        from("U0UNKNOWN", "F3"),
        { ...from("U0BOT", "F4"), botId: "B1" },
        from("U1", "F5"),
      ],
    ],
    unheard: {
      U0GUEST: "guest_author",
      U0THEIRS: "external_author",
      U0UNKNOWN: "audience_unconfirmed",
    },
  });
  const read = await reader.read(THREAD);
  expect(read?.files.map(({ id }) => id)).toEqual(["F5"]);
  expect(read?.closed).toBe(4);
  expect(JSON.stringify(read)).not.toContain("F1");
});

test("a post's files past the 20th are counted as closed", async () => {
  const files = Array.from({ length: 21 }, (_, n) => file(`F${n}`));
  const { reader } = readerOf({
    pages: [[{ ts: "100.0", user: "U1", text: "", files }]],
  });
  const read = await reader.read(THREAD);
  expect(read?.files).toHaveLength(20);
  expect(read?.closed).toBe(1);
});

test("[보안] no file of a channel that is shared, or may be, is looked at", async () => {
  for (const sharing of ["external", null] as const) {
    const { reader, asked } = readerOf({ sharing, pages: [[]] });
    expect(await reader.read(THREAD)).toBeNull();
    expect(asked).toEqual(["sharing"]);
  }
  // Nobody else can share a one-to-one DM.
  const dm = readerOf({ sharing: null, pages: [[]] });
  expect(await dm.reader.read({ ...THREAD, dm: true })).toEqual({
    files: [],
    closed: 0,
    more: false,
  });
});

test("a thread Slack does not give is no empty one", async () => {
  for (const refused of [
    new SlackRateLimitedError("conversations.replies", 3),
    new SlackApiError("conversations.replies", "thread_not_found", true),
  ]) {
    const { reader } = readerOf({ pages: [[], refused] });
    expect(await reader.read(THREAD)).toBeNull();
  }
  expect(await readerOf({ token: null }).reader.read(THREAD)).toBeNull();
});

test("a thread longer than is looked through says so", async () => {
  const { reader, asked } = readerOf({ pages: Array(12).fill([]) });
  expect(await reader.read(THREAD)).toMatchObject({ more: true });
  expect(asked).toHaveLength(11);
});
