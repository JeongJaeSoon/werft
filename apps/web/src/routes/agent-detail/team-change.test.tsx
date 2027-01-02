import { describe, expect, test } from "bun:test";
import type {
  ManagingTeamChangePreview,
  ManagingTeamReview,
  ManagingTeamReviewPart,
} from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { agentMenu } from "../../test-support/agent-menu.ts";
import {
  AGENT_ID,
  agentServer,
  TEAM,
  TEAM_ID,
} from "../../test-support/fake-agents.ts";
import {
  apiError,
  json,
  me,
  memberMe,
  RECEIPT_ID,
} from "../../test-support/fake-api.ts";
import { appHarness } from "../../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const PATH = `/v1/agents/${AGENT_ID}`;
const DETAIL = `/agents/${AGENT_ID}`;
const TO = { ...TEAM, id: crypto.randomUUID(), name: "결제 팀" };
const AT = "2026-12-24T05:16:00.000Z";

const secret = (name: string) => ({
  id: crypto.randomUUID(),
  name,
  hosts: [{ host: "hooks.example.com", port: 443 }],
  fields: [
    {
      field_no: 1,
      env_name: name,
      placement: "header" as const,
      param_name: "x-api-key",
      fake_prefix: "",
      fake_length: null,
    },
  ],
  methods: ["POST"],
  path_patterns: [],
  updated_at: AT,
  updated_by: null,
});
const HOOK = secret("DEPLOY_HOOK_KEY");
const VENDOR = secret("VENDOR_API_KEY");
const ADDRESS = {
  id: crypto.randomUUID(),
  host: "10.20.4.18",
  port: 8443,
  network: "private" as const,
  methods: null,
  path_patterns: [],
};
const SERVER = { server_id: crypto.randomUUID(), name: "helpdesk" };
const KEY_ID = crypto.randomUUID();
const own = {
  secrets: [HOOK, VENDOR],
  addresses: [ADDRESS],
  mcp_servers: [SERVER],
  repositories: [{ id: "acme/payments", name: "acme/payments" }],
};

const PREVIEW: ManagingTeamChangePreview = {
  from: { team_id: TEAM_ID, name: TEAM.name },
  to: { team_id: TO.id, name: TO.name, member_count: 4 },
  connections: own,
  routines_on: 2,
  waiting_requests: 3,
  managers: [],
  additional_teams: [
    { team_id: crypto.randomUUID(), name: "고객지원 팀", member_count: 2 },
  ],
  api_keys: [
    {
      id: KEY_ID,
      name: "배포 알림",
      created_by_name: "김도현",
      last_used_at: null,
    },
  ],
  from_team_may_use: false,
  memory_file_count: 5,
};

function world(over: Record<string, () => Response> = {}, who = me()) {
  return {
    "GET /v1/auth/me": () => json(200, who),
    ...agentServer().routes,
    "GET /v1/teams": () => json(200, { items: [TEAM, TO], next_cursor: null }),
    [`GET ${PATH}/managing-team/change`]: () => json(200, PREVIEW),
    [`PUT ${PATH}/managing-team`]: () =>
      json(200, {
        agent: agentServer().detail().agent,
        receipt_id: RECEIPT_ID,
      }),
    ...over,
  };
}

async function choosing() {
  const user = await setupUser();
  await user.click(await screen.findByRole("button", { name: "변경" }));
  const dialog = await screen.findByRole("dialog", {
    name: "담당 팀 바꾸기",
  });
  await user.selectOptions(
    within(dialog).getByLabelText("담당 팀으로 정할 팀"),
    TO.id,
  );
  await within(dialog).findByText("중단되는 항목");
  return { user, dialog };
}

const FINAL =
  "끊은 비밀 값과 폐기한 API 키는 되살릴 수 없습니다. 쓰려면 값을 다시 넣거나 키를 새로 만들어야 합니다.";

describe("담당 팀을 바꾸는 확인 창", () => {
  test("되살릴 수 없다는 줄은 끊을 비밀 값이나 폐기할 API 키가 있을 때만 나온다", async () => {
    renderAt(`${DETAIL}?tab=permissions`, world());
    const { user, dialog } = await choosing();
    const line = () => within(dialog).queryByText(FINAL);
    const open = (name: string) =>
      user.click(within(dialog).getByRole("button", { name }));
    const tick = (name: RegExp) =>
      user.click(within(dialog).getByRole("checkbox", { name }));
    await open("넘길 것 고르기");
    await tick(/DEPLOY_HOOK_KEY/);
    await tick(/VENDOR_API_KEY/);
    // The key is still to be revoked.
    expect(line()).not.toBeNull();
    await open("남길 것 고르기");
    await tick(/배포 알림/);
    // The address, the server and the repository can be turned on again.
    expect(line()).toBeNull();
    await tick(/VENDOR_API_KEY/);
    expect(line()).not.toBeNull();
  });

  test("멈추는 것, 들어올 수 있는 사람, 새로 보는 것을 말하고 [바꾸기] 전에는 아무것도 바꾸지 않는다", async () => {
    const { api } = renderAt(`${DETAIL}?tab=permissions`, world());
    const { user, dialog } = await choosing();
    for (const line of [
      "연결 4개, 저장소 1개를 끊습니다",
      "켜진 루틴 2개를 멈춥니다",
      "결제 팀의 사람이 확인하고 다시 켭니다.",
      "기다리는 승인, 질문, 주소 허용 요청 3개를 취소합니다",
      FINAL,
      "결제 팀 4명과 오너가 관리합니다",
      "개별 지정한 팀 1개, API 키 1개를 뺍니다",
      "재무의 사람은 더 쓸 수 없습니다",
      "결제 팀에 새로 공개되는 항목",
      "설정, 지침, 스킬, 변경 이력, 기억 5개",
      "재무만 보던 세션은 열리지 않습니다",
    ]) {
      expect(within(dialog).getByText(line)).toBeDefined();
    }
    await user.click(within(dialog).getByRole("button", { name: "취소" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.calls.filter((call) => call.method !== "GET")).toEqual([]);
  });

  const EMPTY = "팀 대화는 빈 방에서 시작합니다";
  const REOPENS = "결제 팀의 지난 팀 대화가 다시 열립니다";
  const HINT =
    "재무의 글은 결제 팀에 보이지 않습니다. 담당 팀을 재무로 되돌리면 그 대화가 다시 열립니다.";
  test.each<
    [string, ManagingTeamChangePreview["team_talks"], readonly string[]]
  >([
    ["새 팀과 나눈 글이 없으면", { from: true, to: false }, [EMPTY, HINT]],
    ["새 팀과 나눈 글이 있으면", { from: true, to: true }, [REOPENS, HINT]],
    ["둘 다 글이 없으면", { from: false, to: false }, [EMPTY]],
    ["새 팀만 글이 있으면", { from: false, to: true }, [REOPENS]],
    ["서버가 말하지 않으면", undefined, [EMPTY, HINT]],
  ])("팀 대화: %s 그에 맞는 글만 나온다", async (_when, team_talks, said) => {
    renderAt(
      `${DETAIL}?tab=permissions`,
      world({
        [`GET ${PATH}/managing-team/change`]: () =>
          json(200, { ...PREVIEW, ...(team_talks && { team_talks }) }),
      }),
    );
    const { dialog } = await choosing();
    expect(
      [EMPTY, REOPENS, HINT].filter(
        (line) => within(dialog).queryByText(line) !== null,
      ),
    ).toEqual([...said]);
  });

  test.each([
    ["결제 팀", "결제 팀으로"],
    ["서울", "서울로"],
    ["Finance", "Finance로"],
  ])("되돌릴 팀 %s의 조사를 맞춘다", async (name, back) => {
    renderAt(
      `${DETAIL}?tab=permissions`,
      world({
        [`GET ${PATH}/managing-team/change`]: () =>
          json(200, { ...PREVIEW, from: { ...PREVIEW.from, name } }),
      }),
    );
    const { dialog } = await choosing();
    expect(
      within(dialog).queryByText(new RegExp(`담당 팀을 ${back} 되돌리면`)),
    ).not.toBeNull();
  });

  test("고른 것만 함께 보내고, 남은 수를 고친다", async () => {
    const { api } = renderAt(`${DETAIL}?tab=permissions`, world());
    const { user, dialog } = await choosing();
    await user.click(
      within(dialog).getByRole("button", { name: "넘길 것 고르기" }),
    );
    for (const name of [/DEPLOY_HOOK_KEY/, /helpdesk/, /acme\/payments/])
      await user.click(within(dialog).getByRole("checkbox", { name }));
    expect(within(dialog).getByText("연결 2개를 끊습니다")).toBeDefined();
    await user.click(
      within(dialog).getByRole("button", { name: "남길 것 고르기" }),
    );
    await user.click(
      within(dialog).getByRole("checkbox", { name: /배포 알림/ }),
    );
    expect(
      within(dialog).getByText("개별 지정한 팀 1개를 뺍니다"),
    ).toBeDefined();
    // It cuts no key now, so it says nothing of one.
    expect(within(dialog).queryByText(/뺀 API 키는/)).toBeNull();
    await user.click(
      within(dialog).getByRole("button", { name: "담당 팀 바꾸기" }),
    );
    await waitFor(() =>
      expect(api.calls.find((call) => call.method === "PUT")?.body).toEqual({
        team_id: TO.id,
        keep: {
          secret_ids: [HOOK.id],
          address_ids: [],
          mcp_server_ids: [SERVER.server_id],
          repository_ids: ["acme/payments"],
          manager_user_ids: [],
          additional_team_ids: [],
          api_key_ids: [KEY_ID],
        },
      }),
    );
    // Read again, it would only be refused: the team manages the agent now.
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      api.calls.filter((call) => call.path.endsWith("/managing-team/change")),
    ).toHaveLength(1);
  });

  test("본 뒤에 목록이 바뀌었으면 알리고 지금 목록을 보이며, 고른 것은 남는다", async () => {
    const late = secret("LATE_HOOK_KEY");
    const [seen, now] = [crypto.randomUUID(), crypto.randomUUID()];
    let revision = seen;
    const { api } = renderAt(
      `${DETAIL}?tab=permissions`,
      world({
        [`GET ${PATH}/managing-team/change`]: () =>
          json(200, {
            ...PREVIEW,
            revision,
            connections:
              revision === seen
                ? own
                : { ...own, secrets: [...own.secrets, late] },
          }),
        [`PUT ${PATH}/managing-team`]: () => {
          revision = now;
          return apiError(409, "REVISION_CONFLICT", "changed", false, {
            reason_code: "preview_changed",
          });
        },
      }),
    );
    const { user, dialog } = await choosing();
    const box = (name: RegExp) =>
      within(dialog).getByRole("checkbox", { name }) as HTMLInputElement;
    await user.click(
      within(dialog).getByRole("button", { name: "넘길 것 고르기" }),
    );
    await user.click(box(/DEPLOY_HOOK_KEY/));
    const submit = () =>
      user.click(
        within(dialog).getByRole("button", { name: "담당 팀 바꾸기" }),
      );
    await submit();
    await screen.findByText("다른 곳에서 바뀌었습니다. 새 값을 불러왔습니다.");
    expect(box(/LATE_HOOK_KEY/).getAttribute("aria-checked")).toBe("false");
    expect(box(/DEPLOY_HOOK_KEY/).getAttribute("aria-checked")).toBe("true");
    await submit();
    const sent = () =>
      api.calls
        .filter((call) => call.method === "PUT")
        .map(
          (call) =>
            (call.body as { expected_revision: string }).expected_revision,
        );
    await waitFor(() => expect(sent()).toEqual([seen, now]));
  });

  test("바뀔 것을 읽지 못하면 까닭을 말하고 바꿀 수 없다", async () => {
    renderAt(
      `${DETAIL}?tab=permissions`,
      world({
        [`GET ${PATH}/managing-team/change`]: () =>
          apiError(503, "BACKEND_UNAVAILABLE", "down"),
      }),
    );
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "변경" }));
    const dialog = await screen.findByRole("dialog");
    await user.selectOptions(
      within(dialog).getByLabelText("담당 팀으로 정할 팀"),
      TO.id,
    );
    await within(dialog).findByRole("button", { name: "다시 시도" });
    const submit = within(dialog).getByRole("button", {
      name: "담당 팀 바꾸기",
    }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
  });
});

const REVIEW: ManagingTeamReview = {
  from: { team_id: TEAM_ID, name: TEAM.name },
  to: { team_id: TO.id, name: TO.name },
  changed_at: AT,
  cut: own,
  paused_routine_count: 2,
  removed_managers: ["이준우", "고객지원 팀"],
  revoked_api_key_count: 2,
  cancelled_request_count: 1,
  earlier_api_key_count: 1,
  to_review: ["connections", "repositories", "routines", "api_keys"],
};
const REVIEW_ROUTE = `${PATH}/managing-team/review`;

describe("새 담당 팀이 확인할 것", () => {
  test("끊긴 것과 멈춘 것을 말하고, 하나씩 열면 그 줄이, 다 열면 전체가 사라진다", async () => {
    let left: readonly ManagingTeamReviewPart[] = REVIEW.to_review;
    const answer = () =>
      json(200, { review: { ...REVIEW, to_review: [...left] } });
    const { api } = renderAt(
      `${DETAIL}?tab=permissions`,
      world({
        [`GET ${REVIEW_ROUTE}`]: answer,
        [`POST ${REVIEW_ROUTE}`]: () => {
          left = left.slice(1);
          return answer();
        },
      }),
    );
    const section = await screen.findByRole("region", {
      name: "결제 팀에서 확인할 항목",
    });
    for (const line of [
      "끊긴 연결 4개",
      "끊긴 저장소 1개",
      "멈춘 루틴 2개",
      "담당 팀이 바뀌기 전에 만든 API 키 1개",
      "관리자에서 뺐습니다: 이준우, 고객지원 팀",
      "API 키 2개를 폐기했습니다",
      "승인, 질문, 주소 허용 요청 1개를 취소하고 요청한 사람에게 알렸습니다",
    ]) {
      expect(within(section).getByText(line)).toBeDefined();
    }
    const menu = agentMenu(screen);
    const user = await setupUser();
    for (const [button, tab, part] of [
      ["연결 보기", "비밀 값", "connections"],
      ["GitHub 보기", "GitHub", "repositories"],
      ["루틴 보기", "루틴", "routines"],
    ] as const) {
      await user.click(await screen.findByRole("button", { name: button }));
      await waitFor(() => expect(menu.open()).toBe(tab));
      // The button went with its page; the keyboard is at the opened one's name.
      expect(document.activeElement?.matches("h1 [data-page-name]")).toBe(true);
      expect(document.activeElement?.textContent).toBe(tab);
      expect(
        api.calls.filter((call) => call.method === "POST").at(-1)?.body,
      ).toEqual({ part, changed_at: AT });
      await user.click(menu.row("사람과 권한"));
      await waitFor(() =>
        expect(screen.queryByRole("button", { name: button })).toBeNull(),
      );
    }
  });

  test("API 키 줄은 보기만으로 사라지지 않고, 계속 쓰기를 누르면 사라진다", async () => {
    let left: readonly ManagingTeamReviewPart[] = ["api_keys"];
    const answer = () =>
      json(200, { review: { ...REVIEW, to_review: [...left] } });
    const { api } = renderAt(
      `${DETAIL}?tab=permissions`,
      world({
        [`GET ${REVIEW_ROUTE}`]: answer,
        [`POST ${REVIEW_ROUTE}`]: () => {
          left = [];
          return answer();
        },
      }),
    );
    const user = await setupUser();
    const posts = () =>
      api.calls.filter((call) => call.method === "POST").map((c) => c.body);
    await user.click(await screen.findByRole("button", { name: "계속 쓰기" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("region", { name: "결제 팀에서 확인할 항목" }),
      ).toBeNull(),
    );
    expect(posts()).toEqual([{ part: "api_keys", keep: true, changed_at: AT }]);
  });

  test("API 키 보기는 키 목록을 열 뿐 아무것도 보내지 않는다", async () => {
    const { api } = renderAt(
      `${DETAIL}?tab=permissions`,
      world({
        [`GET ${REVIEW_ROUTE}`]: () =>
          json(200, { review: { ...REVIEW, to_review: ["api_keys"] } }),
      }),
    );
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "API 키 보기" }),
    );
    expect(
      await screen.findByRole("heading", { name: "에이전트 API 키" }),
    ).toBeDefined();
    expect(api.calls.filter((call) => call.method === "POST")).toEqual([]);
  });

  test("바뀐 적이 없거나 다 확인했으면 보이지 않는다", async () => {
    renderAt(
      `${DETAIL}?tab=permissions`,
      world({
        [`GET ${REVIEW_ROUTE}`]: () =>
          json(200, { review: { ...REVIEW, to_review: [] } }),
      }),
    );
    await screen.findByRole("region", { name: "담당 팀" });
    expect(screen.queryByText(/확인할 것/)).toBeNull();
  });
});

describe("담당 팀이 바뀌며 끊긴 연결", () => {
  const routes = (over: Record<string, () => Response> = {}) =>
    world({
      [`GET ${REVIEW_ROUTE}`]: () => json(200, { review: REVIEW }),
      [`GET ${PATH}/egress-destinations`]: () => json(200, { items: [] }),
      [`GET ${PATH}/api-connections`]: () => json(200, { connections: [] }),
      ...over,
    });
  const CONNECTION_ID = crypto.randomUUID();
  const CONNECTIONS = `${PATH}/api-connections`;
  const reads = (
    api: { calls: readonly { method: string; path: string }[] },
    path: string,
  ) =>
    api.calls.filter((call) => call.method === "GET" && call.path === path)
      .length;

  async function reconnecting(
    over: Record<string, () => Response>,
    who = me(),
  ) {
    const { api } = renderAt(`${DETAIL}?tab=secrets`, {
      ...routes(over),
      "GET /v1/auth/me": () => json(200, who),
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", {
        name: "DEPLOY_HOOK_KEY 다시 연결",
      }),
    );
    const dialog = await screen.findByRole("dialog");
    const value = crypto.randomUUID();
    await user.type(within(dialog).getByLabelText("DEPLOY_HOOK_KEY"), value);
    await user.click(within(dialog).getByRole("button", { name: "다시 연결" }));
    return { api, dialog, value };
  }

  test("끊긴 주소와 비밀 값은 이름과 주소로 남는다", async () => {
    renderAt(`${DETAIL}?tab=secrets`, routes());
    const secrets = await screen.findByRole("region", {
      name: "끊긴 비밀 값",
    });
    expect(within(secrets).getAllByText("끊김")).toHaveLength(2);
    expect(within(secrets).getAllByText("hooks.example.com:443")).toHaveLength(
      2,
    );
    await (await setupUser()).click(agentMenu(screen).row("외부 사이트 접속"));
    const row = (await screen.findByText("10.20.4.18:8443")).closest("tr");
    expect(row?.textContent).toContain("끊김");
  });

  test("다시 연결하면 등록한 모양 그대로에 넣은 값을 붙인다", async () => {
    const { api, value } = await reconnecting({
      [`POST ${CONNECTIONS}`]: () => json(201, { id: CONNECTION_ID }),
      [`PUT ${CONNECTIONS}/${CONNECTION_ID}/key`]: () =>
        json(200, { version: 1 }),
    });
    await screen.findByText("다시 연결했습니다: DEPLOY_HOOK_KEY");
    // The list of the agent's secrets under it is read again.
    await waitFor(() => expect(reads(api, CONNECTIONS)).toBe(2));
    expect(
      api.calls
        .filter((call) => call.method !== "GET")
        .map((call) => call.body),
    ).toEqual([
      {
        name: HOOK.name,
        hosts: HOOK.hosts,
        fields: HOOK.fields,
        methods: ["POST"],
        path_patterns: [],
      },
      { fields: [{ field_no: 1, value }] },
    ]);
  });

  test("[비밀 값 추가]로 넣어도 끊긴 것을 다시 읽는다", async () => {
    const { api } = renderAt(
      `${DETAIL}?tab=secrets`,
      routes({
        [`GET ${CONNECTIONS}`]: () => json(200, { connections: [] }),
        [`POST ${CONNECTIONS}`]: () => json(201, { id: CONNECTION_ID }),
      }),
    );
    const user = await setupUser();
    await screen.findByRole("region", { name: "끊긴 비밀 값" });
    await user.click(
      await screen.findByRole("button", { name: "비밀 값 추가" }),
    );
    const dialog = await screen.findByRole("dialog");
    const type = (label: string, text: string) =>
      user.type(within(dialog).getByLabelText(label), text);
    await type("이름", "DEPLOY_HOOK_KEY");
    await type("보낼 주소", "hooks.example.com");
    await type("값", crypto.randomUUID());
    expect(reads(api, REVIEW_ROUTE)).toBe(1);
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await waitFor(() => expect(reads(api, REVIEW_ROUTE)).toBe(2));
  });

  test("값을 저장하지 못하면 만든 연결을 거두고 까닭을 창에 남긴다", async () => {
    const { api } = await reconnecting({
      [`POST ${CONNECTIONS}`]: () => json(201, { id: CONNECTION_ID }),
      [`PUT ${CONNECTIONS}/${CONNECTION_ID}/key`]: () =>
        apiError(503, "BACKEND_UNAVAILABLE", "down"),
      [`DELETE ${CONNECTIONS}/${CONNECTION_ID}`]: () =>
        json(200, { id: CONNECTION_ID }),
    });
    await screen.findByRole("alert");
    expect(
      api.calls
        .filter((call) => call.method !== "GET")
        .map((call) => call.method),
    ).toEqual(["POST", "PUT", "DELETE"]);
  });

  test("워크스페이스 오너가 아니면 주소를 따로 허용받아야 한다고 알린다", async () => {
    renderAt(`${DETAIL}?tab=secrets`, {
      ...routes(),
      "GET /v1/auth/me": () => json(200, memberMe()),
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", {
        name: "DEPLOY_HOOK_KEY 다시 연결",
      }),
    );
    expect(
      await screen.findByText(/워크스페이스 오너가 허용해야 열립니다/),
    ).toBeDefined();
  });
});
