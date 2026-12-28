import { describe, expect, test } from "bun:test";
import type { AuthMeResponse, SessionDetail } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { AGENT_ID, agentServer, TEAM_ID } from "../test-support/fake-agents.ts";
import {
  apiError,
  json,
  me,
  type Recorded,
  USER_ID,
} from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const AT = "2026-12-17T05:00:00.000Z";
const SESSION_ID = crypto.randomUUID();
const SHARE_PATH = `/v1/sessions/${SESSION_ID}/share`;
const CHANGE = "누가 보나 변경";
const CONTINUE = "팀 세션으로 이어가기";
const WARNING =
  "좁히면 다시 넓힐 수 없습니다. 이 세션은 나만 보게 되고, 팀과 이어가려면 새 팀 세션을 엽니다.";

const detail = {
  id: SESSION_ID,
  title: "결제 점검",
  revision: 4,
  admission_state: "active",
  status: "idle",
  runtime: null,
  repository_id: "demo",
  current_turn_id: null,
  queued_turn_count: 0,
  model: null,
  last_event_at: AT,
  created_at: AT,
  updated_at: AT,
  execution: null,
  checkpoint_revision: 0,
  pending_request_count: 0,
  attention: null,
  channel: "web",
  created_by: { user_id: USER_ID, display_name: "Owner" },
  agent: {
    id: AGENT_ID,
    name: "결제 담당",
    settings_version_no: 1,
    settings_label: null,
    settings_is_active: true,
  },
  durability: {
    last_transcript_persisted_at: AT,
    checkpoint_committed_at: AT,
    checkpoint_revision: 0,
    last_completed_turn_id: "1",
    last_checkpointed_turn_id: "1",
    checkpoint_pending_reason: null,
    checkpoint_fallback_revision: null,
    context_reset_turn_id: null,
  },
} as SessionDetail;

const shareOf = (over: Record<string, unknown> = {}) => ({
  session_id: SESSION_ID,
  scope: "workspace",
  user_ids: [],
  team_ids: [],
  revision: 2,
  updated_by: null,
  updated_at: null,
  audience_limited: false,
  ...over,
});

type Routes = Record<
  string,
  (request: Request) => Response | Promise<Response>
>;

/** An agent with active settings on a live connection, so a session starts. */
async function published() {
  const server = agentServer({ settingsRepository: "sample-app" });
  const routes = server.routes as Routes;
  await routes[`PATCH /v1/agents/${AGENT_ID}`]?.(
    new Request(`http://test/v1/agents/${AGENT_ID}`, {
      method: "PATCH",
      body: JSON.stringify({ connection_id: "anthropic-main" }),
    }),
  );
  return server;
}

/**
 * The session's screen over `share`; a POST to the share answers `answer`
 * when given, else saves the body as the new share one revision on.
 */
async function routes({
  session = detail,
  share = shareOf(),
  who = me(),
  answer,
}: {
  session?: SessionDetail;
  share?: Record<string, unknown>;
  who?: AuthMeResponse;
  answer?: () => Response;
} = {}) {
  let current = share;
  const server = await published();
  return {
    ...server.routes,
    "GET /v1/auth/me": () => json(200, who),
    [`GET /v1/sessions/${SESSION_ID}`]: () => json(200, session),
    [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
      json(200, { answerable: true, items: [] }),
    [`GET /v1/sessions/${SESSION_ID}/events`]: (request: Request) =>
      new Promise<Response>((_, reject) =>
        request.signal.addEventListener("abort", () =>
          reject(new DOMException("aborted", "AbortError")),
        ),
      ),
    [`GET ${SHARE_PATH}`]: () => json(200, current),
    [`POST ${SHARE_PATH}`]: async (request: Request) => {
      if (answer) return answer();
      const body = (await request.json()) as Record<string, unknown>;
      current = shareOf({
        user_ids: [],
        team_ids: [],
        ...body,
        expected_revision: undefined,
        revision: (current.revision as number) + 1,
      });
      return json(200, { share: current, receipt_id: crypto.randomUUID() });
    },
  };
}

const sharePosts = (api: { calls: readonly Recorded[] }) =>
  api.calls
    .filter((call) => call.method === "POST" && call.path === SHARE_PATH)
    .map((call) => call.body);

/** The meta line's share piece; its label and value are separate nodes. */
const shareLine = (text?: string) =>
  screen.findAllByText((_, element) =>
    text === undefined
      ? (element?.textContent?.startsWith("공유 범위: ") ?? false)
      : element?.textContent === `공유 범위: ${text}`,
  );

async function openChange() {
  const user = await setupUser();
  await user.click(await screen.findByRole("button", { name: CHANGE }));
  return { user, dialog: await screen.findByRole("dialog") };
}

const radio = (dialog: HTMLElement, name: string) =>
  within(dialog).getByRole("radio", { name });
const radios = (dialog: HTMLElement) =>
  within(dialog)
    .getAllByRole("radio")
    .map((item) => [
      item.getAttribute("value"),
      item.getAttribute("aria-checked"),
    ]);
const hintOf = (dialog: HTMLElement) => {
  const group = within(dialog).getByRole("radiogroup", { name: "누가 보나" });
  return document.getElementById(group.getAttribute("aria-describedby") ?? "")
    ?.textContent;
};

describe("세션 공유 바꾸기: 팀이 보는 세션", () => {
  test("주인에게 바꾸기를 두고, 나만 보기를 고르면 다시 넓힐 수 없다고 말한 뒤 좁히고 이어가기로 바뀐다", async () => {
    const { api } = renderAt(
      `/sessions/${SESSION_ID}?tab=info`,
      await routes(),
    );
    await shareLine("담당 팀이 보기(워크스페이스 모두)");
    // The details row names it already, so its value does not say it again.
    const row = screen.getByText("공개 범위", { selector: "dt" });
    await waitFor(() =>
      expect(row.nextElementSibling?.textContent).toBe(
        "담당 팀이 보기(워크스페이스 모두)변경",
      ),
    );
    const { user, dialog } = await openChange();
    // No one was named, so there is no "as they are" people choice.
    expect(radios(dialog)).toEqual([
      ["workspace", "true"],
      ["team", "false"],
      ["private", "false"],
    ]);
    expect(hintOf(dialog)).toBe("워크스페이스 모두가 봅니다.");
    // The title already says it on screen; the group's name is read only.
    expect(
      within(dialog).getByText("누가 보나", { selector: "legend" }).className,
    ).toContain("sr-only");
    await user.click(radio(dialog, "나만 보기"));
    expect(hintOf(dialog)).toBe(WARNING);
    await user.click(
      within(dialog).getByRole("button", { name: "나만 보기로 좁히기" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sharePosts(api)).toEqual([
      { scope: "private", expected_revision: 2 },
    ]);
    expect(await shareLine("나만 보기")).not.toHaveLength(0);
    expect(await screen.findByRole("button", { name: CONTINUE })).toBeTruthy();
    expect(screen.queryByRole("button", { name: CHANGE })).toBeNull();
  });

  test("고른 팀은 하나 이상 골라야 보내고, 고른 팀과 revision으로 보낸다", async () => {
    const { api } = renderAt(
      `/sessions/${SESSION_ID}?tab=info`,
      await routes(),
    );
    const { user, dialog } = await openChange();
    await user.click(radio(dialog, "고른 팀"));
    const team = await within(dialog).findByRole("checkbox", { name: "재무" });
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    expect(
      await within(dialog).findByText("팀을 하나 이상 고르세요."),
    ).toBeTruthy();
    expect(sharePosts(api)).toEqual([]);
    await user.click(team);
    expect(within(dialog).queryByText("팀을 하나 이상 고르세요.")).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await waitFor(() =>
      expect(sharePosts(api)).toEqual([
        { scope: "team", team_ids: [TEAM_ID], expected_revision: 2 },
      ]),
    );
    expect(await shareLine("지정한 팀 1개")).not.toHaveLength(0);
  });

  test("내가 속하지 않은 팀은 그대로 두고 함께 보낸다", async () => {
    const elsewhere = crypto.randomUUID();
    const { api } = renderAt(
      `/sessions/${SESSION_ID}?tab=info`,
      await routes({
        share: shareOf({ scope: "team", team_ids: [elsewhere, TEAM_ID] }),
      }),
    );
    const { user, dialog } = await openChange();
    expect(
      await within(dialog).findByText(
        "내가 속하지 않은 팀 1개는 그대로 둡니다.",
      ),
    ).toBeTruthy();
    const team = within(dialog).getByRole("checkbox", { name: "재무" });
    expect(team.getAttribute("aria-checked")).toBe("true");
    await user.click(team);
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await waitFor(() =>
      expect(sharePosts(api)).toEqual([
        { scope: "team", team_ids: [elsewhere], expected_revision: 2 },
      ]),
    );
  });

  test("지정한 사람에게 보이는 세션은 그 사람을 그대로 두는 칸을 고른 채 연다", async () => {
    const named = [crypto.randomUUID(), crypto.randomUUID()];
    const { api } = renderAt(
      `/sessions/${SESSION_ID}?tab=info`,
      await routes({ share: shareOf({ scope: "people", user_ids: named }) }),
    );
    const { user, dialog } = await openChange();
    expect(radios(dialog)).toEqual([
      ["workspace", "false"],
      ["team", "false"],
      ["people", "true"],
      ["private", "false"],
    ]);
    expect(radio(dialog, "지정한 사람 2명(그대로)")).toBeTruthy();
    await user.click(radio(dialog, "담당 팀이 보기"));
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await waitFor(() =>
      expect(sharePosts(api)).toEqual([
        { scope: "workspace", expected_revision: 2 },
      ]),
    );
  });

  test("공개 채널 세션은 담당 팀이 보기 자리에 채널을 따름을 두고, 누가 보는지 말한다", async () => {
    const { api } = renderAt(
      `/sessions/${SESSION_ID}?tab=info`,
      await routes({
        share: shareOf({
          scope: "team",
          team_ids: [crypto.randomUUID()],
          audience_limited: true,
          audience: "agent_users",
        }),
      }),
    );
    const { user, dialog } = await openChange();
    await user.click(radio(dialog, "채널을 따름"));
    expect(hintOf(dialog)).toBe("이 에이전트를 쓸 수 있는 사람이 봅니다.");
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await waitFor(() =>
      expect(sharePosts(api)).toEqual([
        { scope: "workspace", expected_revision: 2 },
      ]),
    );
  });

  test.each([
    ["people", { scope: "people", user_ids: [USER_ID] }, "1 named person"],
    [
      "team",
      { scope: "team", team_ids: [crypto.randomUUID()] },
      "1 team you are not in stays as it is.",
    ],
  ] as const)("en은 하나일 때 단수형으로 읽는다(%s)", async (_, over, text) => {
    renderAt(
      `/sessions/${SESSION_ID}?tab=info`,
      await routes({ share: shareOf(over) }),
      "en",
    );
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "Change who can see it" }),
    );
    const dialog = await screen.findByRole("dialog");
    if (over.scope === "team") {
      expect(await within(dialog).findByText(text)).toBeTruthy();
    } else {
      expect(
        within(dialog).getByRole("radio", {
          name: `${text} (as they are)`,
        }),
      ).toBeTruthy();
    }
  });

  const LEAVES_SLACK = {
    ko: "저장하면 Slack 스레드에는 더 올리지 않고 웹에서만 이어 갑니다. 다시 넓혀도 스레드에 이어지지 않으며, 이미 올라간 글은 채널에 남습니다.",
    en: "Once saved, nothing more is posted to the Slack thread and the session continues only on the web. Widening it later does not reconnect the thread, and messages already posted stay in the channel.",
    ja: "保存すると、Slack のスレッドにはこれ以上投稿されず、Web だけで続きます。あとで広げてもスレッドにはつながらず、投稿済みのメッセージはチャンネルに残ります。",
  };
  // "나만 보기"는 다시 넓힐 수 없으므로 넓힌 뒤를 말하지 않는다.
  const LEAVES_SLACK_PRIVATE = {
    ko: "저장하면 Slack 스레드에는 더 올리지 않고 웹에서만 이어 갑니다. 이미 올라간 글은 채널에 남습니다.",
    en: "Once saved, nothing more is posted to the Slack thread and the session continues only on the web. Messages already posted stay in the channel.",
    ja: "保存すると、Slack のスレッドにはこれ以上投稿されず、Web だけで続きます。投稿済みのメッセージはチャンネルに残ります。",
  };
  const NEVER_WIDER = {
    ko: "좁히면 다시 넓힐 수 없습니다.",
    en: "Once narrowed, it cannot be widened again.",
    ja: "狭めると再び広げられません。",
  };
  const WIDER_LATER = {
    ko: "다시 넓혀도",
    en: "Widening it later",
    ja: "あとで広げても",
  };
  const slackSession = { ...detail, channel: "slack" } as SessionDetail;

  test.each([
    ["ko", "누가 보나 변경"],
    ["en", "Change who can see it"],
    ["ja", "表示できる人を変更"],
  ] as const)(
    "%s: Slack에서 시작한 세션은 좁히는 칸을 고르면 저장하기 전에 스레드가 어떻게 되는지 말한다",
    async (locale, change) => {
      renderAt(
        `/sessions/${SESSION_ID}?tab=info`,
        await routes({ session: slackSession }),
        locale,
      );
      const user = await setupUser();
      await user.click(await screen.findByRole("button", { name: change }));
      const dialog = await screen.findByRole("dialog");
      const [workspace, ...narrower] = within(dialog).getAllByRole("radio");
      const said = () =>
        [LEAVES_SLACK[locale], LEAVES_SLACK_PRIVATE[locale]].filter(
          (text) => within(dialog).queryByText(text) !== null,
        );
      expect(said()).toEqual([]);
      expect(narrower).toHaveLength(2);
      const [team, onlyMe] = narrower;
      if (team) await user.click(team);
      expect(said()).toEqual([LEAVES_SLACK[locale]]);
      expect(dialog.textContent).toContain(WIDER_LATER[locale]);
      if (onlyMe) await user.click(onlyMe);
      expect(said()).toEqual([LEAVES_SLACK_PRIVATE[locale]]);
      expect(dialog.textContent).toContain(NEVER_WIDER[locale]);
      expect(dialog.textContent).not.toContain(WIDER_LATER[locale]);
      if (workspace) await user.click(workspace);
      expect(said()).toEqual([]);
    },
  );

  test.each([
    ["웹에서 시작한 세션", detail, shareOf()],
    [
      "이미 고른 팀이 보는 세션",
      slackSession,
      shareOf({ scope: "team", team_ids: [TEAM_ID] }),
    ],
  ])("%s은 스레드를 말하지 않는다", async (_, session, share) => {
    renderAt(
      `/sessions/${SESSION_ID}?tab=info`,
      await routes({ session, share }),
    );
    const { user, dialog } = await openChange();
    await user.click(radio(dialog, "나만 보기"));
    expect(dialog.textContent).not.toContain("Slack 스레드");
  });

  test("그사이 나만 보기로 좁혀져 409 private_session이면 넓힐 수 없다고 말하고 공유를 다시 읽는다", async () => {
    const { api } = renderAt(
      `/sessions/${SESSION_ID}?tab=info`,
      await routes({
        answer: () =>
          apiError(
            409,
            "REVISION_CONFLICT",
            "A private session stays its owner's; open a new session to go on with the team",
            false,
            { reason_code: "private_session" },
          ),
      }),
    );
    const { user, dialog } = await openChange();
    const reads = () =>
      api.calls.filter(
        (call) => call.method === "GET" && call.path === SHARE_PATH,
      ).length;
    const before = reads();
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    expect(
      await within(dialog).findByText(
        "나만 보는 세션은 넓힐 수 없습니다. 팀과 이어가려면 새 팀 세션을 엽니다.",
      ),
    ).toBeTruthy();
    await waitFor(() => expect(reads()).toBe(before + 1));
  });
});

describe("세션 공유 바꾸기: 나만 보는 세션", () => {
  test("Slack에서 시작한 세션을 나만 보게 바꾼 뒤에도 기다리는 승인에 웹에서 답한다", async () => {
    const user = await setupUser();
    const served = await routes({
      session: { ...detail, channel: "slack" } as SessionDetail,
      share: shareOf({ scope: "private" }),
    });
    let open = [
      {
        kind: "permission",
        request_id: "req_1",
        turn_id: "1",
        attempt_id: "att_1",
        created_at: AT,
        expires_at: "2099-01-01T00:00:00.000Z",
        tool: "Bash",
        input: { command: "ls" },
      },
    ];
    const { api } = renderAt(`/sessions/${SESSION_ID}`, {
      ...served,
      [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
        json(200, { answerable: true, items: open }),
      [`POST /v1/sessions/${SESSION_ID}/answers`]: () => {
        open = [];
        return json(202, {
          receipt_id: crypto.randomUUID(),
          receipt_status: "accepted",
        });
      },
    });
    // By key: a pointer's press is dropped in a request's first half second.
    (await screen.findByRole("button", { name: /^허용: / })).focus();
    await user.keyboard("{Enter}");
    // Printing the button found would take all of the wait.
    await waitFor(() =>
      expect(screen.queryAllByRole("button", { name: /^허용: / }).length).toBe(
        0,
      ),
    );
    expect(
      api.calls.find((call) => call.path.endsWith("/answers"))?.body,
    ).toEqual({ request_id: "req_1", kind: "permission", action: "allow" });
  });

  test("넓히는 칸 없이 이어가기만 두고, 기억한 값이 나만 보기여도 팀이 보기를 고른 채 새 세션을 연다", async () => {
    const remembersPrivate = {
      ...me(),
      session_defaults: { share_scope: "private" },
    } as AuthMeResponse;
    const { api } = renderAt(
      `/sessions/${SESSION_ID}?tab=info`,
      await routes({
        share: shareOf({ scope: "private", revision: 1 }),
        who: remembersPrivate,
      }),
    );
    await shareLine("나만 보기");
    expect(screen.queryByRole("button", { name: CHANGE })).toBeNull();
    const user = await setupUser();
    const start = await screen.findByRole("button", { name: CONTINUE });
    await waitFor(() => expect(start.getAttribute("aria-disabled")).toBeNull());
    await user.click(start);
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText(
        "새 세션을 지금 설정으로 엽니다. 지난 대화는 넘어가지 않으니 필요한 내용은 첫 메시지에 적습니다. 원래 세션은 나만 보기로 남습니다.",
      ),
    ).toBeTruthy();
    expect(
      within(dialog)
        .getByRole("radio", { name: "담당 팀이 보기" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(within(dialog).getByLabelText("첫 메시지")).toBeTruthy();
    expect(
      (within(dialog).getByLabelText("첫 메시지") as HTMLTextAreaElement).value,
    ).toBe("");
    expect(sharePosts(api)).toEqual([]);
  });

  test("이어가기는 기억값을 바꾸지 않음: 다음에도 이렇게 시작한다는 안내 없이, 고른 값을 기억하지 말라고 보낸다", async () => {
    const newId = crypto.randomUUID();
    const { api, history } = renderAt(`/sessions/${SESSION_ID}?tab=info`, {
      ...(await routes({ share: shareOf({ scope: "private", revision: 1 }) })),
      "POST /v1/sessions": () =>
        json(201, {
          session_id: newId,
          turn_id: "1",
          receipt_id: crypto.randomUUID(),
          receipt_status: "accepted",
          status: "queued",
        }),
    });
    const user = await setupUser();
    const start = await screen.findByRole("button", { name: CONTINUE });
    await waitFor(() => expect(start.getAttribute("aria-disabled")).toBeNull());
    await user.click(start);
    const dialog = await screen.findByRole("dialog");
    const group = within(dialog).getByRole("radiogroup", { name: "누가 보나" });
    const hint = () =>
      document.getElementById(group.getAttribute("aria-describedby") ?? "")
        ?.textContent;
    expect(hint()).toBe(
      "워크스페이스 모두가 봅니다. MCP 서버는 워크스페이스 연결로 부릅니다.",
    );
    await user.click(within(dialog).getByRole("radio", { name: "나만 보기" }));
    expect(hint()).toBe(
      "나만 봅니다. 내가 연결한 MCP 서버는 내 계정으로 부릅니다. 나중에 팀과 이어가려면 새 팀 세션을 엽니다.",
    );
    expect(within(dialog).queryByText(/다음 새 세션도/)).toBeNull();
    await user.click(
      within(dialog).getByRole("radio", { name: "담당 팀이 보기" }),
    );
    await user.type(within(dialog).getByLabelText("첫 메시지"), "이어서 해 줘");
    await user.click(within(dialog).getByRole("button", { name: "세션 시작" }));
    await waitFor(() =>
      expect(history.location.pathname).toBe(`/sessions/${newId}`),
    );
    expect(
      api.calls
        .filter(
          (call) => call.method === "POST" && call.path === "/v1/sessions",
        )
        .map((call) => call.body),
    ).toEqual([
      {
        agent_id: AGENT_ID,
        message: "이어서 해 줘",
        share_scope: "workspace",
        remember_share_scope: false,
      },
    ]);
  });
});

describe("세션 공유 바꾸기: 단추가 없는 세션", () => {
  const otherOwner = {
    created_by: { user_id: crypto.randomUUID(), display_name: "김하나" },
  };
  test.each([
    ["다른 사람이 만든", otherOwner, "workspace"],
    ["다른 사람이 만든", otherOwner, "private"],
    ["API 키가 연", { channel: "api" }, "workspace"],
    ["API 키가 연", { channel: "api" }, "private"],
    ["미리보기", { preview: true }, "private"],
  ] as const)(
    "%s 세션(%o, %s)에는 바꾸기도 이어가기도 없다",
    async (_, over, scope) => {
      renderAt(
        `/sessions/${SESSION_ID}?tab=info`,
        await routes({
          session: { ...detail, ...over } as SessionDetail,
          share: shareOf({ scope }),
        }),
      );
      await shareLine();
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(screen.queryByRole("button", { name: CHANGE })).toBeNull();
      expect(screen.queryByRole("button", { name: CONTINUE })).toBeNull();
    },
  );

  test.each([
    ["다른 사람이 만든", otherOwner],
    ["API 키가 연", { channel: "api", created_by: null }],
  ] as const)(
    "%s 나만 보는 세션은 보는 사람(인수자, 키의 admin)에게 나만 보기가 아니라 만든 사람만 보기로 읽힌다",
    async (_, over) => {
      renderAt(
        `/sessions/${SESSION_ID}?tab=info`,
        await routes({
          session: { ...detail, ...over } as SessionDetail,
          share: shareOf({ scope: "private" }),
        }),
      );
      expect(await shareLine("만든 사람만 보기")).not.toHaveLength(0);
      expect(
        screen.queryAllByText(
          (_, element) => element?.textContent === "공유 범위: 나만 보기",
        ),
      ).toHaveLength(0);
    },
  );
});
