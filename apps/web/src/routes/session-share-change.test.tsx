import { describe, expect, test } from "bun:test";
import type { AuthMeResponse, SessionDetail } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import {
  AGENT_ID,
  agentServer,
  TEAM,
  TEAM_ID,
} from "../test-support/fake-agents.ts";
import {
  apiError,
  json,
  me,
  memberPage,
  type Recorded,
  USER_ID,
} from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const AT = "2026-12-17T05:00:00.000Z";
const SESSION_ID = crypto.randomUUID();
const SHARE_PATH = `/v1/sessions/${SESSION_ID}/share`;
const CHANGE = "누가 보나 변경";
const CONTINUE = "팀 세션에서 이어 하기";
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
    settings_label: null,
    settings_is_active: true,
  },
  carry_on: { private_refused: null, team_refused: null },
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
  views = [],
  memoryOf = [],
}: {
  session?: SessionDetail;
  share?: Record<string, unknown>;
  who?: AuthMeResponse;
  answer?: () => Response;
  /** The people and teams who could only view it. */
  views?: readonly string[];
  /** The teams whose memory it has read. */
  memoryOf?: readonly string[];
} = {}): Promise<Routes> {
  let current = share;
  const server = await published();
  return {
    ...(server.routes as Routes),
    [`GET ${SHARE_PATH}/access`]: (request: Request) => {
      const { searchParams } = new URL(request.url);
      const ids = (name: string) =>
        (searchParams.get(name) ?? "").split(",").filter(Boolean);
      const access = (id: string) => (views.includes(id) ? "view" : "continue");
      return json(200, {
        users: ids("user_ids").map((id) => ({
          user_id: id,
          access: access(id),
        })),
        teams: ids("team_ids").map((id) => ({
          team_id: id,
          access: access(id),
        })),
        memory_team_ids: memoryOf,
      });
    },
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
        // A server from before the choice says nothing of it.
        ...("view_only_user_ids" in current && {
          view_only_user_ids: [],
          view_only_team_ids: [],
        }),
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
      ? (element?.textContent?.startsWith("공개 범위: ") ?? false)
      : element?.textContent === `공개 범위: ${text}`,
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
/** What the chosen choice says of itself. */
const hintOf = (dialog: HTMLElement) =>
  within(dialog)
    .getByRole("radio", { checked: true })
    .closest("[data-slot=field]")
    ?.querySelector("[data-slot=field-description]")?.textContent;
const notesOf = (dialog: HTMLElement) =>
  [...dialog.querySelectorAll("[data-slot=share-notes] li")].map(
    (note) => note.textContent,
  );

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
    expect(radios(dialog)).toEqual([
      ["workspace", "true"],
      ["team", "false"],
      ["people", "false"],
      ["private", "false"],
    ]);
    expect(hintOf(dialog)).toBe("워크스페이스 모두가 봅니다.");
    // The title already says it on screen; the group's name is read only.
    expect(
      within(dialog).getByText("공개 범위", { selector: "legend" }).className,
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
    expect(await screen.findByRole("link", { name: CONTINUE })).toBeTruthy();
    expect(screen.queryByRole("button", { name: CHANGE })).toBeNull();
    expect(await screen.findByText("누가 보는지 바꿨습니다")).toBeTruthy();
  });

  test("고른 팀은 하나 이상 골라야 보내고, 고른 팀과 revision으로 보낸다", async () => {
    const { api } = renderAt(
      `/sessions/${SESSION_ID}?tab=info`,
      await routes(),
    );
    const { user, dialog } = await openChange();
    await user.click(radio(dialog, "선택한 팀"));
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
    expect(await shareLine("고른 팀 1개")).not.toHaveLength(0);
  });

  test("내가 속하지 않은 팀도 고를 수 있고, 보기만 하게 될 팀과 바뀌는 것을 저장하기 전에 말한다", async () => {
    const elsewhere = { ...TEAM, id: crypto.randomUUID(), name: "가맹" };
    const served = await routes({
      views: [elsewhere.id],
      memoryOf: [TEAM_ID],
    });
    const { api } = renderAt(`/sessions/${SESSION_ID}?tab=info`, {
      ...served,
      "GET /v1/teams": () =>
        json(200, { items: [elsewhere, TEAM], next_cursor: null }),
    });
    const { user, dialog } = await openChange();
    await user.click(radio(dialog, "선택한 팀"));
    await user.click(
      await within(dialog).findByRole("checkbox", { name: "재무" }),
    );
    await waitFor(() => expect(dialog.textContent).toContain("이어서 대화"));
    expect(dialog.textContent).not.toContain("보기만");
    await user.click(within(dialog).getByRole("checkbox", { name: "가맹" }));
    await waitFor(() => expect(dialog.textContent).toContain("보기만"));
    expect(notesOf(dialog)).toEqual([
      "재무의 기억을 읽은 세션이라, 다른 팀 사람은 읽기만 하고 이어서 부탁하려면 새 세션을 엽니다.",
      "새 세션으로 이어받은 대화는 공유를 거둔 뒤에도 그 사람에게 남습니다.",
      "공유하는 동안 이 세션에서는 ‘모두’ 폴더의 기억만 읽고, 새로 기억하지 않습니다.",
    ]);
    // Looked at another choice and back: what was chosen stays.
    await user.click(radio(dialog, "나만 보기"));
    expect(notesOf(dialog)).toEqual([]);
    await user.click(radio(dialog, "선택한 팀"));
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await waitFor(() =>
      expect(sharePosts(api)).toEqual([
        {
          scope: "team",
          team_ids: [TEAM_ID, elsewhere.id],
          expected_revision: 2,
        },
      ]),
    );
  });

  test("누가 이어 갈 수 있는지 읽지 못했으면, 담당 팀 밖의 팀을 고를 때 읽기만 한다고 말한다", async () => {
    const elsewhere = { ...TEAM, id: crypto.randomUUID(), name: "가맹" };
    const served = await routes();
    renderAt(`/sessions/${SESSION_ID}?tab=info`, {
      ...served,
      [`GET ${SHARE_PATH}/access`]: () => apiError(403, "FORBIDDEN", "no"),
      [`GET /v1/agents/${AGENT_ID}`]: () => apiError(403, "FORBIDDEN", "no"),
      "GET /v1/teams": () =>
        json(200, { items: [elsewhere, TEAM], next_cursor: null }),
    });
    const { user, dialog } = await openChange();
    await user.click(radio(dialog, "선택한 팀"));
    await user.click(
      await within(dialog).findByRole("checkbox", { name: "가맹" }),
    );
    await waitFor(() =>
      expect(notesOf(dialog)).toEqual([
        "이어서 대화할 수 없는 사람은 이 세션을 읽기만 하고, 이어서 부탁하려면 새 세션을 엽니다.",
        "새 세션으로 이어받은 대화는 공유를 거둔 뒤에도 그 사람에게 남습니다.",
        "공유하는 동안 이 세션에서는 ‘모두’ 폴더의 기억만 읽고, 새로 기억하지 않습니다.",
      ]),
    );
  });

  test("목록에 없는 팀은 그대로 두고 함께 보낸다", async () => {
    const elsewhere = crypto.randomUUID();
    const { api } = renderAt(
      `/sessions/${SESSION_ID}?tab=info`,
      await routes({
        share: shareOf({ scope: "team", team_ids: [elsewhere, TEAM_ID] }),
      }),
    );
    const { user, dialog } = await openChange();
    expect(
      await within(dialog).findByText("목록에 없는 팀 1개는 그대로 둡니다."),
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

  const HANA = crypto.randomUUID();
  const JUN = crypto.randomUUID();
  const GONE = crypto.randomUUID();
  const memberOf = (user_id: string, display_name: string) => ({
    user_id,
    email: `${user_id}@example.com`,
    display_name,
    role: "member" as const,
    disabled_at: null,
    created_at: AT,
    teams: [{ id: TEAM_ID, name: "재무" }],
  });
  const MEMBERS = [
    memberOf(USER_ID, "김오너"),
    memberOf(HANA, "김하나"),
    memberOf(JUN, "김준"),
    {
      ...memberOf(crypto.randomUUID(), "김떠남"),
      disabled_at: AT,
    },
  ];
  const listsMembers = {
    "GET /v1/members": (request: Request) => {
      const { searchParams } = new URL(request.url);
      const q = searchParams.get("q");
      const ids = searchParams.get("user_ids")?.split(",");
      return json(
        200,
        memberPage({
          items: MEMBERS.filter(
            (one) =>
              (q === null || one.display_name.includes(q)) &&
              (ids === undefined || ids.includes(one.user_id)),
          ),
          next_cursor: null,
        }),
      );
    },
  };
  const chosenNames = (dialog: HTMLElement) =>
    within(within(dialog).getByRole("list", { name: "선택한 사람" }))
      .getAllByRole("listitem")
      .map((row) => row.querySelector("button")?.getAttribute("aria-label"));

  test("고른 사람에게 보이는 세션은 그 사람들을 이름으로 보이고, 찾아 더하고 빼서 보낸다", async () => {
    const { api } = renderAt(`/sessions/${SESSION_ID}?tab=info`, {
      ...(await routes({
        share: shareOf({ scope: "people", user_ids: [HANA, GONE] }),
        views: [JUN],
      })),
      ...listsMembers,
    });
    const { user, dialog } = await openChange();
    expect(radio(dialog, "선택한 사람").getAttribute("aria-checked")).toBe(
      "true",
    );
    await waitFor(() =>
      expect(chosenNames(dialog)).toEqual([
        "김하나 빼기",
        "이름을 알 수 없는 사람 빼기",
      ]),
    );
    // Sharing with people narrows its memory, whoever they are.
    await waitFor(() =>
      expect(notesOf(dialog)).toEqual([
        "공유하는 동안 이 세션에서는 ‘모두’ 폴더의 기억만 읽고, 새로 기억하지 않습니다.",
      ]),
    );
    const find = within(dialog).getByRole("searchbox", {
      name: "이름으로 찾아 더하기",
    });
    await user.type(find, "김");
    // Neither whoever started it, nor one already chosen, nor one switched off.
    expect(await within(dialog).findByText("맞는 사람 1명")).toBeTruthy();
    await user.click(
      within(dialog).getByRole("button", { name: "김준 더하기" }),
    );
    expect(document.activeElement).toBe(find);
    expect((find as HTMLInputElement).value).toBe("");
    await waitFor(() => expect(notesOf(dialog)).toHaveLength(3));
    await user.click(
      within(dialog).getByRole("button", {
        name: "이름을 알 수 없는 사람 빼기",
      }),
    );
    expect(chosenNames(dialog)).toEqual(["김하나 빼기", "김준 빼기"]);
    // Another choice looked at leaves those chosen as they were, by name.
    await user.click(radio(dialog, "선택한 팀"));
    await user.click(radio(dialog, "선택한 사람"));
    expect(chosenNames(dialog)).toEqual(["김하나 빼기", "김준 빼기"]);
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await waitFor(() =>
      expect(sharePosts(api)).toEqual([
        { scope: "people", user_ids: [HANA, JUN], expected_revision: 2 },
      ]),
    );
  });

  test("누가 이어 갈 수 있는지 읽지 못했으면, 고른 사람이 읽기만 한다고 말한다", async () => {
    renderAt(`/sessions/${SESSION_ID}?tab=info`, {
      ...(await routes({
        share: shareOf({ scope: "people", user_ids: [HANA] }),
      })),
      ...listsMembers,
      [`GET ${SHARE_PATH}/access`]: () => apiError(403, "FORBIDDEN", "no"),
    });
    const { dialog } = await openChange();
    await waitFor(() =>
      expect(notesOf(dialog)[0]).toBe(
        "이어서 대화할 수 없는 사람은 이 세션을 읽기만 하고, 이어서 부탁하려면 새 세션을 엽니다.",
      ),
    );
  });

  const accessOf = (dialog: HTMLElement, name: string) =>
    within(dialog).getByRole("combobox", {
      name: `${name} 할 수 있는 일`,
    }) as HTMLSelectElement;
  const WHY =
    "이어서 대화할 수 없는 사람은 이 세션을 읽기만 하고, 이어서 부탁하려면 새 세션을 엽니다.";

  test("고른 사람마다 이어서 대화와 보기만을 고르고, 기억 때문에 보기만인 사람은 고를 수 없다", async () => {
    const { api } = renderAt(`/sessions/${SESSION_ID}?tab=info`, {
      ...(await routes({
        share: shareOf({
          scope: "people",
          user_ids: [HANA, JUN, GONE],
          view_only_user_ids: [HANA],
          view_only_team_ids: [],
        }),
        views: [GONE],
      })),
      ...listsMembers,
    });
    const { user, dialog } = await openChange();
    await waitFor(() => expect(accessOf(dialog, "김하나").value).toBe("view"));
    expect(accessOf(dialog, "김준").value).toBe("continue");
    expect(
      [...accessOf(dialog, "김준").options].map((option) => option.text),
    ).toEqual(["이어서 대화", "보기만"]);
    expect(within(dialog).getAllByRole("combobox")).toHaveLength(2);
    expect(notesOf(dialog)).toContain(WHY);
    await user.selectOptions(accessOf(dialog, "김하나"), "continue");
    await user.selectOptions(accessOf(dialog, "김준"), "view");
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await waitFor(() =>
      expect(sharePosts(api)).toEqual([
        {
          scope: "people",
          user_ids: [HANA, JUN, GONE],
          view_only_user_ids: [JUN],
          expected_revision: 2,
        },
      ]),
    );
  });

  test("고른 팀마다 고르고, 여러 팀에 있는 사람은 넓은 쪽이라고 말하고, 다시 열면 그대로 보인다", async () => {
    const elsewhere = { ...TEAM, id: crypto.randomUUID(), name: "가맹" };
    const { api } = renderAt(`/sessions/${SESSION_ID}?tab=info`, {
      ...(await routes({
        share: shareOf({
          scope: "team",
          team_ids: [TEAM_ID, elsewhere.id],
          view_only_user_ids: [],
          view_only_team_ids: [],
        }),
      })),
      "GET /v1/teams": () =>
        json(200, { items: [elsewhere, TEAM], next_cursor: null }),
    });
    const { user, dialog } = await openChange();
    await waitFor(() =>
      expect(accessOf(dialog, "가맹").value).toBe("continue"),
    );
    const SEVERAL =
      "고른 팀 여러 곳에 있는 사람은 한 팀이라도 이어서 대화이면 이어서 대화할 수 있습니다.";
    expect(notesOf(dialog)).not.toContain(SEVERAL);
    await user.selectOptions(accessOf(dialog, "가맹"), "view");
    expect(notesOf(dialog).slice(0, 2)).toEqual([WHY, SEVERAL]);
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await waitFor(() =>
      expect(sharePosts(api)).toEqual([
        {
          scope: "team",
          team_ids: [TEAM_ID, elsewhere.id],
          view_only_team_ids: [elsewhere.id],
          expected_revision: 2,
        },
      ]),
    );
    const again = (await openChange()).dialog;
    await waitFor(() => expect(accessOf(again, "가맹").value).toBe("view"));
    expect(accessOf(again, "재무").value).toBe("continue");
  });

  test("한 명도 고르지 않으면 보내지 않고 고르라고 한다", async () => {
    const { api } = renderAt(`/sessions/${SESSION_ID}?tab=info`, {
      ...(await routes()),
      ...listsMembers,
    });
    const { user, dialog } = await openChange();
    await user.click(radio(dialog, "선택한 사람"));
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    expect(
      await within(dialog).findByText("사람을 한 명 이상 고르세요."),
    ).toBeTruthy();
    expect(sharePosts(api)).toEqual([]);
  });

  test("고를 수 있는 수를 넘기면 저장을 누르기 전에 몇까지인지 말한다", async () => {
    const { api } = renderAt(`/sessions/${SESSION_ID}?tab=info`, {
      ...(await routes({
        share: shareOf({
          scope: "people",
          user_ids: Array.from({ length: 101 }, () => crypto.randomUUID()),
        }),
      })),
      ...listsMembers,
    });
    const { user, dialog } = await openChange();
    const save = within(dialog).getByRole("button", { name: "저장" });
    expect(save.getAttribute("aria-disabled")).toBe("true");
    await user.click(save);
    expect(
      (
        await screen.findAllByText(
          "100개까지 고를 수 있습니다. 몇 개를 빼세요.",
        )
      ).length,
    ).toBeGreaterThan(0);
    expect(sharePosts(api)).toEqual([]);
  });

  test("멤버 목록을 볼 수 없는 사람은 팀에 속한 사람에서 찾고, 멤버 목록을 부르지 않는다", async () => {
    const { api } = renderAt(`/sessions/${SESSION_ID}?tab=info`, {
      ...(await routes({ who: me(undefined, "member") })),
      [`GET /v1/teams/${TEAM_ID}`]: () =>
        json(200, {
          ...TEAM,
          members: [
            { user_id: HANA, display_name: "김하나", role: "member" },
            { user_id: JUN, display_name: "이준", role: "manager" },
          ],
        }),
    });
    const { user, dialog } = await openChange();
    await user.click(radio(dialog, "선택한 사람"));
    await user.type(
      within(dialog).getByRole("searchbox", { name: "이름으로 찾아 더하기" }),
      "하나",
    );
    await user.click(
      await within(dialog).findByRole("button", { name: "김하나 더하기" }),
    );
    expect(chosenNames(dialog)).toEqual(["김하나 빼기"]);
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await waitFor(() =>
      expect(sharePosts(api)).toEqual([
        { scope: "people", user_ids: [HANA], expected_revision: 2 },
      ]),
    );
    expect(api.calls.some((call) => call.path === "/v1/members")).toBe(false);
  });

  test("고를 수 없는 사람이 있어 400이면 고른 것을 둔 채 까닭을 말하고 공유를 다시 읽는다", async () => {
    const { api } = renderAt(`/sessions/${SESSION_ID}?tab=info`, {
      ...(await routes({
        share: shareOf({ scope: "people", user_ids: [HANA] }),
        answer: () => apiError(400, "BAD_REQUEST", "x"),
      })),
      ...listsMembers,
    });
    const { user, dialog } = await openChange();
    await waitFor(() => expect(chosenNames(dialog)).toEqual(["김하나 빼기"]));
    const reads = () =>
      api.calls.filter(
        (call) => call.method === "GET" && call.path === SHARE_PATH,
      ).length;
    const before = reads();
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "지금 워크스페이스에 없는 사람이나 팀은 고를 수 없습니다.",
    );
    expect(chosenNames(dialog)).toEqual(["김하나 빼기"]);
    await waitFor(() => expect(reads()).toBe(before + 1));
  });

  test("담당 팀이 보기는 추가한 팀까지 볼 팀을 모두 적는다", async () => {
    renderAt(
      `/sessions/${SESSION_ID}?tab=info`,
      await routes({
        share: shareOf({
          audience_limited: true,
          audience_teams: ["정산 팀", "법무 팀"],
          audience: "managing_team",
        }),
      }),
    );
    const { dialog } = await openChange();
    expect(hintOf(dialog)).toBe(
      "이 팀의 사람들이 봅니다: 정산 팀 및 법무 팀. 이 에이전트의 관리자와 오너도 봅니다.",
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

  test("en은 하나일 때 단수형으로 읽는다", async () => {
    renderAt(
      `/sessions/${SESSION_ID}?tab=info`,
      await routes({
        share: shareOf({ scope: "team", team_ids: [crypto.randomUUID()] }),
      }),
      "en",
    );
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "Change who can see it" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(
      await within(dialog).findByText("1 team not in the list stays as it is."),
    ).toBeTruthy();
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
      const [workspace, team, , onlyMe] = within(dialog).getAllByRole("radio");
      const said = () =>
        [LEAVES_SLACK[locale], LEAVES_SLACK_PRIVATE[locale]].filter(
          (text) => within(dialog).queryByText(text) !== null,
        );
      expect(said()).toEqual([]);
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
      await screen.findByText(
        "나만 보는 세션은 넓힐 수 없습니다. 팀과 이어가려면 새 팀 세션을 엽니다.",
      ),
    ).toBeTruthy();
    await waitFor(() => expect(reads()).toBe(before + 1));
  });
});

describe("세션 공유 바꾸기: 비공개 채널의 세션", () => {
  const session = { ...detail, channel: "slack" } as SessionDetail;
  const following = shareOf({
    scope: "private_channel",
    audience_limited: true,
    audience: "channel_members",
  });
  const chosen = {
    ...following,
    scope: "team",
    team_ids: [TEAM_ID],
  };

  test("고른 세션은 채널을 따름 없이 바꾸고, 채널에 있는 사람만 본다고 말한다", async () => {
    const { api } = renderAt(
      `/sessions/${SESSION_ID}?tab=info`,
      await routes({ session, share: chosen }),
    );
    await shareLine("고른 팀 1개의 사람 가운데 지금 비공개 채널에 있는 사람");
    const { user, dialog } = await openChange();
    expect(radios(dialog)).toEqual([
      ["team", "true"],
      ["people", "false"],
      ["private", "false"],
    ]);
    expect(
      within(dialog).getByText(
        "지금 채널이 비공개라서 ‘채널을 따름’은 고를 수 없습니다. 채널이 다시 공개되면 고를 수 있습니다.",
      ),
    ).toBeTruthy();
    expect(hintOf(dialog)).toBe(
      "고른 팀에 있는 사람 가운데 지금 채널에 있는 사람만 봅니다.",
    );
    await user.click(radio(dialog, "선택한 사람"));
    expect(hintOf(dialog)).toBe(
      "고른 사람 가운데 지금 채널에 있는 사람만 봅니다.",
    );
    await user.click(radio(dialog, "나만 보기"));
    await user.click(
      within(dialog).getByRole("button", { name: "나만 보기로 좁히기" }),
    );
    await waitFor(() =>
      expect(sharePosts(api)).toEqual([
        { scope: "private", expected_revision: 2 },
      ]),
    );
  });

  test("창을 연 사이 채널이 비공개가 되어 거절되면 까닭을 말한다", async () => {
    renderAt(
      `/sessions/${SESSION_ID}?tab=info`,
      await routes({
        session,
        share: { ...chosen, audience: "agent_users" },
        answer: () =>
          apiError(409, "REVISION_CONFLICT", "x", false, {
            reason_code: "private_channel_session",
          }),
      }),
    );
    const { user, dialog } = await openChange();
    await user.click(radio(dialog, "채널을 따름"));
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "채널이 비공개라서 저장하지 못했습니다.",
    );
  });

  test.each([
    ["ko", CHANGE, "채널이 공개되면 바꿀 수 있습니다."],
    ["en", "Change who can see it", "You can once the channel is public."],
    ["ja", "表示できる人を変更", "チャンネルが公開になると変更できます。"],
  ] as const)(
    "%s: 고른 적 없는 세션은 고르는 칸 없이 바꿀 수 없는 까닭을 말한다",
    async (locale, change, why) => {
      renderAt(
        `/sessions/${SESSION_ID}?tab=info`,
        await routes({ session, share: following }),
        locale,
      );
      const user = await setupUser();
      await user.click(await screen.findByRole("button", { name: change }));
      const dialog = await screen.findByRole("dialog");
      expect(dialog.textContent).toContain(why);
      expect(within(dialog).queryAllByRole("radio")).toEqual([]);
    },
  );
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

  test("넓히는 칸 없이 팀 세션에서 이어 하기만 둔다", async () => {
    renderAt(
      `/sessions/${SESSION_ID}?tab=info`,
      await routes({ share: shareOf({ scope: "private", revision: 1 }) }),
    );
    await shareLine("나만 보기");
    expect(await screen.findByRole("link", { name: CONTINUE })).toBeTruthy();
    expect(screen.queryByRole("button", { name: CHANGE })).toBeNull();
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
    ["다른 사람이 만든", otherOwner, "private_channel"],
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
      expect(screen.queryByRole("link", { name: CONTINUE })).toBeNull();
      expect(screen.queryByRole("button", { name: CONTINUE })).toBeNull();
    },
  );

  test.each([
    ["다른 사람이 만든", otherOwner],
    ["API 키가 연", { channel: "api", created_by: null }],
  ] as const)(
    "%s 나만 보는 세션은 보는 사람(인수자, 키의 owner)에게 나만 보기가 아니라 만든 사람만 보기로 읽힌다",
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
          (_, element) => element?.textContent === "공개 범위: 나만 보기",
        ),
      ).toHaveLength(0);
    },
  );
});
