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
const CHANGE = "누가 보나 바꾸기";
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
    release_version_no: 1,
    release_label: null,
    release_is_active: true,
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

/** An agent with an active release on a live connection, so a session starts. */
async function released() {
  const server = agentServer({ releaseRepository: "sample-app" });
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
  const server = await released();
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
    const { api } = renderAt(`/sessions/${SESSION_ID}`, await routes());
    await shareLine("팀이 보기(워크스페이스 모두)");
    const { user, dialog } = await openChange();
    // No one was named, so there is no "as they are" people choice.
    expect(radios(dialog)).toEqual([
      ["workspace", "true"],
      ["team", "false"],
      ["private", "false"],
    ]);
    expect(hintOf(dialog)).toBe("워크스페이스 모두가 봅니다.");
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
    const { api } = renderAt(`/sessions/${SESSION_ID}`, await routes());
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
      `/sessions/${SESSION_ID}`,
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
      `/sessions/${SESSION_ID}`,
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
    await user.click(radio(dialog, "팀이 보기"));
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await waitFor(() =>
      expect(sharePosts(api)).toEqual([
        { scope: "workspace", expected_revision: 2 },
      ]),
    );
  });

  test("그사이 나만 보기로 좁혀져 409 private_session이면 넓힐 수 없다고 말하고 공유를 다시 읽는다", async () => {
    const { api } = renderAt(
      `/sessions/${SESSION_ID}`,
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
  test("넓히는 칸 없이 이어가기만 두고, 기억한 값이 나만 보기여도 팀이 보기를 고른 채 새 세션을 연다", async () => {
    const remembersPrivate = {
      ...me(),
      session_defaults: { share_scope: "private" },
    } as AuthMeResponse;
    const { api } = renderAt(
      `/sessions/${SESSION_ID}`,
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
        .getByRole("radio", { name: "팀이 보기" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(within(dialog).getByLabelText("첫 메시지")).toBeTruthy();
    expect(
      (within(dialog).getByLabelText("첫 메시지") as HTMLTextAreaElement).value,
    ).toBe("");
    expect(sharePosts(api)).toEqual([]);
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
        `/sessions/${SESSION_ID}`,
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
});
