import { describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type ApiClientOptions, createApiClient } from "@werft-ai/client";
import {
  CONFIRMED_HAND_OFF_REQUEST_TOOL,
  type PendingRequest,
  THREAD_POST_REQUEST_TOOL,
} from "@werft-ai/contracts";
import { queryKeysOf, withQueryScope } from "@werft-ai/core";
import { setupDom, setupUser } from "@werft-ai/ui/test-support/dom";
import type { ReactNode } from "react";
import type { ApprovalLayout } from "./session-actions.tsx";

const { render, waitFor, act, fireEvent } = await setupDom();
// After setupDom: these load @werft-ai/ui, whose Radix decides at import time
// whether a DOM exists, for every later file in the run too.
const { WerftProvider } = await import("../provider.tsx");
const { ApprovalInbox } = await import("./approval-inbox.tsx");
const { InboxRequest } = await import("./inbox-request.tsx");
const { PendingAnswers } = await import("./session-actions.tsx");
const { readConsoleAgain } = await import("../console-stream.ts");
type ApprovalInboxProps = import("./approval-inbox.tsx").ApprovalInboxProps;

const SESSION_ID = "0192f0c4-3d1e-4c7a-9b2f-5e6d7c8a9b01";
const SHORT = SESSION_ID.slice(0, 8);
const STALE_ID = "0192f0c4-3d1e-4c7a-9b2f-5e6d7c8a9b02";
const NEWER_ID = "0192f0c4-3d1e-4c7a-9b2f-5e6d7c8a9b03";
const LATER = "2099-01-01T00:00:00.000Z";

const permission = (request_id: string, tool: string): PendingRequest => ({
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

interface Posted {
  readonly path: string;
  readonly body: unknown;
}

/**
 * One waiting session whose open requests are `open`; an answer removes the
 * request it answers, as the server does.
 */
function renderInbox({
  open,
  layout,
  unavailable,
  answerable = true,
  title = null,
  extra,
  body,
  stale = false,
  hold = false,
  agent,
  agentHidden = false,
  startedBy,
  relations: related = [],
  refuse,
  more = false,
  sessionCount,
}: {
  /** GET /v1/pending-requests says more requests are open than it read. */
  more?: boolean;
  /** GET /v1/pending-requests counts this many sessions waiting on the reader. */
  sessionCount?: number;
  /** What every answer gets back instead of a receipt. */
  refuse?: { status: number; error: Record<string, unknown> };
  open: PendingRequest[];
  layout?: ApprovalLayout;
  unavailable?: { answer?: string };
  answerable?: boolean;
  title?: string | null;
  extra?: Partial<ApprovalInboxProps>;
  /** Drawn in place of the inbox, inside the same providers. */
  body?: ReactNode;
  /** The waiting list also names STALE_ID, whose own list is empty. */
  stale?: boolean;
  /** Answers never come back, as a slow server's. */
  hold?: boolean;
  /** SESSION_ID's agent name. */
  agent?: string;
  /** SESSION_ID has an agent the reader may not use. */
  agentHidden?: boolean;
  /** SESSION_ID's starter name. */
  startedBy?: string;
  /** The relation filters whose waiting list names SESSION_ID. */
  relations?: string[];
}) {
  const posted: Posted[] = [];
  let waitingReads = 0;
  let answerableReads = 0;
  let items = open;
  let relations = related;
  // Set by `addNewer`: a session that starts waiting ahead of SESSION_ID.
  let newer = false;
  const waitingSession = {
    id: SESSION_ID,
    title,
    status: "needs_input",
    ...(agent
      ? { agent: { id: "agt_1", name: agent, settings_version_no: 1 } }
      : {}),
    agent_hidden: agentHidden,
    ...(startedBy
      ? { created_by: { user_id: "usr_1", display_name: startedBy } }
      : {}),
  };
  const fakeFetch = async (request: Request) => {
    const url = new URL(request.url);
    const route = `${request.method} ${url.pathname}${url.search}`;
    const relation =
      /^GET \/v1\/sessions\?status=needs_input&relation=(\w+)$/.exec(
        route,
      )?.[1];
    if (relation !== undefined) {
      return json(200, {
        items:
          items.length && relations.includes(relation) ? [waitingSession] : [],
        next_cursor: null,
      });
    }
    if (route === "GET /v1/sessions?status=needs_input") {
      waitingReads += 1;
      return json(200, {
        items: [
          ...(newer
            ? [{ id: NEWER_ID, title: "Newer", status: "needs_input" }]
            : []),
          ...(items.length ? [waitingSession] : []),
          ...(stale
            ? [{ id: STALE_ID, title: null, status: "needs_input" }]
            : []),
        ],
        next_cursor: null,
      });
    }
    if (route === "GET /v1/pending-requests") {
      answerableReads += 1;
      return json(200, {
        items: items.map((request) => ({
          session_id: SESSION_ID,
          session_title: title,
          agent_name: agent ?? null,
          request: { ...request, answerable: true },
        })),
        more,
        ...(sessionCount === undefined ? {} : { session_count: sessionCount }),
      });
    }
    if (route === `GET /v1/sessions/${NEWER_ID}/pending-requests`) {
      return json(200, { answerable, items: [permission("req_n", "Read")] });
    }
    if (route === `GET /v1/sessions/${STALE_ID}/pending-requests`) {
      return json(200, { answerable: true, items: [] });
    }
    if (route === `GET /v1/sessions/${SESSION_ID}/pending-requests`) {
      return json(200, { answerable, items });
    }
    if (route === `POST /v1/sessions/${SESSION_ID}/answers`) {
      const body = JSON.parse(await request.text()) as {
        request_id: string;
      };
      posted.push({ path: url.pathname, body });
      if (hold) return new Promise<Response>(() => {});
      if (refuse) return json(refuse.status, { error: refuse.error });
      items = items.filter((item) => item.request_id !== body.request_id);
      return json(202, { receipt_id: "rcpt_1", receipt_status: "accepted" });
    }
    return json(404, { error: { code: "NOT_FOUND", message: route } });
  };
  const client = withQueryScope(
    createApiClient({
      baseUrl: "https://console.test",
      fetch: fakeFetch as unknown as NonNullable<ApiClientOptions["fetch"]>,
    }),
    { actor: "user:u-1", workspace: "w-1" },
  );
  const queryClient = new QueryClient();
  const view = render(
    <QueryClientProvider client={queryClient}>
      <WerftProvider
        client={client}
        locale="en"
        renderLink={({ id, children, className, ...rest }) => (
          <a href={`/sessions/${id}`} className={className} {...rest}>
            {children}
          </a>
        )}
      >
        {body ?? (
          <ApprovalInbox
            loading={<p>loading</p>}
            renderError={() => <p>failed</p>}
            layout={layout}
            unavailable={unavailable}
            {...extra}
          />
        )}
      </WerftProvider>
    </QueryClientProvider>,
  );
  return {
    ...view,
    posted,
    waitingReads: () => waitingReads,
    answerableReads: () => answerableReads,
    /**
     * Names SESSION_ID in `next` relation lists and reads the waiting list
     * again, as an answer elsewhere does, leaving the rest of the cache.
     */
    relate: async (next: string[]) => {
      relations = next;
      await act(() =>
        queryClient.invalidateQueries({
          queryKey: queryKeysOf(client).waitingSessions,
          exact: true,
        }),
      );
    },
    addNewer: async () => {
      newer = true;
      await act(() => queryClient.invalidateQueries());
    },
  };
}

describe("ApprovalInbox", () => {
  test("기본은 지금처럼 카드로 그린다", async () => {
    const view = renderInbox({ open: [permission("req_1", "Bash")] });
    const { container } = view;
    await view.findByText("Permission request: Bash");
    expect(container.querySelector("[data-slot='approval-card']")).toBeTruthy();
    expect(container.querySelector("[data-slot='approval-row']")).toBeNull();
    // The card keeps its plain button names.
    expect(view.getByRole("button", { name: "Allow" })).toBeTruthy();
  });

  test("행 배치는 권한 요청을 한 줄로, 질문은 카드 그대로 그린다", async () => {
    const view = renderInbox({
      open: [permission("req_1", "Bash"), QUESTION],
      layout: "row",
    });
    const { container } = view;
    await view.findByText("Permission request: Bash");
    expect(container.querySelector("[data-slot='approval-card']")).toBeNull();
    const row = container.querySelector("[data-slot='approval-row']");
    expect(row?.closest("li")).toBeTruthy();
    expect(row?.tagName).toBe("ARTICLE");
    expect(container.querySelector("[data-slot='question-card']")).toBeTruthy();
    // The session link rides on the row's line.
    expect(
      row?.querySelector(`a[aria-label="Open session ${SESSION_ID}"]`),
    ).toBeTruthy();
  });

  test("행에서 허용하면 카드와 같은 답을 보내고, 키보드는 다음 행으로 간다", async () => {
    const user = await setupUser();
    const view = renderInbox({
      open: [permission("req_1", "Bash"), permission("req_2", "Write")],
      layout: "row",
    });
    const { posted } = view;
    const allow = await view.findByRole("button", {
      name: `Allow: Bash · ${SHORT}`,
    });
    allow.focus();
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(view.queryByText("Permission request: Bash")).toBeNull(),
    );
    expect(posted).toEqual([
      {
        path: `/v1/sessions/${SESSION_ID}/answers`,
        body: { request_id: "req_1", kind: "permission", action: "allow" },
      },
    ]);
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("aria-label")).toBe(
        `Allow: Write · ${SHORT}`,
      ),
    );
  });

  test("답할 때마다 제목 줄의 알림을 새로 써서 두 번째 답도 읽힌다", async () => {
    const user = await setupUser();
    const view = renderInbox({
      open: [permission("req_1", "Bash"), permission("req_2", "Write")],
      layout: "summary",
    });
    await user.click(
      await view.findByRole("button", { name: `Allow: Bash · ${SHORT}` }),
    );
    const first = await view.findByText("Answer sent.");
    await user.click(
      await view.findByRole("button", { name: `Allow: Write · ${SHORT}` }),
    );
    await waitFor(() => expect(view.posted).toHaveLength(2));
    await waitFor(() => expect(view.getByText("Answer sent.")).not.toBe(first));
  });

  test("새 세션이 앞에 들어와 포커스를 쥔 줄이 한도 밖으로 밀리면 키보드는 제목으로 간다", async () => {
    const view = renderInbox({
      open: [permission("req_1", "Bash")],
      layout: "row",
      extra: { limit: 1 },
    });
    (
      await view.findByRole("button", { name: `Allow: Bash · ${SHORT}` })
    ).focus();
    await view.addNewer();
    await view.findByRole("button", {
      name: `Allow: Read · ${NEWER_ID.slice(0, 8)}`,
    });
    expect(
      view.queryByRole("button", { name: `Allow: Bash · ${SHORT}` }),
    ).toBeNull();
    expect(document.activeElement?.tagName).toBe("H2");
  });

  test("행에서 거부하면 까닭 칸 없이 까닭 없는 거부를 보낸다", async () => {
    const user = await setupUser();
    const view = renderInbox({
      open: [permission("req_1", "Bash")],
      layout: "row",
    });
    const { posted } = view;
    await view.findByRole("button", { name: `Deny: Bash · ${SHORT}` });
    expect(view.queryByRole("textbox")).toBeNull();
    expect(
      view.queryByRole("button", { name: "Deny with a reason" }),
    ).toBeNull();
    await user.click(
      view.getByRole("button", { name: `Deny: Bash · ${SHORT}` }),
    );
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]?.body).toEqual({
      request_id: "req_1",
      kind: "permission",
      action: "deny",
    });
  });

  for (const layout of ["card", "row"] as const) {
    test(`${layout}에는 지시와 함께 승인이 없고, 승인은 글 없이 보낸다`, async () => {
      const user = await setupUser();
      const view = renderInbox({ open: [permission("req_1", "Bash")], layout });
      await user.click(
        await view.findByRole("button", {
          name: layout === "card" ? "Allow" : `Allow: Bash · ${SHORT}`,
        }),
      );
      await waitFor(() => expect(view.posted).toHaveLength(1));
      expect(view.posted[0]?.body).toEqual({
        request_id: "req_1",
        kind: "permission",
        action: "allow",
      });
      expect(view.queryByText(/instruction/i)).toBeNull();
    });
  }

  test.each([
    ["Enter로", "{Enter}"],
    ["Space로", "[Space]"],
    ["클릭으로", ""],
  ])("수신함에서 %s 펼치면 까닭 칸에 초점이 간다", async (_, press) => {
    const user = await setupUser();
    const initialFocus = document.activeElement;
    const view = renderInbox({
      open: [],
      body: (
        <InboxRequest
          sessionId={SESSION_ID}
          request={permission("req_1", "Bash")}
        />
      ),
    });
    const toggle = view.getByRole("button", { name: "Deny with a reason" });
    expect(document.activeElement === initialFocus).toBe(true);

    if (press) {
      toggle.focus();
      await user.keyboard(press);
    } else {
      await user.click(toggle);
    }
    const field = view.getByRole("textbox", { name: "Why deny? (optional)" });
    expect(document.activeElement === field).toBe(true);

    fireEvent.click(toggle);
    expect(
      view.queryByRole("textbox", { name: "Why deny? (optional)" }),
    ).toBeNull();
    expect(document.activeElement === toggle).toBe(true);
  });

  test("받은 요청은 보낼 글도 명령도 접지 않고 줄 바꿈째 모두 보인다", () => {
    const drawn = (request: PendingRequest) =>
      renderInbox({
        open: [],
        body: <InboxRequest sessionId={SESSION_ID} request={request} />,
      }).container;
    const words = (root: Element) =>
      root.querySelector('[data-slot="call-words"]');
    const text = `First.\n${"Next.\n".repeat(300)}Last.`;
    const written = drawn({
      ...permission("req_1", CONFIRMED_HAND_OFF_REQUEST_TOOL),
      input: { agent_id: "019a", title: "Sales", request: text },
    } as PendingRequest);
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
    } as PendingRequest);
    expect(post.querySelector("details")).toBeNull();
    expect(words(post)?.textContent).toBe(`text${text}`);
    expect(post.querySelector('[data-slot="to-agent-note"]')).toBeNull();

    const command = `echo start\n${"echo next\n".repeat(300)}echo last`;
    const other = drawn({
      ...permission("req_2", "Bash"),
      input: { command },
    } as PendingRequest);
    expect(other.querySelector("details")).toBeNull();
    expect(other.querySelector('[data-slot="command-text"]')?.textContent).toBe(
      command,
    );
    expect(other.querySelector('[data-slot="to-agent-note"]')).toBeNull();
  });

  const TEXT_REFUSALS = [
    {
      reason_code: "answer_too_long",
      text: "With this text the answers to the agent would be too long, so it was not taken. The request is still open: shorten the text and send again.",
    },
    { reason_code: "something_else", text: "The request was refused." },
  ];
  for (const refusal of TEXT_REFUSALS) {
    test(`거부 이유가 ${refusal.reason_code}로 거절되면 그 까닭을 보이고 이유는 칸에 남는다`, async () => {
      const user = await setupUser();
      const view = renderInbox({
        open: [permission("req_1", "Bash")],
        refuse: {
          status: 400,
          error: {
            code: "BAD_REQUEST",
            message: "refused",
            details: { reason_code: refusal.reason_code },
          },
        },
      });
      await user.click(
        await view.findByRole("button", { name: "Deny with a reason" }),
      );
      await user.type(
        view.getByRole("textbox", { name: "Why deny? (optional)" }),
        "not this file",
      );
      await user.click(view.getByRole("button", { name: "Deny" }));
      await view.findByText(refusal.text);
      const reason = view.getByRole("textbox", {
        name: "Why deny? (optional)",
      }) as HTMLInputElement;
      expect(reason.value).toBe("not this file");
    });
  }

  test("답할 수 없는 사람에게는 행의 버튼이 막히고 이유가 보인다", async () => {
    const view = renderInbox({
      open: [permission("req_1", "Bash")],
      layout: "row",
      unavailable: { answer: "needs sessions:approve" },
    });
    const allow = (await view.findByRole("button", {
      name: `Allow: Bash · ${SHORT}`,
    })) as HTMLButtonElement;
    expect(allow.disabled).toBe(true);
    expect(view.getByText("needs sessions:approve")).toBeTruthy();
  });
  test("요약 배치는 세션 이름 아래 요청을 한 줄로 두고, 답은 그 자리에서 보낸다", async () => {
    const user = await setupUser();
    const view = renderInbox({
      open: [permission("req_1", "Bash"), QUESTION],
      layout: "summary",
      title: "Fix README",
      extra: {
        title: "Requests waiting on you",
        action: <a href="/sessions?status=needs_input">View all</a>,
        now: Date.parse("2026-10-21T01:02:30.000Z"),
      },
    });
    const { container, posted } = view;
    await view.findByText("Permission request: Bash");
    expect(view.getByRole("heading", { level: 2 }).textContent).toBe(
      "Requests waiting on you",
    );
    expect(view.getByRole("link", { name: "View all" })).toBeTruthy();
    const row = container.querySelector("[data-slot='approval-row']");
    // One frame for the list; the line itself carries no card of its own.
    expect(row?.className).not.toContain("rounded-card");
    expect(
      row?.closest("ul")?.parentElement?.closest("ul")?.className,
    ).toContain("rounded-card");
    const name = view.getAllByRole("link", {
      name: "Open session Fix README",
    });
    expect(name[0]?.textContent).toBe("Fix README");
    expect(row?.textContent).toContain(`${SHORT} · Waiting 3 min`);
    // The question keeps its card, under a line of the same shape.
    expect(container.querySelector("[data-slot='question-card']")).toBeTruthy();
    expect(name).toHaveLength(2);
    await user.click(
      view.getByRole("button", { name: `Allow: Bash · ${SHORT}` }),
    );
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]?.body).toEqual({
      request_id: "req_1",
      kind: "permission",
      action: "allow",
    });
  });

  test("답할 수 있는 요청 목록으로 그리면 세션을 읽지 않고 그 목록의 세션 이름·에이전트로 줄을 두고, 답한 뒤 목록을 다시 읽는다", async () => {
    const user = await setupUser();
    const view = renderInbox({
      open: [permission("req_1", "Bash"), permission("req_2", "Read")],
      layout: "summary",
      title: "Fix README",
      agent: "Payments",
      extra: {
        source: "answerable",
        title: "Requests waiting on you",
        now: Date.parse("2026-10-21T01:02:30.000Z"),
      },
    });
    await view.findByText("Permission request: Bash");
    expect(view.getByText("Permission request: Read")).toBeTruthy();
    // Each line names its session, as the waiting list's lines do.
    expect(
      view.getAllByRole("link", { name: "Open session Fix README" }),
    ).toHaveLength(2);
    const row = view.container.querySelector("[data-slot='approval-row']");
    expect(row?.textContent).toContain(`Payments · ${SHORT}`);
    expect(view.getByText("1 sessions waiting for an answer")).toBeTruthy();
    expect(view.waitingReads()).toBe(0);
    await user.click(
      view.getByRole("button", { name: `Allow: Bash · ${SHORT}` }),
    );
    await waitFor(() =>
      expect(view.answerableReads()).toBeGreaterThanOrEqual(2),
    );
    await waitFor(() =>
      expect(view.queryByText("Permission request: Bash")).toBeNull(),
    );
    expect(view.getByText("Permission request: Read")).toBeTruthy();
    expect(view.waitingReads()).toBe(0);
  });

  test("답할 수 있는 요청 목록이 다 읽지 못했다고 하면 수에 +를 붙인다", async () => {
    const view = renderInbox({
      open: [permission("req_1", "Bash")],
      layout: "summary",
      more: true,
      extra: { source: "answerable", title: "Requests waiting on you" },
    });
    await view.findByText("Permission request: Bash");
    expect(view.getByText("1+")).toBeTruthy();
  });

  test("서버가 세션 수를 세어 주면 받은 목록이 그보다 짧아도 그 수를 + 없이 쓴다", async () => {
    const view = renderInbox({
      open: [permission("req_1", "Bash")],
      layout: "summary",
      more: true,
      sessionCount: 130,
      extra: {
        source: "answerable",
        title: "Requests waiting on you",
        limit: 1,
        more: (count) => <span>{`${count} more sessions`}</span>,
      },
    });
    await view.findByText("Permission request: Bash");
    expect(view.getByText("130")).toBeTruthy();
    expect(view.queryByText("1+")).toBeNull();
    expect(view.getByText("130 sessions waiting for an answer")).toBeTruthy();
    expect(view.getByText("129 more sessions")).toBeTruthy();
  });

  test("요청이 이미 닫힌 세션은 줄도 수도 없이 빠지고, 대기 목록을 다시 읽는다", async () => {
    const view = renderInbox({
      open: [permission("req_1", "Bash")],
      layout: "summary",
      stale: true,
    });
    await view.findByText("Permission request: Bash");
    await waitFor(() => expect(view.waitingReads()).toBeGreaterThanOrEqual(2));
    expect(view.queryByText("Nothing is waiting for an answer.")).toBeNull();
    expect(
      view.queryByRole("link", { name: `Open session ${STALE_ID}` }),
    ).toBeNull();
    expect(view.container.querySelectorAll("section > ul > li")).toHaveLength(
      1,
    );
    expect(view.getByText("1 sessions waiting for an answer")).toBeTruthy();
  });

  test("요약 배치의 질문은 한 줄로 접혀 있고, 답하기로 펼치면 첫 선택지로 간다", async () => {
    const user = await setupUser();
    const view = renderInbox({ open: [QUESTION], layout: "summary" });
    const open = await view.findByRole("button", { name: "Answer" });
    expect(open.getAttribute("aria-expanded")).toBe("false");
    // The line says what it asks; the folded form asks it again in full.
    expect(view.getAllByText("Which branch?")[0]?.className).toContain(
      "truncate",
    );
    const form = document.getElementById(
      open.getAttribute("aria-controls") ?? "",
    );
    expect(form?.hidden).toBe(true);
    await user.click(open);
    expect(open.getAttribute("aria-expanded")).toBe("true");
    expect(form?.hidden).toBe(false);
    await user.click(view.getByRole("button", { name: "dev" }));
    await waitFor(() => expect(view.posted).toHaveLength(1));
    expect(view.posted[0]?.body).toEqual({
      request_id: "req_q",
      kind: "question",
      answers: [{ question_id: "q1", selected_option_ids: ["dev"] }],
    });
  });

  test("요약 배치에서 펼친 질문이 만료되면 키보드는 보이는 만료 안내로 간다", async () => {
    const user = await setupUser();
    const view = renderInbox({
      open: [
        { ...QUESTION, expires_at: new Date(Date.now() + 1500).toISOString() },
      ],
      layout: "summary",
    });
    await user.click(await view.findByRole("button", { name: "Answer" }));
    view.getByRole("button", { name: "dev" }).focus();
    await waitFor(() => expect(document.activeElement?.tagName).toBe("P"), {
      timeout: 4000,
    });
    expect(document.activeElement?.textContent).toBe(
      "This request has expired and can no longer be answered.",
    );
    expect(document.activeElement?.closest("[hidden]")).toBeNull();
  });

  test("요약 배치에서 접힌 질문의 답하기에 둔 채 만료되면 키보드는 줄의 만료 안내로 간다", async () => {
    const view = renderInbox({
      open: [
        { ...QUESTION, expires_at: new Date(Date.now() + 1500).toISOString() },
      ],
      layout: "summary",
    });
    (await view.findByRole("button", { name: "Answer" })).focus();
    await waitFor(() => expect(document.activeElement?.tagName).toBe("P"), {
      timeout: 4000,
    });
    expect(document.activeElement?.textContent).toContain(
      "This request has expired and can no longer be answered.",
    );
    expect(document.activeElement?.closest("[hidden]")).toBeNull();
  });

  test("요약 배치에서 남은 요청이 만료된 질문뿐이면 답한 뒤 키보드는 그 만료 안내로 간다", async () => {
    const user = await setupUser();
    const view = renderInbox({
      open: [
        permission("req_1", "Bash"),
        { ...QUESTION, expires_at: "2020-01-01T00:00:00.000Z" },
      ],
      layout: "summary",
    });
    await user.click(
      await view.findByRole("button", { name: `Allow: Bash · ${SHORT}` }),
    );
    await waitFor(() =>
      expect(view.queryByText("Permission request: Bash")).toBeNull(),
    );
    await waitFor(() =>
      expect(document.activeElement?.textContent).toContain(
        "This request has expired and can no longer be answered.",
      ),
    );
    expect(document.activeElement?.closest("[hidden]")).toBeNull();
  });

  test("답이 가는 동안 답한 줄은 바로 숨고 남은 줄의 버튼은 꺼지며, 두 번 눌러도 한 번만 보낸다", async () => {
    const user = await setupUser();
    const view = renderInbox({
      open: [permission("req_1", "Bash"), permission("req_2", "Write")],
      layout: "summary",
      hold: true,
    });
    const allow = await view.findByRole("button", {
      name: `Allow: Bash · ${SHORT}`,
    });
    await user.click(allow);
    await waitFor(() => expect(allow.closest("[hidden]")).not.toBeNull());
    // The one still on its way keeps its busy state where nobody sees it.
    expect(allow.closest("[aria-busy='true']")).not.toBeNull();
    // Off but not `disabled`, which would take the keyboard's focus away.
    expect(allow.getAttribute("aria-disabled")).toBe("true");
    expect(allow.hasAttribute("disabled")).toBe(false);
    const other = view.getByRole("button", {
      name: `Allow: Write · ${SHORT}`,
    }) as HTMLButtonElement;
    expect(other.disabled).toBe(true);
    await user.click(allow);
    await user.click(other);
    expect(view.posted).toHaveLength(1);
  });

  test("답이 가는 동안 답 단추를 다시 눌러도 한 번만 보낸다", async () => {
    const user = await setupUser();
    const view = renderInbox({ open: [QUESTION], hold: true });
    const choice = await view.findByRole("button", { name: "dev" });
    await user.click(choice);
    await waitFor(() => expect(view.posted).toHaveLength(1));
    await user.click(choice);
    expect(view.posted).toHaveLength(1);
  });

  test("요약 배치에서 제목이 없는 세션은 짧은 ID로 부른다", async () => {
    const view = renderInbox({
      open: [permission("req_1", "Bash")],
      layout: "summary",
    });
    await view.findByText("Permission request: Bash");
    const link = view.getByRole("link", {
      name: `Open session ${SESSION_ID}`,
    });
    expect(link.textContent).toBe(SHORT);
    const row = view.container.querySelector("[data-slot='approval-row']");
    expect(row?.textContent?.split(SHORT)).toHaveLength(2);
  });

  test("요약 배치에서 답할 수 없으면 이유가 줄 안에 한 번 붙고 버튼은 막힌다", async () => {
    const view = renderInbox({
      open: [permission("req_1", "Bash")],
      layout: "summary",
      answerable: false,
    });
    const allow = (await view.findByRole("button", {
      name: `Allow: Bash · ${SHORT}`,
    })) as HTMLButtonElement;
    expect(allow.disabled).toBe(true);
    const row = view.container.querySelector("[data-slot='approval-row']");
    const reason = view.getAllByText(/can answer\./);
    expect(reason).toHaveLength(1);
    expect(row?.contains(reason[0] ?? null)).toBe(true);
  });

  test("기다리는 세션이 없으면 넘겨받은 빈 상태를, 없으면 기본 한 줄을 보인다", async () => {
    const given = renderInbox({
      open: [],
      layout: "summary",
      extra: { empty: <p>nothing to answer</p> },
    });
    await given.findByText("nothing to answer");
    given.unmount();
    const plain = renderInbox({ open: [], layout: "summary" });
    await plain.findByText("No session is waiting for an answer.");
  });
  test("요약 배치를 heading 없이 써도 줄은 세션을 짧은 ID로 부르고 이유를 붙인다", async () => {
    const view = renderInbox({
      open: [],
      body: (
        <PendingAnswers
          sessionId={SESSION_ID}
          items={[permission("req_1", "Bash")]}
          answerable={false}
          layout="summary"
          meta={() => "waited"}
        />
      ),
    });
    const row = await view.findByRole("article");
    expect(row.textContent).toContain(SHORT);
    expect(row.textContent).toContain("waited");
    expect(row.textContent).toContain("can answer.");
  });

  test("now를 넘기지 않은 요약 배치는 분마다 대기 시간을 다시 센다", async () => {
    const start = Date.parse("2026-10-21T01:02:30.000Z");
    setSystemTime(new Date(start));
    const ticks: (() => void)[] = [];
    const interval = spyOn(globalThis, "setInterval").mockImplementation(((
      tick: () => void,
    ) => {
      ticks.push(tick);
      return 0;
    }) as unknown as typeof setInterval);
    try {
      const view = renderInbox({
        open: [permission("req_1", "Bash")],
        layout: "summary",
        title: "Fix README",
      });
      const row = await view.findByRole("article");
      expect(row.textContent).toContain("Waiting 3 min");
      setSystemTime(new Date(start + 2 * 60_000));
      await act(async () => {
        for (const tick of ticks) tick();
      });
      expect(row.textContent).toContain("Waiting 5 min");
    } finally {
      interval.mockRestore();
      setSystemTime();
    }
  });

  test("요약 줄은 에이전트·짧은 ID·대기 시간 뒤에 내게 온 이유를 붙이고, 이유는 줄을 바꿀 수 있다", async () => {
    const view = renderInbox({
      open: [permission("req_1", "Bash")],
      layout: "summary",
      title: "hello.txt",
      agent: "Repo Helper",
      relations: ["administered", "shared", "started"],
      extra: { now: Date.parse("2026-10-21T01:11:00.000Z") },
    });
    await view.findByText("Permission request: Bash");
    const row = view.container.querySelector(
      "[data-slot='approval-row']",
    ) as HTMLElement;
    // The first of the reasons, in the design's order, without a label.
    await waitFor(() =>
      expect(row.textContent).toContain(
        `Repo Helper · ${SHORT} · Waiting 12 min · Session you started`,
      ),
    );
    expect(row.textContent).not.toContain("Why you");
    // A long reason wraps; the id and the wait stay whole.
    const parts = [...row.querySelectorAll("span")].map((part) => [
      part.textContent,
      part.className,
    ]);
    expect(parts).toContainEqual([" · Session you started", ""]);
    expect(parts).toContainEqual([" · Waiting 12 min", "whitespace-nowrap"]);
  });

  for (const [relations, reason] of [
    [["administered", "shared"], "Shared with you"],
    [["administered"], "An agent you manage"],
  ] as const) {
    test(`요약 줄의 내게 온 이유: ${relations.join("+")} → ${reason}`, async () => {
      const view = renderInbox({
        open: [QUESTION],
        layout: "summary",
        title: "README",
        agent: "Repo Helper",
        relations: [...relations],
      });
      const open = await view.findByRole("button", { name: "Answer" });
      const line = open.parentElement as HTMLElement;
      await waitFor(() =>
        expect(line.textContent).toMatch(
          new RegExp(`Repo Helper · ${SHORT} · Waiting \\d+ min · ${reason}`),
        ),
      );
    });
  }

  test("park된 요청의 요약 줄은 대기 시간 뒤에 일시 정지와 답할 수 있는 때를 붙이고, 기다리는 요청의 줄에는 붙이지 않는다", async () => {
    const parked: PendingRequest = {
      ...permission("req_1", "Bash"),
      state: "parked",
      expires_at: "2026-10-28T00:59:00.000Z",
    };
    const view = renderInbox({
      open: [parked, { ...permission("req_2", "Read"), state: "waiting" }],
      layout: "summary",
      title: "hello.txt",
      agent: "Repo Helper",
      extra: { now: Date.parse("2026-10-21T01:11:00.000Z") },
    });
    await view.findByText("Permission request: Bash");
    const [first, second] = [
      ...view.container.querySelectorAll("[data-slot='approval-row']"),
    ] as HTMLElement[];
    expect(first?.textContent).toMatch(
      new RegExp(
        `Repo Helper · ${SHORT} · Waiting 12 min · Paused · answer by \\S`,
      ),
    );
    const parts = [...(first?.querySelectorAll("span") ?? [])].map((part) => [
      part.textContent,
      part.className,
    ]);
    expect(parts).toContainEqual([" · Paused", "whitespace-nowrap"]);
    expect(second?.textContent).toContain("Waiting 12 min");
    expect(second?.textContent).not.toContain("Paused");
  });

  test("세션 화면의 요청 목록은 만료 뒤 이어 가는(carry_on) park 묶음이 언제 거절로 보는지와, 작업이 열려 있어 Slack에서 연 세션은 같은 스레드, 그 밖은 세션에서 이어 말하면 된다고 한 줄로 말한다", async () => {
    const parked: PendingRequest = {
      ...permission("req_1", "Bash"),
      state: "parked",
      expires_at: "2099-10-28T00:59:00.000Z",
      on_expiry: "carry_on",
    };
    for (const [continueIn, where] of [
      ["thread", "in the same thread"],
      ["session", "in the session"],
    ] as const) {
      const view = renderInbox({
        open: [],
        body: (
          <PendingAnswers
            sessionId={SESSION_ID}
            items={[parked]}
            continueIn={continueIn}
          />
        ),
      });
      expect(
        (
          await view.findByText(
            /^Paused while waiting for an answer\. With no answer by /,
          )
        ).textContent,
      ).toMatch(
        new RegExp(
          `, it counts as declined; the task stays open, and you can carry on by writing ${where}\\.$`,
        ),
      );
      view.unmount();
    }
    // Once it lapsed, its card says the task went on with the denial.
    const lapsed = renderInbox({
      open: [],
      body: (
        <PendingAnswers
          sessionId={SESSION_ID}
          items={[{ ...parked, expires_at: "2020-01-01T00:00:00.000Z" }]}
          continueIn="thread"
        />
      ),
    });
    await lapsed.findByText(
      "Nobody answered, so it counts as declined and the task carries on. The task stays open, and you can carry on by writing in the same thread.",
    );
    lapsed.unmount();
    const waiting = renderInbox({
      open: [],
      body: (
        <PendingAnswers
          sessionId={SESSION_ID}
          items={[{ ...permission("req_1", "Bash"), state: "waiting" }]}
        />
      ),
    });
    await waiting.findByText("Permission request: Bash");
    expect(waiting.queryByText(/Paused while waiting/)).toBeNull();
  });

  for (const [label, onExpiry] of [
    ["hold", "hold"],
    ["칸 없음(옛 서버)", undefined],
  ] as const) {
    test(`만료 뒤 멈춰 있는 park 묶음(${label})은 거절로 보고 이어 간다고 말하지 않고, 기한 안의 답이 이어 가며 기한이 지나면 누군가 다시 시작할 때까지 멈춰 있다고 말한다`, async () => {
      const parked: PendingRequest = {
        ...permission("req_1", "Bash"),
        state: "parked",
        expires_at: "2099-10-28T00:59:00.000Z",
        ...(onExpiry === undefined ? {} : { on_expiry: onExpiry }),
      };
      const view = renderInbox({
        open: [],
        body: (
          <PendingAnswers
            sessionId={SESSION_ID}
            items={[parked]}
            continueIn="session"
          />
        ),
      });
      expect(
        (
          await view.findByText(
            /^Paused while waiting for an answer. An answer by /,
          )
        ).textContent,
      ).toMatch(/ carries it on\.$/);
      expect(view.queryByText(/counts as declined/)).toBeNull();
      view.unmount();
      const lapsed = renderInbox({
        open: [],
        body: (
          <PendingAnswers
            sessionId={SESSION_ID}
            items={[{ ...parked, expires_at: "2020-01-01T00:00:00.000Z" }]}
            continueIn="session"
          />
        ),
      });
      await lapsed.findByText(
        "Nobody answered, so the request expired. The session stays paused until someone resumes it.",
      );
      expect(lapsed.queryByText(/carries on/)).toBeNull();
      lapsed.unmount();
    });
  }

  test("기한이 지나 일시 정지한 채 답을 받는 요청은 지금 답하면 이어 간다고 말하고, 허용 단추가 그대로 보낸다", async () => {
    const user = await setupUser();
    const view = renderInbox({
      open: [],
      body: (
        <PendingAnswers
          sessionId={SESSION_ID}
          items={[
            {
              ...permission("req_1", "Bash"),
              state: "parked",
              expires_at: "2020-01-01T00:00:00.000Z",
              on_expiry: "hold",
              expired: true,
            },
          ]}
          continueIn="session"
        />
      ),
    });
    await view.findByText(
      "Paused because the deadline passed. Answer now to carry it on.",
    );
    expect(view.queryByText(/Nobody answered/)).toBeNull();
    await user.click(view.getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(view.posted).toHaveLength(1));
    expect(view.posted[0]?.body).toMatchObject({
      request_id: "req_1",
      kind: "permission",
    });
  });

  test("대기 목록을 다시 읽으면 내게 온 이유도 다시 읽는다", async () => {
    const view = renderInbox({
      open: [QUESTION],
      layout: "summary",
      title: "README",
    });
    const open = await view.findByRole("button", { name: "Answer" });
    const line = open.parentElement as HTMLElement;
    await waitFor(() => expect(line.textContent).toContain("Waiting"));
    expect(line.textContent).not.toContain("Shared with you");
    await view.relate(["shared"]);
    await waitFor(() =>
      expect(line.textContent).toMatch(/Waiting \d+ min · Shared with you/),
    );
  });

  for (const agentHidden of [false, true]) {
    const words = agentHidden ? "Agent you can't view" : "No agent";
    test(`요약 줄은 관계를 모르면 이유를 빼고, 에이전트가 ${agentHidden ? "가려진" : "없는"} 세션은 시작한 사람이 아니라 '${words}'을 쓴다`, async () => {
      const view = renderInbox({
        open: [QUESTION],
        layout: "summary",
        title: "README",
        startedBy: "Jaesoon Jeong",
        agentHidden,
      });
      const open = await view.findByRole("button", { name: "Answer" });
      const line = open.parentElement as HTMLElement;
      await waitFor(() =>
        expect(line.textContent).toMatch(
          new RegExp(`\\?${words} · ${SHORT} · Waiting \\d+ min · Answer by `),
        ),
      );
      expect(line.textContent).not.toContain("Jaesoon Jeong");
    });
  }

  test("요약 배치에서 마지막 요청에 답해 세션이 빠지면 키보드는 받은편지함 제목으로 간다", async () => {
    const user = await setupUser();
    const view = renderInbox({
      open: [permission("req_1", "Bash")],
      layout: "summary",
    });
    await user.click(
      await view.findByRole("button", { name: `Allow: Bash · ${SHORT}` }),
    );
    await waitFor(() =>
      expect(view.queryByText("Permission request: Bash")).toBeNull(),
    );
    await waitFor(() => expect(document.activeElement?.tagName).toBe("H2"));
    expect(document.activeElement?.textContent).toBe("Waiting for an answer");
  });
});

describe("수신함에서 내가 누른 답", () => {
  /**
   * Five sessions, each waiting on one request. Each session's answer waits
   * for the test's word: `refuse` sends a refusal, `take` a receipt for the
   * first, after which the server no longer lists the request, nor the next
   * `alsoClosed` sessions. Reads after the first answer wait for `take` or
   * `answerReads`, so what the page shows before then is its own doing.
   */
  function renderFive() {
    const ids = Array.from({ length: 5 }, (): string => crypto.randomUUID());
    const open = new Map(ids.map((id) => [id, [permission("req_1", "Bash")]]));
    let waitingReads = 0;
    let posts = 0;
    const answers = new Map<string, (response: Response) => void>();
    let readsHeld: Promise<void> | undefined;
    let answerReads = () => {};
    const fakeFetch = async (request: Request) => {
      const url = new URL(request.url);
      const route = `${request.method} ${url.pathname}${url.search}`;
      if (request.method === "GET") await readsHeld;
      if (route === "GET /v1/sessions?status=needs_input") {
        waitingReads += 1;
        return json(200, {
          items: ids
            .filter((id) => open.get(id)?.length)
            .map((id) => ({ id, title: null, status: "needs_input" })),
          next_cursor: null,
        });
      }
      const list = /^GET \/v1\/sessions\/([\w-]+)\/pending-requests$/.exec(
        route,
      )?.[1];
      if (list !== undefined) {
        return json(200, { answerable: true, items: open.get(list) ?? [] });
      }
      const post = /^POST \/v1\/sessions\/([\w-]+)\/answers$/.exec(route)?.[1];
      if (post !== undefined) {
        posts += 1;
        readsHeld ??= new Promise((resolve) => {
          answerReads = resolve;
        });
        return new Promise<Response>((resolve) => answers.set(post, resolve));
      }
      return json(404, { error: { code: "NOT_FOUND", message: route } });
    };
    const client = withQueryScope(
      createApiClient({
        baseUrl: "https://console.test",
        fetch: fakeFetch as unknown as NonNullable<ApiClientOptions["fetch"]>,
      }),
      { actor: "user:u-1", workspace: "w-1" },
    );
    const queryClient = new QueryClient();
    const view = render(
      <QueryClientProvider client={queryClient}>
        <WerftProvider client={client} locale="en" renderLink={() => null}>
          <ApprovalInbox renderError={() => <p>failed</p>} layout="row" />
        </WerftProvider>
      </QueryClientProvider>,
    );
    const allowOf = (index: number) =>
      view.findByRole("button", {
        name: `Allow: Bash · ${(ids[index] as string).slice(0, 8)}`,
      });
    const reply = async (index: number, response: Response) => {
      const id = ids[index] as string;
      await waitFor(() => expect(answers.get(id)).toBeDefined());
      answers.get(id)?.(response);
    };
    const receipt = () =>
      json(202, { receipt_id: "rcpt_1", receipt_status: "accepted" });
    return {
      ...view,
      allowFirst: () => allowOf(0),
      /** Answers sent so far. */
      posts: () => posts,
      allowOf,
      /** The waiting list the shell's badge counts. */
      badge: () =>
        queryClient.getQueryData<{ items: unknown[] }>(
          queryKeysOf(client).waitingSessions,
        )?.items.length,
      waitingReads: () => waitingReads,
      answerReads: () => act(async () => answerReads()),
      /** What the console stream reads again after a frame for `index`. */
      readAgain: (index: number) =>
        act(() =>
          readConsoleAgain(queryClient, client, [ids[index] as string]),
        ),
      refuse: (index = 0) =>
        reply(
          index,
          json(400, {
            error: {
              code: "BAD_REQUEST",
              message: "refused",
              details: { reason_code: "something_else" },
            },
          }),
        ),
      take: async (alsoClosed: number) => {
        for (const id of ids.slice(0, 1 + alsoClosed)) open.set(id, []);
        await reply(0, receipt());
        answerReads();
      },
      /** The server takes the answer from the session at `index`. */
      takeOf: async (index: number) => {
        open.set(ids[index] as string, []);
        await reply(index, receipt());
      },
    };
  }

  test("누르면 서버 답 전에 배지가 5에서 4가 되고 그 줄이 빠진다", async () => {
    const user = await setupUser();
    const view = renderFive();
    const allow = await view.allowFirst();
    await view.findByText("5 sessions waiting for an answer");
    expect(view.badge()).toBe(5);
    await user.click(allow);
    await view.findByText("4 sessions waiting for an answer");
    expect(view.badge()).toBe(4);
    expect(allow.closest("[hidden]")).not.toBeNull();
    expect(view.getAllByRole("button", { name: /^Allow: / })).toHaveLength(4);
    await view.take(0);
  });

  test("서버가 거절하면 배지가 다시 5가 되고, 돌아온 줄에 거절 글귀가 보인다", async () => {
    const user = await setupUser();
    const view = renderFive();
    const allow = await view.allowFirst();
    await view.findByText("5 sessions waiting for an answer");
    await user.click(allow);
    await view.findByText("4 sessions waiting for an answer");
    const reads = view.waitingReads();
    await view.refuse();
    // Before any read comes back: the page put back what it took.
    await view.findByText("5 sessions waiting for an answer");
    expect(view.waitingReads()).toBe(reads);
    expect(view.badge()).toBe(5);
    expect(allow.closest("[hidden]")).toBeNull();
    expect(view.getByText("The request was refused.")).toBeTruthy();
    // The keyboard is back where the answer was sent from.
    expect(document.activeElement === allow).toBe(true);
    await view.answerReads();
  });

  test("성공하면 다시 읽어 실제 값으로 맞춘다: 그사이 다른 사람이 닫은 세션도 빠진다", async () => {
    const user = await setupUser();
    const view = renderFive();
    const allow = await view.allowFirst();
    await view.findByText("5 sessions waiting for an answer");
    const reads = view.waitingReads();
    await user.click(allow);
    await view.findByText("4 sessions waiting for an answer");
    await view.take(1);
    await view.findByText("3 sessions waiting for an answer");
    expect(view.badge()).toBe(3);
    expect(view.waitingReads()).toBeGreaterThan(reads);
    expect(allow.isConnected).toBe(false);
  });

  /** A's answer, then B's while A's is on its way, then A is refused. */
  async function refusedUnderAnother() {
    const user = await setupUser();
    const view = renderFive();
    await view.findByText("5 sessions waiting for an answer");
    const allowA = await view.allowOf(0);
    const allowB = await view.allowOf(1);
    await user.click(allowA);
    await view.findByText("4 sessions waiting for an answer");
    // B writes the waiting list after A did.
    await new Promise((resolve) => setTimeout(resolve, 5));
    await user.click(allowB);
    await view.findByText("3 sessions waiting for an answer");
    await view.refuse(0);
    return { view, allowA, allowB };
  }
  const shown = (node: HTMLElement) =>
    node.isConnected && node.closest("[hidden]") === null;

  test("A의 답이 가는 사이 B에 답한 뒤 A가 거절되면, 읽기 전에 A 줄이 거절 글귀와 돌아오고 키보드는 보낸 버튼에 온다", async () => {
    const { view, allowA, allowB } = await refusedUnderAnother();
    await view.findByText("The request was refused.");
    expect(
      view
        .queryAllByText(/sessions waiting for an answer/)
        .map((node) => node.textContent),
    ).toEqual(["4 sessions waiting for an answer"]);
    expect(view.badge()).toBe(4);
    expect(shown(allowA)).toBe(true);
    expect(shown(allowB)).toBe(false);
    expect(document.activeElement === allowA).toBe(true);
    await view.takeOf(1);
    await view.answerReads();
  });

  test("A가 거절된 뒤 B가 가는 동안 읽어도 B는 돌아오지 않고, B가 끝나고 다시 읽은 뒤에도 A 줄과 거절 글귀가 남는다", async () => {
    const { view, allowB } = await refusedUnderAnother();
    await view.findByText("The request was refused.");
    await view.answerReads();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(
      view
        .queryAllByText(/sessions waiting for an answer/)
        .map((node) => node.textContent),
    ).toEqual(["4 sessions waiting for an answer"]);
    expect(shown(allowB)).toBe(false);
    await view.takeOf(1);
    await waitFor(() => expect(allowB.isConnected).toBe(false));
    expect(view.badge()).toBe(4);
    expect(view.getByText("4 sessions waiting for an answer")).toBeTruthy();
    expect(view.getByText("The request was refused.")).toBeTruthy();
  });

  test("(c) 답이 가는 동안 스트림이 부른 읽기가 옛 목록을 가져와도, 숨긴 줄은 답할 수 있는 채로 다시 나오지 않는다", async () => {
    const user = await setupUser();
    const view = renderFive();
    const allow = await view.allowFirst();
    await view.findByText("5 sessions waiting for an answer");
    await user.click(allow);
    await view.findByText("4 sessions waiting for an answer");
    // The server has not taken the answer yet: the reads still list it.
    await view.readAgain(0);
    await view.answerReads();
    await view.findByText("5 sessions waiting for an answer");
    // Shown again as the read says, but a press sends nothing more.
    expect(shown(allow)).toBe(true);
    expect(allow.getAttribute("aria-disabled")).toBe("true");
    await user.click(allow);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(view.posts()).toBe(1);
    await view.take(0);
  });
});
