import { describe, expect, test } from "bun:test";
import { resizeViewport, setupUser } from "@werft-ai/ui/test-support/dom";
import { agentOverviewKo as agentsKo } from "../i18n/agent-overview.ts";
import { apiError, json, me, RECEIPT_ID } from "../test-support/fake-api.ts";
import { workAgent, workRoutes } from "../test-support/fake-work.ts";
import { appHarness } from "../test-support/render-app.tsx";
import { shareLineKey, startShareScope } from "./new-conversation.tsx";

const { cleanup, renderAt, screen, waitFor, within } = await appHarness();

const WORKSPACE_HINT =
  "워크스페이스 모두가 봅니다. MCP 서버는 워크스페이스 연결로 부릅니다.";
const TEAM_HINT =
  "이 에이전트의 담당 팀과 관리자가 봅니다. 말을 보탠 사람이 모두 담당 팀이나 관리자이면 MCP 서버를 에이전트 계정으로 부릅니다.";
const PRIVATE_HINT =
  "나만 봅니다. 내가 연결한 MCP 서버는 내 계정으로 부릅니다. 나중에 팀과 이어가려면 새 팀 세션을 엽니다.";

type Posted = { readonly headers: Headers; readonly body: unknown };

function start({
  who = me(),
  agents = [workAgent("결제 담당")],
  answer,
}: {
  who?: ReturnType<typeof me>;
  agents?: ReturnType<typeof workAgent>[];
  answer?: () => Response;
} = {}) {
  const session = crypto.randomUUID();
  const rendered = renderAt("/inbox", {
    "GET /v1/auth/me": () => json(200, who),
    ...workRoutes({ agents }),
    "POST /v1/sessions":
      answer ??
      (() =>
        json(201, {
          session_id: session,
          turn_id: "1",
          receipt_id: RECEIPT_ID,
          receipt_status: "accepted",
          status: "queued",
        })),
  });
  const posted = (): Posted[] =>
    rendered.api.calls
      .filter((call) => call.method === "POST" && call.path === "/v1/sessions")
      .map(({ headers, body }) => ({ headers, body }));
  return { ...rendered, session, posted };
}

async function openDialog() {
  const user = await setupUser();
  const trigger = await screen.findByRole("button", { name: "새 대화" });
  await user.click(trigger);
  const dialog = await screen.findByRole("dialog", { name: "새 대화" });
  const text = within(dialog).getByLabelText("첫 글") as HTMLTextAreaElement;
  const shareLine = () =>
    dialog.querySelector<HTMLElement>("[data-share-scope]");
  return { user, trigger, dialog, text, shareLine };
}

describe("who sees the session the dialog starts", () => {
  for (const [saved, sent] of [
    [undefined, "workspace"],
    ["workspace", "workspace"],
    ["private", "private"],
    ["people", "workspace"],
  ] as const) {
    test(`remembered ${saved ?? "nothing"} → sends ${sent}`, () => {
      expect(startShareScope(saved)).toBe(sent);
    });
  }

  for (const [scope, limited, key] of [
    ["private", false, "agent.newSession.share.privateHint"],
    ["private", true, "agent.newSession.share.privateHint"],
    ["workspace", false, "agent.newSession.share.workspaceHint"],
    ["workspace", true, "agent.newSession.share.teamHint"],
  ] as const) {
    test(`${scope}${limited ? ", team-limited agent" : ""} → ${key}`, () => {
      expect(shareLineKey(scope, limited)).toBe(key);
    });
  }

  test("nothing remembered: the line says the workspace and the request sends workspace", async () => {
    const agent = workAgent("결제 담당");
    const { posted, session, history } = start({ agents: [agent] });
    const { user, dialog, text, shareLine } = await openDialog();
    await waitFor(() => expect(shareLine()?.textContent).toBe(WORKSPACE_HINT));
    expect(shareLine()?.dataset.shareScope).toBe("workspace");
    await user.type(text, "배포 상태를 알려 주세요{Enter}");
    await waitFor(() => expect(posted()).toHaveLength(1));
    expect(posted()[0]?.body).toEqual({
      agent_id: agent.id,
      message: "배포 상태를 알려 주세요",
      share_scope: "workspace",
      remember_share_scope: false,
    });
    await waitFor(() =>
      expect(history.location.pathname).toBe(`/sessions/${session}`),
    );
    expect(dialog.isConnected).toBe(false);
  });

  test("nothing remembered, an agent whose team alone sees: the team line, and workspace sent", async () => {
    const agent = workAgent("결제 담당", { audienceLimited: true });
    const { posted } = start({ agents: [agent] });
    const { user, text, shareLine } = await openDialog();
    await waitFor(() => expect(shareLine()?.textContent).toBe(TEAM_HINT));
    await user.type(text, "요약{Enter}");
    await waitFor(() => expect(posted()).toHaveLength(1));
    expect((posted()[0]?.body as { share_scope: string }).share_scope).toBe(
      "workspace",
    );
  });

  test("private remembered: the private line, and private sent", async () => {
    const { posted } = start({
      who: { ...me(), session_defaults: { share_scope: "private" } },
    });
    const { user, text, shareLine } = await openDialog();
    await waitFor(() => expect(shareLine()?.textContent).toBe(PRIVATE_HINT));
    expect(shareLine()?.dataset.shareScope).toBe("private");
    await user.type(text, "요약{Enter}");
    await waitFor(() => expect(posted()).toHaveLength(1));
    expect(posted()[0]?.body).toMatchObject({
      share_scope: "private",
      remember_share_scope: false,
    });
  });

  test("the lines are the new-session window's own words", () => {
    expect([
      agentsKo["agent.newSession.share.workspaceHint"],
      agentsKo["agent.newSession.share.teamHint"],
      agentsKo["agent.newSession.share.privateHint"],
    ]).toEqual([WORKSPACE_HINT, TEAM_HINT, PRIVATE_HINT]);
  });
});

describe("the new conversation dialog", () => {
  test("an empty message sends nothing, says why and puts focus on the box", async () => {
    const { posted } = start();
    const { user, dialog, text } = await openDialog();
    await user.type(text, "   ");
    await user.click(within(dialog).getByRole("button", { name: "보내기" }));
    expect(within(dialog).getByText("첫 글을 적어 주세요.").isConnected).toBe(
      true,
    );
    expect(text.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement === text).toBe(true);
    expect(posted()).toEqual([]);
  });

  test("Shift+Enter breaks the line; the button sends both lines", async () => {
    const { posted } = start();
    const { user, dialog, text } = await openDialog();
    await user.type(text, "첫 줄{Shift>}{Enter}{/Shift}둘째 줄");
    expect(text.value).toBe("첫 줄\n둘째 줄");
    expect(posted()).toEqual([]);
    await user.click(within(dialog).getByRole("button", { name: "보내기" }));
    await waitFor(() => expect(posted()).toHaveLength(1));
    expect((posted()[0]?.body as { message: string }).message).toBe(
      "첫 줄\n둘째 줄",
    );
  });

  test("on a phone Enter breaks the line and no key is told of", async () => {
    const { posted } = start();
    const { user, dialog, text } = await openDialog();
    expect(dialog.textContent).toContain("Shift+Enter");
    await resizeViewport(390);
    try {
      expect(dialog.textContent).not.toContain("Enter");
      expect(dialog.textContent).toContain("세션 제목이 됩니다");
      await user.type(text, "첫 줄{Enter}둘째 줄");
      expect(text.value).toBe("첫 줄\n둘째 줄");
      expect(posted()).toEqual([]);
    } finally {
      await resizeViewport(1280);
    }
  });

  test("a stopped agent can't be picked; the first that can is", async () => {
    const stopped = workAgent("정지됨", { stopped: true });
    const live = workAgent("결제 담당");
    const { posted } = start({ agents: [stopped, live] });
    const { user, dialog, text } = await openDialog();
    await waitFor(() =>
      expect(
        within(dialog)
          .getAllByRole("radio")
          .map((radio) => [
            radio.getAttribute("value") === live.id ? "live" : "stopped",
            radio.getAttribute("aria-checked"),
            radio.hasAttribute("disabled"),
          ]),
      ).toEqual([
        ["stopped", "false", true],
        ["live", "true", false],
      ]),
    );
    // The list scrolls: the rows' own padding keeps the radios' focus ring from being cut.
    for (const radio of within(dialog).getAllByRole("radio")) {
      expect(radio.closest("[data-agent]")?.className.split(" ")).toEqual(
        expect.arrayContaining(["px-3", "min-h-10"]),
      );
    }
    await user.type(text, "요약{Enter}");
    await waitFor(() => expect(posted()).toHaveLength(1));
    expect((posted()[0]?.body as { agent_id: string }).agent_id).toBe(live.id);
  });

  test("the dialog focuses the agent search on open; with the one agent known, the message", async () => {
    start({
      agents: Array.from({ length: 9 }, (_, n) => workAgent(`에이전트 ${n}`)),
    });
    const { dialog } = await openDialog();
    expect(
      document.activeElement === within(dialog).getByRole("searchbox"),
    ).toBe(true);
    cleanup();

    start();
    const { text } = await openDialog();
    expect(document.activeElement === text).toBe(true);
  });

  test("each row says the agent's state once: its dot, or the words that hold it", async () => {
    start({
      agents: [
        workAgent("바쁨", { running: 1 }),
        workAgent("정지됨", { stopped: true }),
        {
          ...workAgent("예산 없음"),
          awaiting_budget: { owners: ["정서윤"], more_owners: 0 },
        },
      ],
    });
    const { dialog } = await openDialog();
    const rows = within(dialog)
      .getAllByRole("radio")
      .map((radio) => radio.closest("[data-agent]") as HTMLElement);
    expect(
      rows.map((row) => [
        row.textContent?.match(/진행 중|긴급 정지|예산을 기다리는 중/g),
        row
          .querySelector("[data-slot=status-dot]")
          ?.getAttribute("data-status"),
      ]),
    ).toEqual([
      [["진행 중"], "run"],
      [["긴급 정지"], "failed"],
      [["예산을 기다리는 중"], "wait"],
    ]);
  });

  test("an agent waiting for a budget can't be picked and says so", async () => {
    const waiting = {
      ...workAgent("예산 없음"),
      awaiting_budget: { owners: ["정서윤"], more_owners: 0 },
    };
    start({ agents: [waiting, workAgent("결제 담당")] });
    const { dialog } = await openDialog();
    await waitFor(() =>
      expect(
        within(dialog)
          .getAllByRole("radio")
          .map((radio) => radio.hasAttribute("disabled")),
      ).toEqual([true, false]),
    );
    expect(within(dialog).getByText("예산을 기다리는 중").isConnected).toBe(
      true,
    );
  });

  test("no agent to talk to: the dialog says so and sends nothing", async () => {
    const { posted } = start({ agents: [] });
    const { user, dialog, text } = await openDialog();
    expect(
      within(dialog).getByText("말을 걸 수 있는 에이전트가 없습니다.")
        .isConnected,
    ).toBe(true);
    await user.type(text, "요약{Enter}");
    expect(
      within(dialog).getByText("에이전트를 골라 주세요.").isConnected,
    ).toBe(true);
    expect(posted()).toEqual([]);
  });

  test("a refusal stays in the dialog with the message kept", async () => {
    const { posted, history } = start({
      answer: () =>
        apiError(409, "CREDENTIAL_UNBOUND", "Release lost a binding"),
    });
    const { user, dialog, text } = await openDialog();
    await user.type(text, "요약해 주세요{Enter}");
    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      "에이전트 관리자에게 문의하세요",
    );
    expect(posted()).toHaveLength(1);
    expect(text.value).toBe("요약해 주세요");
    expect(history.location.pathname).toBe("/inbox");
  });

  test("only a refusal over a budget of 0 has the agents read again, so the list says who waits for one", async () => {
    for (const [reason_code, again] of [
      ["agent_budget_zero", true],
      ["agent_inactive", false],
    ] as const) {
      const { api, posted, services } = start({
        answer: () =>
          apiError(409, "AGENT_NOT_RUNNABLE", "refused", false, {
            reason_code,
          }),
      });
      const { user, dialog, text } = await openDialog();
      const reads = () =>
        api.calls.filter((call) => call.path === "/v1/agents").length;
      const before = reads();
      await user.type(text, "요약해 주세요{Enter}");
      await within(dialog).findByRole("alert");
      expect(posted()).toHaveLength(1);
      await waitFor(() => expect(services.queryClient.isFetching()).toBe(0));
      expect(reads() > before, reason_code).toBe(again);
      cleanup();
    }
  });

  test("an answer that never came: sending again reuses the key, a changed message gets a new one", async () => {
    const { posted } = start({
      answer: () => apiError(503, "UNAVAILABLE", "try again"),
    });
    const { user, dialog, text } = await openDialog();
    await user.type(text, "요약{Enter}");
    await within(dialog).findByRole("alert");
    await user.click(within(dialog).getByRole("button", { name: "보내기" }));
    await waitFor(() => expect(posted()).toHaveLength(2));
    await user.type(text, "!{Enter}");
    await waitFor(() => expect(posted()).toHaveLength(3));
    const [first, again, changed] = posted().map((call) =>
      call.headers.get("Idempotency-Key"),
    );
    expect(again).toBe(first as string);
    expect(changed === first).toBe(false);
  });

  test("an answer that never came, then another agent picked: the same words go under a new key", async () => {
    const first = workAgent("결제 담당");
    const second = workAgent("배포 담당");
    const { posted } = start({
      agents: [first, second],
      answer: () => apiError(503, "UNAVAILABLE", "try again"),
    });
    const { user, dialog, text } = await openDialog();
    await user.type(text, "요약{Enter}");
    await within(dialog).findByRole("alert");
    await user.click(within(dialog).getByRole("radio", { name: /배포 담당/ }));
    await user.click(within(dialog).getByRole("button", { name: "보내기" }));
    await waitFor(() => expect(posted()).toHaveLength(2));
    const [sent, resent] = posted();
    expect(sent?.body).toMatchObject({
      agent_id: first.id,
      message: "요약",
    });
    expect(resent?.body).toMatchObject({
      agent_id: second.id,
      message: "요약",
    });
    expect(
      resent?.headers.get("Idempotency-Key") ===
        sent?.headers.get("Idempotency-Key"),
    ).toBe(false);
  });

  test("closed by mistake and opened again, the message is still there", async () => {
    start();
    const first = await openDialog();
    await first.user.type(first.text, "길게 쓰던 글");
    await first.user.keyboard("{Escape}");
    await waitFor(() => expect(first.dialog.isConnected).toBe(false));
    const again = await openDialog();
    expect(again.text.value).toBe("길게 쓰던 글");
  });

  test("an unanswered send, closed and opened again, goes again under the same key", async () => {
    const { posted } = start({
      answer: () => apiError(503, "UNAVAILABLE", "try again"),
    });
    const first = await openDialog();
    await first.user.type(first.text, "요약{Enter}");
    await within(first.dialog).findByRole("alert");
    await first.user.keyboard("{Escape}");
    await waitFor(() => expect(first.dialog.isConnected).toBe(false));
    const again = await openDialog();
    // The last refusal is not shown again.
    expect(within(again.dialog).queryByRole("alert")).toBeNull();
    await again.user.click(
      within(again.dialog).getByRole("button", { name: "보내기" }),
    );
    await waitFor(() => expect(posted()).toHaveLength(2));
    const [sent, resent] = posted().map((call) =>
      call.headers.get("Idempotency-Key"),
    );
    expect(resent).toBe(sent as string);
  });

  test("after a session is made, the next one starts empty", async () => {
    const { posted, history, session } = start();
    const first = await openDialog();
    await first.user.type(first.text, "요약{Enter}");
    await waitFor(() =>
      expect(history.location.pathname).toBe(`/sessions/${session}`),
    );
    const again = await openDialog();
    expect(again.text.value).toBe("");
    expect(posted()).toHaveLength(1);
  });

  test("Escape closes it and gives focus back to the row", async () => {
    start();
    const { user, trigger, dialog } = await openDialog();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(dialog.isConnected).toBe(false));
    expect(document.activeElement === trigger).toBe(true);
  });

  test.each([
    [{}, "sessions:write 권한이 있어야 할 수 있습니다."],
    [
      { restricted: ["session.submit" as const] },
      "워크스페이스 어드민이 이 일을 할 권한을 제한했습니다. 필요하면 어드민에게 문의하세요.",
    ],
  ])(
    "without sessions:write the row is off and says why (%p)",
    async (denied, why) => {
      start({
        who: {
          ...me(
            me().principal.scopes.filter((scope) => scope !== "sessions:write"),
          ),
          ...denied,
        },
      });
      const trigger = await screen.findByRole("button", { name: "새 대화" });
      expect(trigger.hasAttribute("disabled")).toBe(true);
      expect(trigger.getAttribute("title")).toBe(why);
    },
  );
});
