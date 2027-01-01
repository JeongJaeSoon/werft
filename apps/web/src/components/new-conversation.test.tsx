import { describe, expect, test } from "bun:test";
import type { ApiClient } from "@werft-ai/client";
import {
  agentSessionListsFilter,
  sessionListsFilter,
  withQueryScope,
} from "@werft-ai/core";
import {
  resizeViewport,
  setupUser,
  whyNot,
} from "@werft-ai/ui/test-support/dom";
import { agentOverviewKo as agentsKo } from "../i18n/agent-overview.ts";
import {
  apiError,
  json,
  KEY_SERVICE_SAID,
  keyServiceError,
  me,
  RECEIPT_ID,
  SCOPE,
} from "../test-support/fake-api.ts";
import { workAgent, workRoutes } from "../test-support/fake-work.ts";
import { appHarness } from "../test-support/render-app.tsx";
import { startShareScope } from "./new-conversation.tsx";

const { cleanup, renderAt, screen, waitFor, within } = await appHarness();

const TEAM_HINT =
  "이 에이전트의 담당 팀과 추가된 팀의 사람들이 봅니다. 이 에이전트의 관리자와 오너도 봅니다. 말을 보탠 사람이 모두 여기에 들면 MCP 서버를 에이전트 계정으로 부릅니다.";
const PRIVATE_HINT =
  "나만 봅니다. 내가 연결한 MCP 서버는 내 계정으로 부릅니다. 나중에 팀과 이어가려면 새 팀 세션을 엽니다.";

type Posted = { readonly headers: Headers; readonly body: unknown };

function start({
  who = me(),
  agent = workAgent("결제 담당"),
  answer,
}: {
  who?: ReturnType<typeof me>;
  agent?: ReturnType<typeof workAgent>;
  answer?: () => Response | Promise<Response>;
} = {}) {
  const session = crypto.randomUUID();
  const at = `/dm/${agent.id}`;
  const rendered = renderAt(`${at}?panel=open`, {
    "GET /v1/auth/me": () => json(200, who),
    ...workRoutes({ agents: [agent] }),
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
  return { ...rendered, agent, at, session, posted };
}

const NAME = "새 세션";

async function openDialog() {
  const user = await setupUser();
  const trigger = await screen.findByRole("button", { name: NAME });
  await waitFor(() => expect(trigger.hasAttribute("disabled")).toBe(false));
  await user.click(trigger);
  const dialog = await screen.findByRole("dialog", { name: NAME });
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

  test("nothing remembered: the line says the agent's team and the request sends workspace", async () => {
    const { agent, posted, session, history } = start();
    const { user, dialog, text, shareLine } = await openDialog();
    await waitFor(() => expect(shareLine()?.textContent).toBe(TEAM_HINT));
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

  test("teams added to the agent are named beside the one that manages it", async () => {
    start({
      agent: {
        ...workAgent("결제 담당"),
        audience_teams: ["정산 팀", "법무 팀"],
      },
    });
    const { shareLine } = await openDialog();
    await waitFor(() =>
      expect(shareLine()?.textContent).toStartWith(
        "이 팀의 사람들이 봅니다: 정산 팀 및 법무 팀. 이 에이전트의 관리자와 오너도 봅니다.",
      ),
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
});

describe("the window a new session starts in", () => {
  test("an empty message is not sent, and the button says why", async () => {
    const { posted } = start();
    const { user, dialog, text } = await openDialog();
    await user.type(text, "   ");
    const send = within(dialog).getByRole("button", { name: "보내기" });
    expect(await whyNot(user, send)).toBe("첫 글을 적어 주세요.");
    expect(posted()).toEqual([]);
  });

  test("a message over 32 KB of UTF-8 is not sent, whatever its number of letters", async () => {
    const { posted } = start();
    const { user, dialog, text } = await openDialog();
    await user.click(text);
    // 10,923 three-byte characters: 32,769 bytes.
    await user.paste("가".repeat(10_923));
    const send = within(dialog).getByRole("button", { name: "보내기" });
    expect(await whyNot(user, send)).toBe(
      "메시지가 너무 깁니다. 32KB(UTF-8) 이하로 줄이세요. 한글은 한 글자가 3바이트입니다.",
    );
    expect(text.getAttribute("aria-invalid")).toBe("true");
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

  test("it opens with the message focused and no agent to pick", async () => {
    start();
    const { dialog, text } = await openDialog();
    expect(document.activeElement === text).toBe(true);
    expect(within(dialog).queryAllByRole("radio")).toHaveLength(0);
  });

  const UNSTARTABLE: Record<string, ReturnType<typeof workAgent>> = {
    stopped: workAgent("정지됨", { stopped: true }),
    "waiting for a budget": {
      ...workAgent("예산 없음"),
      awaiting_budget: { owners: ["정서윤"], more_owners: 0 },
    },
  };
  for (const what of Object.keys(UNSTARTABLE)) {
    test(`an agent ${what} starts nothing`, async () => {
      start({ agent: UNSTARTABLE[what] as ReturnType<typeof workAgent> });
      const trigger = await screen.findByRole("button", { name: NAME });
      expect(trigger.hasAttribute("disabled")).toBe(true);
    });
  }

  test("a refusal stays in the dialog with the message kept", async () => {
    const { at, posted, history } = start({
      answer: () =>
        apiError(409, "CREDENTIAL_UNBOUND", "Release lost a binding"),
    });
    const { user, text } = await openDialog();
    await user.type(text, "요약해 주세요{Enter}");
    expect((await screen.findByRole("alert")).textContent).toContain(
      "에이전트 관리자에게 문의하세요",
    );
    expect(posted()).toHaveLength(1);
    expect(text.value).toBe("요약해 주세요");
    expect(history.location.pathname).toBe(at);
  });

  const unsupported = (details: Record<string, string>) => () =>
    apiError(409, "UNSUPPORTED_CAPABILITY", "refused", false, details);
  for (const [what, answer, said] of [
    [
      "a skill the engine takes none of, named",
      unsupported({ reason_code: "feature_unsupported", bundle: "lint" }),
      "이 에이전트의 엔진은 스킬을 받지 않는데 lint 스킬이 필수로 지정되어 있습니다. 에이전트나 워크스페이스의 스킬 지정에서 lint 스킬을 빼야 세션을 시작할 수 있습니다.",
    ],
    [
      "skills the engine does not take, none named",
      unsupported({ reason_code: "feature_unsupported", bundle: "" }),
      "이 에이전트의 실행 환경은 스킬을 지원하지 않습니다. 에이전트나 워크스페이스의 스킬 지정을 확인하세요.",
    ],
    [
      "a skill nobody approved",
      unsupported({ reason_code: "bundle_not_approved", bundle: "notes" }),
      "notes 스킬을 이 세션에 줄 수 없어 시작할 수 없습니다. 에이전트의 스킬에서 지정을 확인하세요.",
    ],
    [
      "settings whose tools have no Skill",
      unsupported({ reason_code: "skill_tool_not_allowed", bundle: "notes" }),
      "notes 스킬을 쓰려면 지금 설정의 도구에 Skill이 있어야 합니다.",
    ],
    ["a key service that does not answer", keyServiceError, KEY_SERVICE_SAID],
  ] as const) {
    test(`refused over ${what}: the dialog says what to do`, async () => {
      start({ answer });
      const { user, text } = await openDialog();
      await user.type(text, "요약해 주세요{Enter}");
      expect((await screen.findByRole("alert")).textContent).toContain(said);
    });
  }

  test("refused over settings this build cannot read: the dialog names them, and copies the whole id", async () => {
    const settings = `sha256:${"2".repeat(64)}`;
    start({
      answer: () =>
        apiError(409, "AGENT_SETTINGS_UNAVAILABLE", "unreadable", false, {
          reason_code: "settings_unreadable",
          settings_id: settings,
          unreadable: "policy_pins_unreadable",
        }),
    });
    // After the user-event setup, which installs a clipboard of its own.
    const { user, text } = await openDialog();
    const written: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (copied: string) => {
          written.push(copied);
        },
      },
    });
    try {
      await user.type(text, "요약해 주세요{Enter}");
      const alert = await screen.findByRole("alert");
      const shown = alert.querySelector("[data-settings-id]") as HTMLElement;
      // One whole text, clipped on screen to the prefix and 12 digits.
      expect(shown.textContent).toBe(settings);
      expect(shown.className).toContain("max-w-[19ch]");
      await user.click(
        within(alert).getByRole("button", { name: "설정 ID 복사" }),
      );
      await waitFor(() => expect(written).toEqual([settings]));
    } finally {
      Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  test("only a refusal over a budget of 0 has the agents read again, so the page says who waits for one", async () => {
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
      const { user, text } = await openDialog();
      const reads = () =>
        api.calls.filter((call) => call.path === "/v1/agents").length;
      const before = reads();
      await user.type(text, "요약해 주세요{Enter}");
      await screen.findByRole("alert");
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
    await screen.findByRole("alert");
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

  test("until the answer comes neither Escape nor Cancel closes it", async () => {
    let answer: (response: Response) => void = () => undefined;
    const { session, history } = start({
      answer: () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    });
    const { user, dialog, text } = await openDialog();
    await user.type(text, "요약{Enter}");
    await within(dialog).findByRole("button", { name: "보내는 중…" });
    await user.keyboard("{Escape}");
    await user.click(within(dialog).getByRole("button", { name: "취소" }));
    expect(dialog.isConnected).toBe(true);
    answer(
      json(201, {
        session_id: session,
        turn_id: "1",
        receipt_id: RECEIPT_ID,
        receipt_status: "accepted",
        status: "queued",
      }),
    );
    await waitFor(() =>
      expect(history.location.pathname).toBe(`/sessions/${session}`),
    );
  });

  test("a session made has every list of sessions read again", async () => {
    const { session, history, services } = start();
    const { queryClient } = services;
    const asked: string[] = [];
    const invalidate = queryClient.invalidateQueries.bind(queryClient);
    queryClient.invalidateQueries = ((filters) => {
      asked.push(JSON.stringify(filters?.queryKey));
      return invalidate(filters);
    }) as typeof queryClient.invalidateQueries;
    const { user, text } = await openDialog();
    await user.type(text, "요약{Enter}");
    await waitFor(() =>
      expect(history.location.pathname).toBe(`/sessions/${session}`),
    );
    const client = withQueryScope({} as ApiClient, SCOPE);
    for (const list of [
      sessionListsFilter(client),
      agentSessionListsFilter(client),
    ])
      expect(asked).toContain(JSON.stringify(list.queryKey));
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
    await screen.findByRole("alert");
    // The reason first, then the dialog.
    await first.user.keyboard("{Escape}{Escape}");
    await waitFor(() => expect(first.dialog.isConnected).toBe(false));
    const again = await openDialog();
    // The last refusal is not shown again.
    expect(within(again.dialog).queryAllByRole("alert")).toHaveLength(0);
    await again.user.click(
      within(again.dialog).getByRole("button", { name: "보내기" }),
    );
    await waitFor(() => expect(posted()).toHaveLength(2));
    const [sent, resent] = posted().map((call) =>
      call.headers.get("Idempotency-Key"),
    );
    expect(resent).toBe(sent as string);
  });

  test("Escape closes it and gives focus back to the button", async () => {
    start();
    const { user, trigger, dialog } = await openDialog();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(dialog.isConnected).toBe(false));
    expect(document.activeElement === trigger).toBe(true);
  });

  test.each([
    [{}, "워크스페이스의 멤버만 할 수 있습니다."],
    [
      { restricted: ["session.submit" as const] },
      "워크스페이스 오너가 이 일을 할 권한을 제한했습니다. 필요하면 오너에게 문의하세요.",
    ],
  ])(
    "without sessions:write the button is off and says why (%p)",
    async (denied, why) => {
      start({
        who: {
          ...me(
            me().principal.scopes.filter((scope) => scope !== "sessions:write"),
          ),
          ...denied,
        },
      });
      const trigger = await screen.findByRole("button", { name: NAME });
      expect(trigger.hasAttribute("disabled")).toBe(true);
      expect(trigger.getAttribute("title")).toBe(why);
    },
  );
});

test("the words the console keeps for a new session are in three languages", async () => {
  const { agentOverviewEn, agentOverviewJa } = await import(
    "../i18n/agent-overview.ts"
  );
  const keys = Object.keys(agentsKo).filter((key) =>
    key.startsWith("agent.newSession."),
  ) as (keyof typeof agentsKo)[];
  expect(keys.length).toBeGreaterThan(0);
  for (const key of keys)
    for (const other of [agentOverviewEn, agentOverviewJa]) {
      expect(other[key].trim() === "").toBe(false);
      expect(other[key] === agentsKo[key]).toBe(false);
    }
});
