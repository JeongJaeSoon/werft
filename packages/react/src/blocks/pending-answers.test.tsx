import { describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type ApiClientOptions, createApiClient } from "@werft-ai/client";
import {
  CONFIRMED_HAND_OFF_REQUEST_TOOL,
  type PendingRequest,
  THREAD_POST_REQUEST_TOOL,
} from "@werft-ai/contracts";
import { withQueryScope } from "@werft-ai/core";
import { setupDom, setupUser } from "@werft-ai/ui/test-support/dom";
import type { ReactNode } from "react";

const { render, waitFor } = await setupDom();
// After setupDom: these load @werft-ai/ui, whose Radix decides at import time
// whether a DOM exists, for every later file in the run too.
const { WerftProvider } = await import("../provider.tsx");
const { InboxRequest } = await import("./inbox-request.tsx");
const { PendingAnswers } = await import("./session-actions.tsx");

const SESSION_ID = "0192f0c4-3d1e-4c7a-9b2f-5e6d7c8a9b01";
const LATER = "2099-01-01T00:00:00.000Z";

const permission = (
  request_id: string,
  tool: string,
): Extract<PendingRequest, { kind: "permission" }> => ({
  request_id,
  turn_id: "1",
  attempt_id: "att_1",
  kind: "permission",
  tool,
  input: { command: "ls" },
  created_at: "2026-10-21T00:59:00.000Z",
  expires_at: LATER,
});

const QUESTION: PendingRequest = {
  request_id: "req_q",
  turn_id: "1",
  attempt_id: "att_1",
  kind: "question",
  questions: [
    {
      question_id: "q1",
      prompt: "Which branch?",
      options: [{ option_id: "dev", label: "dev" }],
      allow_free_text: false,
      multi_select: false,
    },
  ],
  created_at: "2026-10-21T00:59:00.000Z",
  expires_at: LATER,
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

/** Draws `body` over a server that gives every answer `reply`. */
function draw(
  body: ReactNode,
  reply: () => Response | Promise<Response> = () =>
    json(202, { receipt_id: "rcpt_1", receipt_status: "accepted" }),
) {
  const posted: unknown[] = [];
  const fakeFetch = async (request: Request) => {
    const { pathname } = new URL(request.url);
    if (
      request.method === "POST" &&
      pathname === `/v1/sessions/${SESSION_ID}/answers`
    ) {
      posted.push(await request.json());
      return reply();
    }
    return json(404, { error: { code: "NOT_FOUND", message: pathname } });
  };
  const client = withQueryScope(
    createApiClient({
      baseUrl: "https://console.test",
      fetch: fakeFetch as unknown as NonNullable<ApiClientOptions["fetch"]>,
    }),
    { actor: "user:u-1", workspace: "w-1" },
  );
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <WerftProvider client={client} locale="en" renderLink={() => null}>
        {body}
      </WerftProvider>
    </QueryClientProvider>,
  );
  return { ...view, posted };
}

describe("InboxRequest", () => {
  test("받은 요청은 보낼 글도 명령도 접지 않고 줄 바꿈째 모두 보인다", () => {
    const drawn = (request: PendingRequest) =>
      draw(<InboxRequest sessionId={SESSION_ID} request={request} />).container;
    const words = (root: Element) =>
      root.querySelector('[data-slot="call-words"]');
    const text = `First.\n${"Next.\n".repeat(300)}Last.`;
    const written = drawn({
      ...permission("req_1", CONFIRMED_HAND_OFF_REQUEST_TOOL),
      input: { agent_id: "019a", title: "Sales", request: text },
    });
    expect(written.querySelector("details")).toBeNull();
    expect(words(written)?.textContent).toBe(`request${text}`);
    expect(words(written)?.innerHTML).not.toContain("max-h-");
    expect(written.textContent).toContain("agent_id019a");
    expect(written.textContent).toContain("titleSales");
    expect(
      written.querySelectorAll('[data-slot="to-agent-note"]'),
    ).toHaveLength(1);

    // So is a post to the thread, which goes to no agent.
    const post = drawn({
      ...permission("req_3", THREAD_POST_REQUEST_TOOL),
      input: { text },
    });
    expect(post.querySelector("details")).toBeNull();
    expect(words(post)?.textContent).toBe(`text${text}`);
    expect(post.querySelector('[data-slot="to-agent-note"]')).toBeNull();

    const command = `echo start\n${"echo next\n".repeat(300)}echo last`;
    const other = drawn({ ...permission("req_2", "Bash"), input: { command } });
    expect(other.querySelector("details")).toBeNull();
    expect(other.querySelector('[data-slot="command-text"]')?.textContent).toBe(
      command,
    );
    expect(other.querySelector('[data-slot="to-agent-note"]')).toBeNull();
  });
});

describe("PendingAnswers", () => {
  const answers = (
    items: PendingRequest[],
    continueIn: "thread" | "session" = "session",
  ) => (
    <PendingAnswers
      sessionId={SESSION_ID}
      items={items}
      continueIn={continueIn}
    />
  );

  test.each([
    [
      400,
      "answer_too_long",
      "With this text the answers to the agent would be too long, so it was not taken. The request is still open: shorten the text and send again.",
    ],
    [400, "something_else", "The request was refused."],
    [409, "already_allowed", "This request was already allowed."],
    [
      409,
      "already_allowed_session",
      "This request was already allowed for the session.",
    ],
    [409, "already_denied", "This request was already denied."],
    [409, "already_answered", "This request was already answered."],
    [
      403,
      "share_view_only",
      "Only the person who asked for this, the agent's managers, the team members of its teams and the workspace's owners can answer. In a private channel only those in it answer; in a DM, only the person who asked. Team members who can only view the session cannot answer.",
    ],
  ] as const)(
    "답이 %d %s로 받아지지 않으면 까닭을 말한다",
    async (status, reason_code, text) => {
      const user = await setupUser();
      const view = draw(answers([permission("req_1", "Bash")]), () =>
        json(status, {
          error: {
            code: {
              400: "BAD_REQUEST",
              403: "FORBIDDEN",
              409: "REQUEST_EXPIRED",
            }[status],
            message: "refused",
            details: { reason_code },
          },
        }),
      );
      await user.click(view.getByRole("button", { name: "Deny" }));
      expect(await view.findByText(text)).toBeTruthy();
    },
  );

  test("답할 수 없는 사람에게는 단추가 막히고 이유가 한 번 보인다", () => {
    const view = draw(
      <PendingAnswers
        sessionId={SESSION_ID}
        items={[permission("req_1", "Bash")]}
        answerable={false}
      />,
    );
    const allow = view.getByRole("button", { name: "Allow" });
    expect((allow as HTMLButtonElement).disabled).toBe(true);
    expect(view.getAllByText(/can answer\./)).toHaveLength(1);
  });

  test("답이 가는 동안 답 단추를 다시 눌러도 한 번만 보낸다", async () => {
    const user = await setupUser();
    const view = draw(answers([QUESTION]), () => new Promise(() => {}));
    const choice = view.getByRole("button", { name: "dev" });
    await user.click(choice);
    await waitFor(() => expect(view.posted).toHaveLength(1));
    await user.click(choice);
    expect(view.posted).toHaveLength(1);
  });

  test("답이 가는 동안 다른 요청의 단추는 꺼진다", async () => {
    const user = await setupUser();
    const view = draw(
      answers([permission("req_1", "Bash"), permission("req_2", "Write")]),
      () => new Promise(() => {}),
    );
    const [first, second] = view.getAllByRole("button", { name: "Allow" }) as [
      HTMLButtonElement,
      HTMLButtonElement,
    ];
    await user.click(first);
    await waitFor(() => expect(second.disabled).toBe(true));
    await user.click(second);
    expect(view.posted).toEqual([
      { request_id: "req_1", kind: "permission", action: "allow" },
    ]);
  });

  const parked: PendingRequest = {
    ...permission("req_1", "Bash"),
    state: "parked",
    expires_at: "2099-10-28T00:59:00.000Z",
  };
  const lapsedAt = "2020-01-01T00:00:00.000Z";

  test.each([
    ["thread", "in the same thread"],
    ["session", "in the session"],
  ] as const)(
    "만료 뒤 이어 가는 park 묶음은 언제 거절로 보는지와 어디서 이어 말하는지를 말한다: %s",
    (continueIn, where) => {
      const view = draw(
        answers([{ ...parked, on_expiry: "carry_on" }], continueIn),
      );
      expect(
        view.getByText(
          /^Paused while waiting for an answer\. With no answer by /,
        ).textContent,
      ).toMatch(
        new RegExp(
          `, it counts as declined; the task stays open, and you can carry on by writing ${where}\\.$`,
        ),
      );
    },
  );

  test("이어 가는 park 묶음이 만료되면 거절로 보고 이어 갔다고 말한다", () => {
    const view = draw(
      answers(
        [{ ...parked, on_expiry: "carry_on", expires_at: lapsedAt }],
        "thread",
      ),
    );
    view.getByText(
      "Nobody answered, so it counts as declined and the task carries on. The task stays open, and you can carry on by writing in the same thread.",
    );
  });

  test("park하지 않고 기다리는 요청에는 일시 정지 안내가 없다", () => {
    const view = draw(
      answers([{ ...permission("req_1", "Bash"), state: "waiting" }]),
    );
    view.getByText("Permission request: Bash");
    expect(view.queryByText(/Paused while waiting/)).toBeNull();
  });

  test.each([
    ["hold", { on_expiry: "hold" }],
    ["칸 없음(옛 서버)", {}],
  ] as const)(
    "만료 뒤 멈춰 있는 park 묶음은 거절로 보고 이어 간다고 말하지 않는다: %s",
    (_label, expiry) => {
      const open = draw(answers([{ ...parked, ...expiry }]));
      expect(
        open.getByText(/^Paused while waiting for an answer. An answer by /)
          .textContent,
      ).toMatch(/ carries it on\.$/);
      expect(open.queryByText(/counts as declined/)).toBeNull();
      open.unmount();
      const lapsed = draw(
        answers([{ ...parked, ...expiry, expires_at: lapsedAt }]),
      );
      lapsed.getByText(
        "Nobody answered, so the request expired. The session stays paused until someone resumes it.",
      );
      expect(lapsed.queryByText(/carries on/)).toBeNull();
    },
  );

  test("기한이 지나 일시 정지한 채 답을 받는 요청은 지금 답하면 이어 간다고 말하고, 허용 단추가 그대로 보낸다", async () => {
    const user = await setupUser();
    const view = draw(
      answers([
        {
          ...parked,
          expires_at: lapsedAt,
          on_expiry: "hold",
          expired: true,
        },
      ]),
    );
    view.getByText(
      "Paused because the deadline passed. Answer now to carry it on.",
    );
    expect(view.queryByText(/Nobody answered/)).toBeNull();
    await user.click(view.getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(view.posted).toHaveLength(1));
    expect(view.posted[0]).toMatchObject({
      request_id: "req_1",
      kind: "permission",
    });
  });
});
