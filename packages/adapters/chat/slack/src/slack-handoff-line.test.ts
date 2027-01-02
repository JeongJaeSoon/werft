import { describe, expect, test } from "bun:test";
import {
  HANDOFF_BUDGET_ENDS,
  type HandoffFailure,
  type HandoffId,
  type HandoffMessageKind,
  type SessionId,
  SLACK_HANDOFF_MESSAGES,
  SLACK_INTERACTION_ACTIONS,
  type SlackBlockActionsPayload,
  USER_LOCALE_VALUES,
} from "@werft-ai/contracts";
import {
  type HandoffLine,
  type HandoffLineWork,
  SURFACE_PROGRESS_STOPPED_CODE,
} from "@werft-ai/platform";
import { createRowDelivery } from "./outbox-delivery.ts";
import {
  createHandoffPress,
  type HandoffPress,
  slackHandoffLineBlocks,
  slackHandoffWindow,
} from "./slack-handoff-line.ts";

/** The calls an edit of a post that is gone from Slack comes to. */
async function editOfLost(
  kind: "handoff_line" | "progress",
  error = "message_not_found",
  blocks?: Record<string, unknown>[],
) {
  const calls: string[] = [];
  const edits: unknown[] = [];
  const answer = (method: string, body: object) => async () => {
    calls.push(method);
    return { httpStatus: 200, retryAfterHeader: null, body };
  };
  const ts = "1700000000.000150";
  const outcome = await createRowDelivery({
    slack: {
      postMessage: answer("chat.postMessage", { ok: true, ts }),
      postEphemeral: answer("chat.postEphemeral", { ok: true, ts }),
      editMessage: (_token, edit) => {
        edits.push(edit.blocks);
        // Text with no block in it is not what Slack refuses blocks for.
        const taken = error === "invalid_blocks" && !edit.blocks?.length;
        const body = taken ? { ok: true, ts } : { ok: false, error };
        return answer("chat.update", body)();
      },
      userImage: async () => null,
    },
    botToken: async () => crypto.randomUUID(),
    consoleOrigin: null,
  }).direct({
    row: {
      id: "row",
      claimToken: crypto.randomUUID(),
      attempts: 1,
      workspaceId: "ws",
      agentId: "agent",
      appId: "app",
      installationId: "installation",
      kind,
      channelId: "C0ROOM1",
      threadTs: "1700000000.000100",
      surfaceUserId: null,
      sessionId: null,
      sessionLinkId: null,
      body: {
        text: "Numbers is at it",
        locale: "en",
        ...(blocks && { blocks }),
      },
      dedupeKey: `${kind}:1`,
      progressKey: "one",
    },
    attempts: 1,
    begin: async () =>
      ({
        agentName: "Planner",
        taskTitle: null,
        progress: { ts, reposted: false },
      }) as never,
  });
  return { calls, edits, outcome };
}

test("[보안] a line gone from Slack is not put up again, as another message that is edited is", async () => {
  expect(await editOfLost("handoff_line")).toMatchObject({
    calls: ["chat.update"],
    outcome: { kind: "failed", code: SURFACE_PROGRESS_STOPPED_CODE },
  });
  expect((await editOfLost("progress")).calls).toEqual([
    "chat.update",
    "chat.postMessage",
  ]);
});

test("[보안] a line whose blocks Slack refuses keeps none it had, as its text alone goes up", async () => {
  const blocks = [{ type: "divider" }];
  const { edits, outcome } = await editOfLost(
    "handoff_line",
    "invalid_blocks",
    blocks,
  );
  expect(outcome.kind).toBe("sent");
  expect(edits).toEqual([blocks, []]);
});

const LINE = crypto.randomUUID();
const SESSION = crypto.randomUUID() as SessionId;
const words = SLACK_HANDOFF_MESSAGES.en;

const said = (kind: HandoffMessageKind, text: string | null) => ({
  kind,
  text,
});

const work = (over: Partial<HandoffLineWork> = {}): HandoffLineWork => ({
  id: crypto.randomUUID() as HandoffId,
  receiverId: crypto.randomUUID(),
  receiverName: "Numbers",
  standing: "handed",
  readable: true,
  title: "The third quarter",
  failure: null,
  sessionId: SESSION,
  messages: [said("request", "Add up the sales.")],
  ...over,
});

/** As the store hands on work a reader may not see. */
const closed = (over: Partial<HandoffLineWork> = {}) =>
  work({
    readable: false,
    title: null,
    sessionId: null,
    messages: [said("request", null)],
    ...over,
  });

const lineOf = (...works: HandoffLineWork[]): HandoffLine => ({
  giverName: "Planner",
  askerName: "Kim",
  works,
});

type Task = {
  task_id: string;
  title: string;
  status: string;
  details?: { elements: { elements: { text: string }[] }[] };
  sources?: { type: string; url: string; text: string }[];
};

function drawn(line: HandoffLine) {
  const [plan, ...rest] = slackHandoffLineBlocks({
    locale: "en",
    line,
    lineId: LINE,
    consoleOrigin: "https://werft.example",
  }) as [
    { type: string; block_id: string; title: string; tasks: Task[] },
    ...{ type: string; elements: Record<string, unknown>[] }[],
  ];
  return { plan, rest };
}

const wordsOf = (task: Task | undefined) =>
  task?.details?.elements
    .flatMap(({ elements }) => elements.map(({ text }) => text))
    .join("");

describe("the line of handed-on work as Slack draws it", () => {
  test("is a plan block that says to whom it went, and what was said under it", () => {
    const { plan, rest } = drawn(lineOf(work()));
    expect(plan).toMatchObject({
      type: "plan",
      title: "Work handed to Numbers · 1 message",
    });
    // No row says that it goes on: it may as well wait for an approval.
    expect(plan.tasks).toMatchObject([
      {
        title: "Handed to Numbers: The third quarter",
        status: "complete",
        sources: [
          {
            type: "url",
            url: `https://werft.example/sessions/${SESSION}`,
            text: "View session",
          },
        ],
      },
    ]);
    expect(wordsOf(plan.tasks[0])).toBe("Add up the sales.");
    expect(rest).toEqual([]);
  });

  // Slack closes a plan an edit gives a new ID, whoever has it open.
  test("keeps its ID and those of its rows, whatever is edited and whichever agents are in it", () => {
    const north = work({ receiverName: "North" });
    const south = work({ receiverName: "South" });
    const idsOf = (...works: HandoffLineWork[]) => {
      const { plan } = drawn(lineOf(...works));
      return {
        plan: plan.block_id,
        rows: plan.tasks.map(({ task_id }) => task_id),
      };
    };
    const first = idsOf(north, south);
    const [ofNorth, ofSouth] = first.rows as [string, string];
    expect(ofNorth).not.toBe(ofSouth);

    const answered = {
      ...north,
      standing: "failed" as const,
      failure: "failed" as const,
      messages: [...north.messages, said("question", "Which quarter?")],
    };
    const later = idsOf(answered, south);
    expect(later.plan).toBe(first.plan);
    expect(later.rows).toHaveLength(4);
    expect([later.rows[0], later.rows[3]]).toEqual([ofNorth, ofSouth]);

    // One fewer, one more before it, and its words taken out.
    expect(idsOf(south)).toEqual({ plan: first.plan, rows: [ofSouth] });
    const more = idsOf(work(), { ...south, readable: false, sessionId: null });
    expect(more.plan).toBe(first.plan);
    expect(more.rows[1]).toBe(ofSouth);

    expect(JSON.stringify([first, later, more])).not.toContain(SESSION);
  });

  test("ends with its result, and marks what could not be done", () => {
    const done = drawn(
      lineOf(
        work({
          standing: "done",
          messages: [said("request", "Add it up."), said("result", "412.")],
        }),
      ),
    );
    expect(done.plan.title).toBe("Numbers finished the work · 2 messages");
    expect(done.plan.tasks.map(({ status }) => status)).toEqual([
      "complete",
      "complete",
    ]);
    const declined = drawn(
      lineOf(
        work({
          standing: "failed",
          messages: [said("request", "Add it up."), said("decline", "No.")],
        }),
      ),
    );
    expect(declined.plan.tasks.map(({ status }) => status)).toEqual([
      "complete",
      "error",
    ]);
  });

  test.each<[Partial<HandoffLineWork>, string]>([
    [
      { standing: "failed", failure: "not_answered" },
      "Numbers could not do the work: Nobody gave the approval or answer it needed in time.",
    ],
    [
      { standing: "stopped", failure: "stopped" },
      "Work handed to Numbers stopped: The agent's work was stopped.",
    ],
    // Its result reached nobody.
    [{ standing: "stopped" }, "Work handed to Numbers stopped"],
  ])("ends with why, where the agent did not say: %p", (over, title) => {
    for (const one of [work(over), closed(over)]) {
      expect(drawn(lineOf(one)).plan.tasks.at(-1)).toEqual({
        task_id: expect.any(String),
        title,
        status: "error",
      });
      const { blocks } = slackHandoffWindow({
        locale: "en",
        line: lineOf(one),
        consoleOrigin: "https://werft.example",
      });
      expect(JSON.stringify(blocks)).toContain(title);
    }
  });

  test.each(USER_LOCALE_VALUES)(
    "tells each way a budget ended it apart, naming no amount: %s",
    (locale) => {
      const one = work({ standing: "failed" });
      const told = [...HANDOFF_BUDGET_ENDS].map((failure) =>
        JSON.stringify(
          slackHandoffLineBlocks({
            locale,
            line: lineOf({ ...one, failure: failure as HandoffFailure }),
            lineId: "line",
            consoleOrigin: null,
          }),
        ),
      );
      expect(new Set(told).size).toBe(HANDOFF_BUDGET_ENDS.size);
      expect(told.filter((text) => /\$|USD/.test(text))).toEqual([]);
    },
  );

  test("calls nobody and links nowhere for what an agent wrote", () => {
    const { plan } = drawn(
      lineOf(
        work({
          messages: [said("request", "<!channel> <https://x.example|here>")],
        }),
      ),
    );
    // Text elements alone, which Slack shows as they are.
    expect(plan.tasks[0]?.details).toEqual({
      type: "rich_text",
      elements: [
        {
          type: "rich_text_section",
          elements: [
            { type: "text", text: "<!channel> <https://x.example|here>" },
          ],
        },
      ],
    } as never);
  });

  test("has at most fifty tasks, the last ones, and says how many are before them", () => {
    const messages = Array.from({ length: 80 }, (_, at) =>
      said("question", `question ${at}`),
    );
    const { plan } = drawn(lineOf(work({ messages })));
    expect(plan.tasks).toHaveLength(50);
    expect(plan.tasks[0]?.title).toBe(
      "31 earlier messages are in the session.",
    );
    expect(wordsOf(plan.tasks[1])).toBe("question 31");
    expect(wordsOf(plan.tasks.at(-1))).toBe("question 79");
    expect(new Set(plan.tasks.map(({ task_id }) => task_id)).size).toBe(50);
  });

  test("cuts long words, so the post is never refused whole", () => {
    const messages = Array.from({ length: 40 }, () =>
      said("question", "말".repeat(8_000)),
    );
    const { plan } = drawn(lineOf(work({ messages })));
    expect(JSON.stringify(plan).length).toBeLessThan(24_000);
    expect(wordsOf(plan.tasks[0])).toEndWith(words.cut);
  });
});

describe("[보안] a line not everyone in the channel may read", () => {
  test("says who wrote and how often, with a button and no title, word or link", () => {
    const { plan, rest } = drawn(
      lineOf(
        closed({
          standing: "asked",
          messages: [said("request", null), said("question", null)],
        }),
      ),
    );
    expect(plan.title).toBe(
      "Numbers asked a question about the work · 2 messages",
    );
    expect(plan.tasks.map(({ title }) => title)).toEqual([
      "Handed to Numbers",
      "Question from Numbers",
    ]);
    for (const task of plan.tasks) {
      expect(Object.keys(task).sort()).toEqual(["status", "task_id", "title"]);
    }
    expect(rest).toMatchObject([
      {
        type: "actions",
        elements: [
          {
            type: "button",
            action_id: SLACK_INTERACTION_ACTIONS.handoffView,
            value: JSON.stringify({ h: LINE }),
          },
        ],
      },
    ]);
  });

  test("of pieces has one row for each: its title, its session and how it stands", () => {
    const piece = (over: Partial<HandoffLineWork>, queued = false) =>
      work({ piece: { queued }, receiverName: "Planner", ...over });
    const { plan, rest } = drawn(
      lineOf(
        piece({ title: "The shop", standing: "done" }),
        piece({ title: "The app" }),
        piece({ title: "The mails" }, true),
        piece({ title: "The ads", standing: "failed", failure: "no_budget" }),
        piece({ title: "The docs", standing: "stopped" }),
      ),
    );
    expect(plan.title).toBe(
      "Doing the work in five pieces · 1 done, 1 failed, 1 stopped, 1 in progress, 1 waiting in line",
    );
    expect(plan.tasks.map(({ title, status }) => [title, status])).toEqual([
      ["The shop", "complete"],
      ["The app", "in_progress"],
      ["The mails", "pending"],
      ["The ads", "error"],
      ["The docs", "error"],
    ]);
    for (const { sources } of plan.tasks) {
      expect(sources).toMatchObject([
        { url: `https://werft.example/sessions/${SESSION}` },
      ]);
    }
    expect(wordsOf(plan.tasks[3])).toBe(words.failure.no_budget);
    expect(rest).toEqual([]);
  });

  test("[보안] of pieces not everyone may read has no title, session or link", () => {
    const { plan, rest } = drawn(
      lineOf(
        closed({ piece: { queued: false }, receiverName: "Planner" }),
        closed({ piece: { queued: false }, receiverName: "Planner" }),
      ),
    );
    expect(plan.tasks).toMatchObject([
      { title: "Planner", status: "in_progress" },
      { title: "Planner", status: "in_progress" },
    ]);
    expect(JSON.stringify(plan)).not.toContain("https://");
    expect(rest).toHaveLength(1);
  });

  test("of two agents shows the words of the one all may read, and the button", () => {
    const { plan, rest } = drawn(lineOf(work(), closed()));
    expect(plan.title).toBe("Work handed to 2 agents · 2 messages");
    expect(plan.tasks.filter((task) => task.details)).toHaveLength(1);
    expect(rest).toHaveLength(1);
  });

  test("in its window says who may see it, and shows the rest", () => {
    const { blocks } = slackHandoffWindow({
      locale: "en",
      line: lineOf(work(), closed({ receiverName: "Payroll" })),
      consoleOrigin: "https://werft.example",
    });
    const text = JSON.stringify(blocks);
    expect(text).toContain("Add up the sales.");
    expect(text).toContain(`https://werft.example/sessions/${SESSION}`);
    expect(text).toContain(
      "Only people who can see the session of Payroll can see this.",
    );
  });

  test.each([
    ["ko", "Numbers에게 맡긴 일이 사람의 답을 기다리는 중", "웹에서 열기"],
    ["en", "Work handed to Numbers waits for a person", "Open on the web"],
    ["ja", "Numbers に依頼した作業が人の回答を待っています", "Webで開く"],
  ] as const)(
    "says that a person is waited for and links where they answer, naming no session they may not see: %s",
    (locale, title, label) => {
      const waits = (...works: HandoffLineWork[]) => {
        const [plan, link] = slackHandoffLineBlocks({
          locale,
          line: lineOf(...works),
          lineId: LINE,
          consoleOrigin: "https://werft.example",
        }) as [{ title: string }, unknown];
        expect(plan.title).toStartWith(title);
        return link;
      };
      const link = (path: string) => ({
        type: "context",
        elements: [
          { type: "mrkdwn", text: `<https://werft.example${path}|${label}>` },
        ],
      });
      const open = work({ standing: "approval" });
      expect(waits(open, closed())).toEqual(link(`/sessions/${SESSION}`));
      expect(waits(closed({ standing: "approval" }))).toEqual(link("/inbox"));
      // Two wait: no one session has both.
      const same = { ...open, id: crypto.randomUUID() as HandoffId };
      expect(waits(open, same)).toEqual(link("/inbox"));
    },
  );

  test("in its window says that the work waits for a person, read as it is pressed", () => {
    const { blocks } = slackHandoffWindow({
      locale: "en",
      line: lineOf(work({ standing: "approval" })),
      consoleOrigin: "https://werft.example",
    });
    expect(JSON.stringify(blocks)).toContain(
      "Work handed to Numbers waits for a person",
    );
  });
});

test("the window fits what Slack takes, however much was said", () => {
  const messages = Array.from({ length: 300 }, () =>
    said("question", "말".repeat(20_000)),
  );
  for (const locale of USER_LOCALE_VALUES) {
    const window = slackHandoffWindow({
      locale,
      line: lineOf(work({ messages }), work({ messages })),
      consoleOrigin: "https://werft.example",
    }) as {
      title: { text: string };
      close: { text: string };
      blocks: { elements?: { elements: { text: string }[] }[] }[];
    };
    expect(window.blocks.length).toBeLessThanOrEqual(100);
    expect([...window.title.text].length).toBeLessThanOrEqual(24);
    expect([...window.close.text].length).toBeLessThanOrEqual(24);
    for (const block of window.blocks) {
      for (const { elements } of block.elements ?? []) {
        for (const { text } of elements ?? []) {
          expect(text.length).toBeLessThanOrEqual(3_000);
        }
      }
    }
  }
});

describe("a press of [View the exchange]", () => {
  const APP = { workspaceId: "w", slackAppId: "sa", appId: "A1" };
  const payload = {
    trigger_id: "trigger",
    team: { id: "T1" },
    user: { id: "U0PRESSER" },
    channel: { id: "C1" },
    message: { ts: "200.000001", thread_ts: "100.000001" },
  } as unknown as SlackBlockActionsPayload;

  function harness(
    answer: HandoffLine | "unlinked" | null | "throws",
    { left = false } = {},
  ) {
    const asked: HandoffPress[] = [];
    const views: string[] = [];
    const told: string[] = [];
    const handled: string[] = [];
    const deferred: Promise<void>[] = [];
    const press = createHandoffPress(
      {
        ok: (result: string) => result as never,
        defer: (run: () => Promise<void>) => {
          deferred.push(run());
        },
        botToken: async () => crypto.randomUUID(),
        localeOf: async () => "en",
        tell: async (_pressed: unknown, text: string) => {
          told.push(text);
        },
        failed: () => {},
        handled: (_agent: string, outcome: unknown) => {
          handled.push(String(outcome));
        },
      } as unknown as Parameters<typeof createHandoffPress>[0],
      {
        handoffs: {
          async view(pressed) {
            asked.push(pressed);
            if (answer === "throws") throw new Error("down");
            return answer;
          },
        },
        slack: {
          updateView: async (_token, { view }) => {
            views.push(JSON.stringify(view));
          },
        },
        connectUrl: "https://werft.example/connect",
        openWindow: async (_agentId, _app, _at, { view }) => {
          if (left) return "refused:channel_left";
          views.push(JSON.stringify(view));
          return { viewId: "V1", botToken: crypto.randomUUID() };
        },
      },
    );
    return {
      asked,
      views,
      told,
      handled,
      press: async (
        value: string | undefined = JSON.stringify({ h: LINE }),
      ) => {
        const outcome = await press("agent", APP, payload, value);
        await Promise.all(deferred);
        return String(outcome);
      },
    };
  }

  test("opens a window at once and fills it with what the presser may read", async () => {
    const h = harness(lineOf(work()));
    expect(await h.press()).toBe("view_opened");
    expect(h.asked).toMatchObject([
      {
        agentId: "agent",
        teamId: "T1",
        slackUserId: "U0PRESSER",
        channelId: "C1",
        lineId: LINE,
      },
    ]);
    expect(h.views).toHaveLength(2);
    expect(h.views[0]).not.toContain("Add up the sales.");
    expect(h.views[1]).toContain("Add up the sales.");
    // Nothing goes to the channel.
    expect(h.told).toEqual([]);
    expect(h.handled).toEqual(["handoff_view:shown"]);
  });

  test("tells one with no linked account where to connect it", async () => {
    const h = harness("unlinked");
    await h.press();
    expect(h.views[1]).toContain(words.unlinked);
    expect(h.views[1]).toContain("https://werft.example/connect");
  });

  test.each([null, "throws"] as const)(
    "says it could not be loaded when the answer is %p",
    async (answer) => {
      const h = harness(answer);
      await h.press();
      expect(h.views.at(-1)).toContain(words.unavailable);
    },
  );

  test("asks nothing of a value it did not write, or in a channel the bot left", async () => {
    const h = harness(lineOf(work()));
    expect(await h.press("{}")).toBe("ignored");
    expect(await h.press("nothing")).toBe("ignored");
    const left = harness(lineOf(work()), { left: true });
    expect(await left.press()).toBe("refused:channel_left");
    expect([...h.asked, ...left.asked]).toEqual([]);
    expect([...h.views, ...left.views]).toEqual([]);
  });
});
