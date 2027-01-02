import { describe, expect, test } from "bun:test";
import type {
  SurfaceCardClaim,
  SurfaceCardSettleStore,
  SurfaceOutboxClaim,
  SurfacePostFoot,
} from "@werft-ai/platform";
import { createRowDelivery } from "./outbox-delivery.ts";
import { settleSlackCards } from "./slack-card-settle.ts";
import { createSlackPostFoot } from "./slack-post-foot.ts";

const NONE: SurfacePostFoot = {
  rendered: "foot:none",
  waits: null,
  questionTs: null,
  progressTs: null,
  unreadFiles: 0,
  asked: null,
  opensSession: null,
  answers: null,
};
const PROGRESS = "100.000200";
const QUESTION = "100.000500";
const WAITS: SurfacePostFoot = {
  rendered: "foot:wait:question:U1@100.000500",
  waits: { for: "question", personName: "Kim <!channel>" },
  questionTs: QUESTION,
  progressTs: PROGRESS,
  unreadFiles: 0,
  asked: null,
  opensSession: null,
  answers: null,
};
const asked = {
  slackUserId: "U0MINJI",
  state: "asked",
  alone: false,
} as const;
const logger = { info: () => {}, warn: () => {} };
const link = (ts: string) =>
  `https://acme.slack.com/archives/C0ROOM1/p${ts.replace(".", "")}?thread_ts=100.000100&cid=C0ROOM1`;

const footOf = (said: SurfacePostFoot | null, permalink?: () => never) =>
  createSlackPostFoot({
    posts: { postFoot: async () => said },
    slack: { permalink: permalink ?? (async (_token, at) => link(at.ts)) },
    consoleOrigin: "https://console.example",
    logger,
  });
const read = (said: SurfacePostFoot | null, permalink?: () => never) =>
  footOf(said, permalink)(
    { id: "row-1", channelId: "C0ROOM1", locale: "ko" },
    crypto.randomUUID(),
  );

describe("the line under a post", () => {
  test("names who is waited for and leads to the question", async () => {
    expect((await read(WAITS))?.foot).toEqual({
      text: "Kim &lt;!channel&gt; 님 답 기다림",
      link: { url: link(QUESTION), label: "질문 보기" },
    });
  });

  test("names nobody where the store gives no name", async () => {
    const nameless = { ...WAITS, waits: { for: "question", personName: null } };
    expect((await read(nameless as SurfacePostFoot))?.foot?.text).toBe(
      "답 기다림",
    );
  });

  test("leads to the progress message otherwise, and is not there without one", async () => {
    const progress = { url: link(PROGRESS), label: "진행 글 보기" };
    expect((await read({ ...NONE, progressTs: PROGRESS }))?.foot).toEqual({
      text: "",
      link: progress,
    });
    // The question's own post is not up yet.
    expect((await read({ ...WAITS, questionTs: null }))?.foot?.link).toEqual(
      progress,
    );
    expect((await read(NONE))?.foot).toBeNull();
    expect(await read(null)).toBeNull();
  });

  test("counts the files that could not be read, where no progress message does", async () => {
    const two = { ...WAITS, unreadFiles: 2 };
    expect((await read({ ...two, progressTs: null }))?.foot?.text).toBe(
      "Kim &lt;!channel&gt; 님 답 기다림 · 파일 2개를 읽지 못함",
    );
    expect((await read(two))?.foot?.text).toBe(
      "Kim &lt;!channel&gt; 님 답 기다림",
    );
    // No line is added for it alone: the agent's answer says it.
    expect((await read({ ...NONE, unreadFiles: 2 }))?.foot).toBeNull();
  });

  test("says whose decision the work waits for, and how the rest of it came out, with nothing of what for or why", async () => {
    const progress = { url: link(PROGRESS), label: "진행 글 보기" };
    expect((await read({ ...NONE, asked }))?.foot).toEqual({
      text: "⏳ <@U0MINJI> 님의 확인을 기다리고 있습니다.",
    });
    const stopped = { ...asked, state: "stopped" } as const;
    const said = await read({ ...NONE, asked: stopped, progressTs: PROGRESS });
    expect(said?.foot).toEqual({
      text: "🛑 나머지 작업이 중단되었습니다.",
      link: progress,
    });
    // A question the work waits for is said first.
    expect((await read({ ...WAITS, asked }))?.foot?.text).toBe(
      "Kim &lt;!channel&gt; 님 답 기다림",
    );
  });

  test("opens the work on the web under the thread's first answer, after what it says otherwise", async () => {
    const web = {
      url: "https://console.example/sessions/session-1",
      label: "웹에서 열기",
    };
    const first = { ...NONE, opensSession: "session-1" };
    expect((await read(first))?.foot).toEqual({ text: "", web });
    expect(
      (await read({ ...first, progressTs: PROGRESS }))?.foot,
    ).toMatchObject({ link: { label: "진행 글 보기" }, web });
  });

  test("goes on with a link of its own when Slack gives none", async () => {
    const refused = () => {
      throw new Error("unreachable");
    };
    expect((await read(WAITS, refused))?.foot?.link?.url).toBe(
      "https://slack.com/archives/C0ROOM1/p100000500",
    );
  });
});

const ROW = {
  id: "row-1",
  workspaceId: "workspace-1",
  appId: "app-1",
  sessionId: "session-1",
  channelId: "C0ROOM1",
  threadTs: "100.000100",
  dedupeKey: "reply:session-1:4",
  kind: "reply",
  surfaceUserId: null,
  conversationScope: null,
  body: { text: "Added it to the **PR**.", locale: "ko" },
} as unknown as SurfaceOutboxClaim;

type Edit = { text: string; blocks: unknown[] };

test("a reply carries the line as it is sent, and is drawn the same with the line it has later", async () => {
  const posts: Edit[] = [];
  const delivery = createRowDelivery({
    slack: {
      postMessage: async (_token: string, input: Edit) => {
        posts.push(input);
        return {
          httpStatus: 200,
          retryAfterHeader: null,
          body: { ok: true, ts: "100.000900" },
        };
      },
    } as never,
    botToken: async () => crypto.randomUUID(),
    consoleOrigin: null,
    foot: footOf({ ...WAITS, opensSession: "session-1" }),
  });
  const aiLabel = { requestedBy: "Kim", askedAbove: true } as const;
  await delivery.direct({
    row: ROW,
    attempts: 1,
    begin: async () => ({ agentName: "Pay", title: null, aiLabel }),
  } as never);
  const said = { type: "section" };
  expect(posts[0]?.blocks).toMatchObject([said, { type: "context" }]);
  const under = JSON.stringify(posts[0]?.blocks[1]);
  expect(under).toContain("님 답 기다림 · <");
  expect(under).toContain(
    "|질문 보기> · <https://console.example/sessions/session-1|웹에서 열기>",
  );

  const edits = await redrawn({ said: { ...NONE, progressTs: PROGRESS } });
  expect(edits.edits).toHaveLength(1);
  expect(edits.edits[0]?.blocks[0]).toEqual(posts[0]?.blocks[0]);
  const later = JSON.stringify(edits.edits[0]);
  expect(later).toContain("|진행 글 보기>");
  expect(later).not.toContain("기다림");
});

test("an answer in a thread shows the words of the talk it answers above it, as words alone", async () => {
  const answers = "and the logs\n```\n<!channel> please";
  const { edits } = await redrawn({ said: { ...NONE, answers } });
  const [said] = edits[0]?.blocks as { text: { text: string } }[];
  const [quote, ...answer] = (said?.text.text ?? "").split("\n");
  expect(quote).toBe("> and the logs ' please");
  expect(answer.join("\n").trim()).toBe("Added it to the *PR*.");

  const long = { ...NONE, answers: "logs ".repeat(400) };
  const cut = (await redrawn({ said: long })).edits[0]?.text ?? "";
  expect(cut).toContain("…\n");
  expect(cut.length).toBeLessThan(400);
});

test("a redrawn answer a person asked for stays open; one nobody asked for may be folded, a table's words alike", async () => {
  const words = "said ".repeat(500).trim();
  for (const text of [words, `${words}\n\n| a |\n| - |\n| 1 |`]) {
    for (const [body, expand] of [
      [{ text }, true],
      [{ text, unasked: true as const }, undefined],
    ] as const) {
      const { edits } = await redrawn({ said: NONE, claim: { body } });
      const [first] = edits[0]?.blocks as { type: string; expand?: true }[];
      expect(first?.type).toBe("section");
      expect(first?.expand).toBe(expand);
    }
  }
});

/** What one pass does to a sent reply whose line is owed a redraw. */
async function redrawn(input: {
  said: SurfacePostFoot | null;
  claim?: Partial<SurfaceCardClaim>;
  may?: "yes" | "no" | "unknown";
}) {
  const edits: Edit[] = [];
  const removed: string[] = [];
  const ends: unknown[] = [];
  const due = [
    {
      ...ROW,
      claimToken: crypto.randomUUID(),
      messageTs: "100.000900",
      rendered: WAITS.rendered,
      uncertainRev: 0,
      uncertain: false,
      inherited: false,
      attempts: 0,
      reply: true,
      aiLabel: { requestedBy: "Kim", askedAbove: true },
      ...input.claim,
    } as unknown as SurfaceCardClaim,
  ];
  await settleSlackCards({
    store: {
      expireInflight: async () => 0,
      markDue: async () => 0,
      claim: async () => due.splice(0),
      beginSend: async () => new Date(),
      finish: async (_: unknown, sent: { rendered: string }) => {
        ends.push(sent.rendered);
        return true;
      },
      skip: async () => ends.push("skipped"),
      abandon: async (_: unknown, code: string) => ends.push(code),
      defer: async () => ends.push("deferred"),
    } as unknown as SurfaceCardSettleStore,
    slack: {
      updateMessage: async (_token, edit) => {
        edits.push(edit);
      },
      removeMessage: async (_token, { ts }) => {
        removed.push(ts);
      },
    },
    botToken: async () => crypto.randomUUID(),
    logger,
    foot: footOf(input.said),
    mayTell: async () => input.may ?? "yes",
    batchSize: 1,
    deadline: Date.now() + 1000,
  });
  return { edits, ends, removed };
}

describe("a reply that only said the work waits for its person", () => {
  const WAITING = "<@U0MINJI> 님의 확인을 기다리고 있습니다.";
  const alone = (state: NonNullable<SurfacePostFoot["asked"]>["state"]) => ({
    ...NONE,
    rendered: `foot:ask:${state}` as SurfacePostFoot["rendered"],
    asked: { ...asked, state, alone: true },
    progressTs: PROGRESS,
  });

  test("says that in Werft's words and nothing of the model's, as it is sent", async () => {
    const posts: Edit[] = [];
    const delivery = createRowDelivery({
      slack: {
        postMessage: async (_token: string, input: Edit) => {
          posts.push(input);
          return {
            httpStatus: 200,
            retryAfterHeader: null,
            body: { ok: true, ts: "100.000900" },
          };
        },
      } as never,
      botToken: async () => crypto.randomUUID(),
      consoleOrigin: null,
      foot: footOf(alone("asked")),
    });
    await delivery.direct({
      row: ROW,
      attempts: 1,
      begin: async () => ({ agentName: "Pay", title: null }),
    } as never);
    expect(posts).toHaveLength(1);
    expect(posts[0]?.text).toBe(WAITING);
    expect(posts[0]?.blocks).toHaveLength(1);
    expect(JSON.stringify(posts[0])).not.toContain("Added it");
  });

  test.each([
    ["working", "작업하고 있습니다."],
    [
      "kept_private",
      "작업을 완료했습니다.\n결과는 <@U0MINJI> 님에게만 전달했습니다.",
    ],
    ["no_reply", "작업을 완료했습니다.\n따로 남긴 답변은 없습니다."],
    [
      "post_failed",
      "작업을 완료했습니다.\nSlack 오류로 결과를 올리지 못했습니다.",
    ],
    ["unposted", "작업을 완료했습니다.\n결과는 올리지 못했습니다."],
    ["not_started", "작업을 시작하지 않았습니다."],
    ["failed", "작업을 완료하지 못했습니다."],
    ["stopped", "작업이 중단되었습니다."],
  ] as const)("is drawn again as %s", async (state, text) => {
    const drawn = await redrawn({ said: alone(state) });
    expect(drawn.removed).toEqual([]);
    expect(drawn.edits.map((edit) => edit.text)).toEqual([text]);
  });

  test("is taken away once the answer is in the thread", async () => {
    expect(await redrawn({ said: alone("posted") })).toEqual({
      edits: [],
      ends: ["foot:ask:posted"],
      removed: ["100.000900"],
    });
  });
});

const TOLD = { channels: ["C0OTHER"] } as unknown as NonNullable<
  SurfaceCardClaim["told"]
>;

test("[보안] a reply is not written again where its words may no longer be told", async () => {
  const left = { edits: [], ends: ["reply_withheld"], removed: [] };
  expect(
    await redrawn({ said: NONE, may: "no", claim: { told: TOLD } }),
  ).toEqual(left);
  expect(await redrawn({ said: NONE, claim: { detached: true } })).toEqual(
    left,
  );
  expect(
    await redrawn({ said: NONE, may: "unknown", claim: { told: TOLD } }),
  ).toEqual({ edits: [], ends: ["deferred"], removed: [] });
});

test("a line that says the same already is not sent again, and one of an unknown edit is", async () => {
  expect(await redrawn({ said: WAITS })).toEqual({
    edits: [],
    ends: ["skipped"],
    removed: [],
  });
  const again = await redrawn({ said: WAITS, claim: { uncertain: true } });
  expect(again.edits).toHaveLength(1);
  expect(again.ends).toEqual([WAITS.rendered]);
});
