import { expect, test } from "bun:test";
import {
  type SessionOwnAccountWork,
  THREAD_POST_REQUEST_TOOL,
} from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { agentServer } from "../test-support/fake-agents.ts";
import { apiError, json, memberMe, USER_ID } from "../test-support/fake-api.ts";
import { workSession, workSessionDetail } from "../test-support/fake-work.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();
const AT = "2026-12-02T00:00:00.000Z";
const OWN = crypto.randomUUID();
const ASK = crypto.randomUUID();
const ANSWER = "지난주 결함은 세 건입니다.";

type Work = SessionOwnAccountWork;
type Step = NonNullable<Work["items"][number]["yours"]>["step"];

const MINE = { user_id: USER_ID, name: "민지" };

type Status = Work["items"][number]["status"];

const mine = (
  step: Step,
  { status = "asked", ...yours }: { status?: Status; answer?: string } = {},
): Work => {
  const begun = !["ask", "connect", "declined"].includes(step);
  return {
    items: [
      {
        turn_id: "1",
        status,
        rest: false,
        requester: MINE,
        yours: {
          ask_id: ASK,
          step,
          server_name: "linear",
          session_id: begun ? OWN : null,
          work_turn_id: begun ? "2" : null,
          answer: null,
          ...yours,
        },
      },
    ],
    posts: [],
  };
};
const theirs = (status: Status, rest = false, requester = MINE): Work => ({
  items: [{ turn_id: "1", status, rest, requester, yours: null }],
  posts: [],
});
const posted = (work: Work, server_names = ["linear"]): Work => ({
  ...work,
  posts: [
    {
      id: crypto.randomUUID(),
      turn_id: "1",
      requester: MINE,
      text: ANSWER,
      server_names,
      posted_at: AT,
    },
  ],
});

type Event = readonly [turnId: string, event: string, data: object];
const streamed =
  (sessionId: string, events: readonly Event[]) =>
  (request: Request): Response =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode(
              events
                .map(
                  ([turn_id, event, data], index) =>
                    `id: ev_${index}\nevent: ${event}\ndata: ${JSON.stringify({
                      schema_version: 1,
                      session_id: sessionId,
                      turn_id,
                      attempt_id: null,
                      occurred_at: AT,
                      data,
                    })}\n\n`,
                )
                .join(""),
            ),
          );
          request.signal.addEventListener("abort", () =>
            controller.error(new DOMException("aborted", "AbortError")),
          );
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    );
const turnRow = (sessionId: string, turn_id: string, status: string) => ({
  turn_id,
  session_id: sessionId,
  message: "결함을 정리해 줘",
  status,
  channel: "web",
  created_by: null,
  slack_permalink: null,
  terminal_reason: null,
  checkpoint_revision: null,
  created_at: AT,
  started_at: AT,
  ended_at: status === "running" ? null : AT,
});
const used = (turnId: string, name: string, path: string): Event[] => [
  [
    turnId,
    "tool_use",
    {
      type: "assistant",
      tool_call: { id: `call_${path}`, name, input: { file_path: path } },
    },
  ],
  [
    turnId,
    "tool_result",
    {
      tool_result: {
        tool_call_id: `call_${path}`,
        is_error: false,
        text: "ok",
      },
    },
  ],
];
/** Their own session: a turn of an earlier ask, then the one that runs. */
const OWN_EVENTS = [
  ...used("1", "Read", "first-ask.md"),
  ...used("2", "Read", "second-ask.md"),
  ...used("2", THREAD_POST_REQUEST_TOOL, "the-post"),
];

/** A session with one ended turn, over what `work` says at each read. */
function open(
  work: () => Work,
  {
    over = {},
    answer = () => new Response(null, { status: 204 }),
    ownReads = [],
    ownError,
  }: {
    over?: object;
    /** What the turn of their own session ended on. */
    ownError?: string;
    answer?: () => Response;
    /** What was read of the session of their own is put here. */
    ownReads?: string[];
  } = {},
) {
  const readOwn =
    (reply: (request: Request) => Response) => (request: Request) => {
      ownReads.push(new URL(request.url).pathname);
      return reply(request);
    };
  const session = {
    ...workSessionDetail(workSession("주간 결함 정리", "idle")),
    ...over,
  };
  const at = `/v1/sessions/${session.id}`;
  const sent: unknown[] = [];
  const taken =
    (reply: () => Response) =>
    async (request: Request): Promise<Response> => {
      sent.push(await request.json());
      return reply();
    };
  renderAt(`/sessions/${session.id}`, {
    ...agentServer().routes,
    "GET /v1/auth/me": () => json(200, memberMe()),
    [`GET ${at}`]: () => json(200, session),
    [`GET ${at}/pending-requests`]: () =>
      json(200, { answerable: true, items: [] }),
    [`GET /v1/sessions/${OWN}/events`]: readOwn(
      streamed(OWN, [
        ...OWN_EVENTS,
        ...(ownError === undefined
          ? []
          : [
              [
                "2",
                "error",
                { code: "engine_error", message: ownError },
              ] as const,
            ]),
      ]),
    ),
    [`GET /v1/sessions/${OWN}/turns`]: readOwn(() =>
      json(200, {
        items: [turnRow(OWN, "1", "completed"), turnRow(OWN, "2", "running")],
        next_cursor: null,
      }),
    ),
    [`GET /v1/sessions/${OWN}/pending-requests`]: readOwn(() =>
      json(200, {
        answerable: true,
        items: [
          {
            kind: "permission",
            request_id: "req_post",
            turn_id: "2",
            attempt_id: "att_1",
            created_at: AT,
            expires_at: "2099-01-01T00:00:00.000Z",
            tool: THREAD_POST_REQUEST_TOOL,
            input: { text: ANSWER },
            summary: {
              verb: { key: "action.tool.postToThread" },
              target: null,
              excerpt: null,
              details: [],
            },
          },
        ],
      }),
    ),
    [`GET ${at}/turns`]: () =>
      json(200, {
        items: [turnRow(session.id, "1", "completed")],
        next_cursor: null,
      }),
    [`GET ${at}/events`]: streamed(session.id, [
      ["1", "assistant", { type: "assistant", text: "따로 이어서 합니다." }],
      ["1", "result", { type: "result", subtype: "success" }],
    ]),
    [`GET ${at}/own-account-work`]: () => json(200, work()),
    [`POST /v1/account-asks/${ASK}/answer`]: taken(answer),
    [`POST /v1/sessions/${OWN}/answers`]: taken(() =>
      json(200, { status: "accepted" }),
    ),
  });
  return sent;
}

const button = (name: string) => screen.findByRole("button", { name });
const buttons = (name: string) => screen.queryAllByRole("button", { name });
const says = (text: string) =>
  waitFor(() => expect(document.body.textContent).toContain(text));

test("the person who asked is asked whether to use their account, and what they pressed stands before the server has a later step", async () => {
  const user = await setupUser();
  const sent = open(() => mine("ask"));
  const use = await button("쓰기");
  await says("이 세션에서 내 linear 계정을 쓸까요?");
  await says("나에게만 표시");
  await user.click(use);
  await says("작업하고 있습니다.");
  expect(sent).toEqual([{ choice: "use" }]);
  expect(buttons("쓰기")).toHaveLength(0);
});

test("not using it says so, and what would", async () => {
  const user = await setupUser();
  const sent = open(() => mine("ask"));
  await user.click(await button("하지 않기"));
  await says("이 세션에서는 내 linear 계정을 사용하지 않습니다.");
  expect(sent).toEqual([{ choice: "decline" }]);
});

test("with no account yet the card leads to where it is connected, and uses nothing", async () => {
  open(() => mine("connect"));
  const link = await screen.findByRole("link", { name: "계정 연결" });
  expect(link.getAttribute("href")).toBe(
    "/account?server=linear#linked-accounts",
  );
  expect(buttons("쓰기")).toHaveLength(0);
  expect(buttons("하지 않기")).toHaveLength(1);
});

test("an answer that is refused says why beside the buttons, which stay", async () => {
  const user = await setupUser();
  open(() => mine("ask"), {
    answer: () => apiError(409, "REQUEST_EXPIRED", "over"),
  });
  await user.click(await button("쓰기"));
  await says("이미 답했거나 더는 답할 수 없는 물음입니다.");
  expect(buttons("쓰기")).toHaveLength(1);
});

test.each([
  ["세션에 올리기", "allow"],
  ["올리지 않기", "deny"],
])(
  "the answer stands whole above the card, and %s answers for it",
  async (name, action) => {
    const user = await setupUser();
    const sent = open(() => mine("review"));
    await says(ANSWER);
    await says("올리면 이 세션을 볼 수 있는 사람이 모두 봅니다.");
    await user.click(await button(name));
    await waitFor(() =>
      expect(sent).toEqual([
        { request_id: "req_post", kind: "permission", action },
      ]),
    );
  },
);

test("once the answer was gone over, the work is said to go on and the answer stands there no more", async () => {
  const user = await setupUser();
  let step: Step = "review";
  open(() => mine(step));
  const post = await button("세션에 올리기");
  await says(ANSWER);
  step = "working";
  await user.click(post);
  await waitFor(() => expect(document.body.textContent).not.toContain(ANSWER));
  await screen.findByRole("link", { name: "내 작업 보기" });
  await says("작업하고 있습니다.");
});

test.each([
  ["release", "Slack #release 채널의 사람이 모두 봅니다."],
  [null, "이어진 Slack 채널의 사람이 모두 봅니다."],
])(
  "in a session that answers in Slack too (%s) the card names both",
  async (name, words) => {
    open(() => mine("review"), {
      over: { channel: "slack", slack_channel: { name, is_private: false } },
    });
    await button("세션에 올리기");
    await says("이 세션을 볼 수 있는 사람과");
    await says(words);
  },
);

const reviewed = (posts_to_slack: boolean): Work => {
  const work = mine("review");
  const [item] = work.items;
  if (!item?.yours) throw new Error("no item");
  return {
    ...work,
    items: [{ ...item, yours: { ...item.yours, posts_to_slack } }],
  };
};

test("[보안] in a session that has left its Slack thread the card names the session's readers alone", async () => {
  open(() => reviewed(false), {
    over: {
      channel: "slack",
      slack_channel: { name: "release", is_private: false },
    },
  });
  await button("세션에 올리기");
  await says("올리면 이 세션을 볼 수 있는 사람이 모두 봅니다.");
  expect(document.body.textContent).not.toContain("채널의 사람이 모두 봅니다");
});

test("in a session of the web whose post goes to a Slack thread too the card names both", async () => {
  open(() => reviewed(true));
  await button("세션에 올리기");
  await says("이 세션을 볼 수 있는 사람과 이어진 Slack 채널의 사람이");
});

test("what was posted says whose account of which service made it, to everyone", async () => {
  open(() => posted(theirs("posted")));
  await says(ANSWER);
  await says("민지 님의 linear 계정을 씀");
  expect(screen.queryAllByRole("link", { name: "내 작업 보기" })).toHaveLength(
    0,
  );
});

test("a post no service was used for names only who posted it", async () => {
  open(() => posted(theirs("posted"), []));
  await says("민지 님이 올림");
});

test("the one who posted it still finds their own work", async () => {
  open(() => posted(mine("posted", { status: "posted" })));
  const link = await screen.findByRole("link", { name: "내 작업 보기" });
  expect(link.getAttribute("href")).toBe(`/sessions/${OWN}`);
  const shown = document.body.textContent ?? "";
  expect(shown.indexOf(ANSWER)).toBeGreaterThan(-1);
  expect(shown.indexOf(ANSWER)).toBeLessThan(shown.indexOf("내 작업 보기"));
});

test.each([
  [
    "kept_private",
    "kept_private",
    "결과를 공유하지 않았습니다.\n아래 결과는 나에게만 보입니다.",
  ],
  [
    "unshown",
    "unposted",
    "먼저 보여 드리지 못해 결과를 공유하지 않았습니다.\n아래 결과는 나에게만 보입니다.",
  ],
  ["not_in_channel", "unposted", "채널에 들어간 뒤"],
  ["not_checked", "unposted", "Slack 계정을 확인한 뒤"],
  // Of these everybody reads as much.
  ["outsiders", "unposted", "작업을 완료했습니다.\n결과는 올리지 못했습니다."],
  [
    "post_failed",
    "post_failed",
    "작업을 완료했습니다.\nSlack 오류로 결과를 올리지 못했습니다.",
  ],
] as const)(
  "one that was not posted (%s) says so to the one who asked, over the answer",
  async (step, status, words) => {
    open(() => mine(step, { status, answer: ANSWER }));
    await says(words);
    await says(ANSWER);
    await says("나에게만 표시");
    const shown = document.body.textContent ?? "";
    expect(shown.indexOf(words)).toBeLessThan(shown.indexOf(ANSWER));
  },
);

test.each([
  [
    "declined",
    "이 세션에서는 내 linear 계정을 사용하지 않습니다.\n사용하려면 새 세션에서 요청해 주세요.",
  ],
  [
    "connect_lapsed",
    "24시간 안에 계정을 연결하지 않아 작업을 시작하지 않았습니다.\n필요하시면 다시 요청해 주세요.",
  ],
  [
    "start_refused",
    "작업을 시작하지 못했습니다.\n에이전트 관리자에게 문의해 주세요.",
  ],
  ["start_failed", "작업을 시작하지 못했습니다.\n잠시 뒤 다시 요청해 주세요."],
] as const)(
  "one that never began (%s) says why to the one who asked",
  async (step, words) => {
    open(() => mine(step, { status: "not_started" }));
    await says(words);
    await says("나에게만 표시");
  },
);

test.each([
  ["failed", "failed", "작업을 완료하지 못했습니다."],
  ["halted", "stopped", "작업이 중단되었습니다."],
] as const)(
  "work that %s shows the reason its session gives below, to the one who asked",
  async (step, status, words) => {
    open(() => mine(step, { status }), { ownError: "The model gave up." });
    await says(`${words}\n아래에서 이유를 확인할 수 있습니다.`);
    await waitFor(() => {
      const shown = document.body.textContent ?? "";
      expect(shown.indexOf("The model gave up.")).toBeGreaterThan(
        shown.indexOf("아래에서 이유를"),
      );
    });
  },
);

test("work cut short by a lost connection leads to where the account is connected again", async () => {
  open(() => mine("disconnected", { status: "failed" }));
  await says(
    "linear 연결이 끊겨 작업을 완료하지 못했습니다.\n계정을 다시 연결한 뒤 다시 요청해 주세요.",
  );
  const link = await screen.findByRole("link", { name: "계정을 다시 연결" });
  expect(link.getAttribute("href")).toBe(
    "/account?server=linear#linked-accounts",
  );
});

test.each([
  ["ask", "확인 필요"],
  ["connect", "연결 필요"],
  ["review", "확인 필요"],
  ["working", "진행 중"],
] as const)(
  "at %s the session stands as %s to the one who asked, not as resting",
  async (step, words) => {
    open(() => mine(step));
    await says(words);
    await waitFor(() =>
      expect(document.body.textContent).not.toContain("쉬는 중"),
    );
  },
);

test.each(["working", "review"] as const)(
  "at %s the one who asked reads there what the tools did for this ask, and not the post it asks about",
  async (step) => {
    const user = await setupUser();
    open(() => mine(step));
    const tools = await waitFor(() => {
      const found = document
        .querySelector<HTMLElement>(
          "[data-slot=session-own-account-tools] button",
        )
        ?.parentElement?.closest<HTMLElement>(
          "[data-slot=session-own-account-tools]",
        );
      if (!found) throw new Error("no tool records yet");
      return found;
    });
    for (const button of within(tools).getAllByRole("button"))
      await user.click(button);
    await waitFor(() => expect(tools.textContent).toContain("second-ask.md"));
    expect(tools.textContent).not.toContain("first-ask.md");
    expect(tools.textContent).not.toContain("the-post");
  },
);

const DONE = "작업을 완료했습니다.";
test.each([
  ["asked", "민지 님의 확인을 기다리고 있습니다"],
  ["working", "작업하고 있습니다."],
  ["kept_private", `${DONE}\n결과는 민지 님에게만 보입니다.`],
  ["no_reply", `${DONE}\n따로 남긴 답변은 없습니다.`],
  ["unposted", `${DONE}\n결과는 올리지 못했습니다.`],
  ["post_failed", `${DONE}\nSlack 오류로 결과를 올리지 못했습니다.`],
  ["not_started", "작업을 시작하지 않았습니다."],
  ["failed", "작업을 완료하지 못했습니다."],
  ["stopped", "작업이 중단되었습니다."],
] as const)(
  "[보안] anybody else of one that is %s sees that alone: no service, no tool record, nothing read of the other's session",
  async (status, words) => {
    const ownReads: string[] = [];
    open(() => theirs(status), { ownReads });
    await says(words);
    for (const name of ["쓰기", "하지 않기", "세션에 올리기"]) {
      expect(buttons(name)).toHaveLength(0);
    }
    const shown = document.body.textContent ?? "";
    expect(shown).not.toContain("나에게만 표시");
    expect(shown).not.toMatch(/linear|연결 필요|확인 필요/);
    expect(shown.includes("쉬는 중")).toBe(
      status !== "asked" && status !== "working",
    );
    expect(
      document.querySelectorAll("[data-slot=session-own-account-tools]"),
    ).toHaveLength(0);
    expect(ownReads).toHaveLength(0);
  },
);
