import { describe, expect, test } from "bun:test";
import type { EgressDestination } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { agentServer } from "../test-support/fake-agents.ts";
import {
  apiError,
  json,
  me,
  memberMe,
  USER_ID,
} from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const PAGE = "/settings/workspace/network-access";
const LIST = "/v1/workspace/egress-destinations";
const AT = "2026-12-01T09:00:00.000Z";
const AGENT = crypto.randomUUID();
const READ_ONLY = ["GET", "HEAD", "OPTIONS"];

function destination(over: Partial<EgressDestination>): EgressDestination {
  return {
    id: crypto.randomUUID(),
    agent_id: null,
    host: "api.example.com",
    port: 443,
    network: "public",
    created_by: { user_id: USER_ID, display_name: "Owner" },
    created_at: AT,
    ...over,
  };
}

const PUBLIC = destination({});
const PRIVATE = destination({
  agent_id: AGENT,
  host: "10.0.0.5",
  port: 8443,
  network: "private",
});

const routes = (
  items: readonly EgressDestination[],
  signedIn = me(),
): Record<string, () => Response> => ({
  "GET /v1/auth/me": () => json(200, signedIn),
  [`GET ${LIST}`]: () => json(200, { items }),
  "GET /v1/workspace/egress-ca": () => json(200, { items: [], waiting: false }),
  "GET /v1/agents": () =>
    json(200, {
      items: [
        { ...agentServer().detail().agent, id: AGENT, name: "backend-fixer" },
      ],
      next_cursor: null,
    }),
});

type Call = { readonly method: string; readonly path: string };
const posts = <C extends Call>(calls: readonly C[]) =>
  calls.filter((call) => call.method === "POST" && call.path === LIST);
const listReads = (calls: readonly Call[]) =>
  calls.filter((call) => call.method === "GET" && call.path === LIST).length;

const list = async () => screen.findByRole("table", { name: "허용 주소" });
/** A table's rows without its header. */
const rowsOf = async (name: string) =>
  within(await screen.findByRole("table", { name }))
    .getAllByRole("row")
    .slice(1);

async function openForm() {
  const user = await setupUser();
  await user.click(await screen.findByRole("button", { name: "주소 추가" }));
  const dialog = await screen.findByRole("dialog", { name: "주소 추가" });
  return { user, dialog };
}

describe("허용 주소 화면", () => {
  test("목록: 두 줄의 주소, 범위 글 둘, 사설 표시 하나", async () => {
    renderAt(PAGE, routes([PUBLIC, PRIVATE]));
    const rows = await rowsOf("허용 주소");
    await waitFor(() =>
      expect(rows[1]?.textContent).toContain("backend-fixer"),
    );
    expect(rows.length).toBe(2);
    expect(
      within(await list())
        .getAllByRole("columnheader")
        .map((head) => head.textContent),
    ).toEqual([
      "주소",
      "누구에게",
      "허용하는 요청",
      "추가한 사람·날짜",
      "동작",
    ]);
    // The usual port goes unsaid; another is part of the address.
    expect(rows[0]?.querySelector("code")?.textContent).toBe("api.example.com");
    expect(rows[0]?.textContent).toContain("워크스페이스 전체");
    expect(rows[1]?.textContent).toContain("10.0.0.5:8443");
    expect(screen.getAllByText("사설 주소").length).toBe(1);
    expect(within(rows[0] as HTMLElement).queryByText("사설 주소")).toBe(null);
  });

  test("와일드카드 줄은 '하위 이름 전부'로 보이고, 표 위의 설명이 웹 검색·웹 읽기 탭으로 이어진다", async () => {
    renderAt(
      PAGE,
      routes([destination({ host: "*.docs.example.com" }), PUBLIC]),
    );
    const rows = await rowsOf("허용 주소");
    expect(rows[0]?.textContent).toContain("*.docs.example.com");
    expect(rows[0]?.textContent).toContain("하위 이름 전부");
    expect(rows[1]?.textContent).not.toContain("하위 이름 전부");
    expect(
      screen.getByText(
        /여기서 받는 패키지에는 새 버전을 기다리는 기간이 적용되지 않을 수 있습니다. 검색은 따로 정합니다:/,
      ),
    ).toBeDefined();
    const user = await setupUser();
    await user.click(screen.getByRole("link", { name: "웹 검색·웹 읽기" }));
    expect(
      await screen.findByRole("heading", { name: "웹 읽기" }),
    ).toBeDefined();
  });

  test("network access has allowed, requests, blocked and web tabs", async () => {
    renderAt(PAGE, {
      ...routes([PUBLIC]),
      "GET /v1/workspace/egress-allow-requests": () =>
        json(200, { items: [], next_cursor: null, open_count: 2 }),
    });
    await list();
    await waitFor(() =>
      expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
        "허용 주소",
        "요청 2",
        "막힌 주소",
        "웹 검색·웹 읽기",
      ]),
    );
  });

  for (const [search, name] of [
    ["", "허용 주소"],
    ["?tab=requests", /^요청/],
    ["?tab=blocked", "막힌 주소"],
    ["?tab=web", "웹 검색·웹 읽기"],
    ["?tab=denied", "허용 주소"],
  ] as const) {
    test(`an old network tab address opens its tab: "${search}"`, async () => {
      renderAt(`${PAGE}${search}`, {
        ...routes([PUBLIC]),
        "GET /v1/workspace/egress-allow-requests": () =>
          json(200, { items: [], next_cursor: null, open_count: 0 }),
        "GET /v1/workspace/egress-denials": () =>
          json(200, { items: [], next_cursor: null }),
      });
      expect(
        (await screen.findByRole("tab", { name })).getAttribute(
          "aria-selected",
        ),
      ).toBe("true");
    });
  }

  test("[보안] 이미 열린 주소의 줄에만 '이미 열려 있음' 표시가 붙고, 표 아래에 그 뜻이 한 번 보인다", async () => {
    const git = destination({
      host: "github.com",
      notice: "credential_route",
    });
    renderAt(PAGE, routes([git, PUBLIC]));
    const rows = await rowsOf("허용 주소");
    expect(rows[0]?.textContent).toContain("이미 열려 있음");
    expect(rows[1]?.textContent).not.toContain("이미 열려 있음");
    expect(screen.getByText(/Werft가 키를 붙여 따로 처리합니다/)).toBeDefined();
  });

  for (const [locale, opensNothing, stopsNothing, open] of [
    [
      "ko",
      "이 줄이 여는 것은 없습니다. 패키지는 에이전트 설정의 '공개 레지스트리에서 받기'를 켜야 받습니다.",
      "이 차단은 패키지 받기에는 듣지 않습니다.",
      "이미 열려 있음",
    ],
    [
      "en",
      'the row opens nothing. Packages are fetched only while "Fetch from public registries" is on',
      "This block does not apply to fetching packages.",
      "Already open",
    ],
    [
      "ja",
      "この行で開くものはありません。パッケージは、エージェントの設定で「公開レジストリから取得」をオンにしたときだけ",
      "この遮断はパッケージの取得には適用されません。",
      "接続済み",
    ],
  ] as const) {
    test(`[보안] ${locale}: 공개 패키지 레지스트리의 줄은 여는 것도 막는 것도 없다고 하고, 패키지를 받는 설정을 알려 준다`, async () => {
      renderAt(
        PAGE,
        routes([
          destination({
            host: "static.crates.io",
            notice: "packages_route",
          }),
          blockRow("repo1.maven.org", { notice: "packages_route" }),
        ]),
        locale,
      );
      const allowed = (await screen.findByText("static.crates.io:443")).closest(
        "tr",
      );
      const blocked = screen.getByText("repo1.maven.org:443").closest("tr");
      expect(allowed?.textContent).toContain(opensNothing);
      expect(allowed?.textContent).not.toContain(open);
      expect(blocked?.textContent).toContain(stopsNothing);
    });
  }

  test("[보안] 공개 패키지 레지스트리의 주소를 더하면 허용했다고 하지 않고, 여는 것이 없다고 바로 알린다", async () => {
    renderAt(PAGE, {
      ...routes([]),
      [`POST ${LIST}`]: () =>
        json(
          201,
          destination({ host: "static.crates.io", notice: "packages_route" }),
        ),
    });
    const { user, dialog } = await openForm();
    await user.type(
      within(dialog).getByRole("textbox", { name: /호스트|주소/ }),
      "static.crates.io",
    );
    await user.click(within(dialog).getByRole("button", { name: "추가" }));
    const said = await screen.findByText(/이 줄이 여는 것은 없습니다/);
    expect(said.textContent).toContain("저장했습니다");
    expect(document.body.textContent).not.toContain("허용했습니다");
  });

  test("[보안] 직접 열리는 모델 연결 주소의 줄은 직접 부를 수 있다고, 다른 자격 증명 주소의 줄은 Werft가 처리한다고 말한다", async () => {
    const direct = destination({
      host: "llm.example.com",
      notice: "credential_route",
      direct_calls: true,
    });
    const git = destination({
      id: "00000000-0000-4000-8000-000000000009",
      host: "github.com",
      notice: "credential_route",
    });
    renderAt(PAGE, routes([direct, git]));
    const rows = await rowsOf("허용 주소");
    const calls =
      "세션이 이 주소를 직접 부를 수 있습니다. 설치의 키는 붙지 않고, 이 호출은 사용량과 비용에 잡히지 않습니다.";
    expect(rows[0]?.textContent).toContain(calls);
    expect(rows[0]?.textContent).not.toContain("이미 열려 있음");
    expect(rows[1]?.textContent).toContain("이미 열려 있음");
    expect(rows[1]?.textContent).not.toContain(calls);
  });

  const blockRow = (host: string, over: Partial<EgressDestination> = {}) =>
    destination({ host, kind: "block", network: null, ...over });

  for (const [locale, words] of [
    [
      "ko",
      {
        scope:
          "워크스페이스에 둔 차단은 에이전트의 허용도 닫습니다. 모델, Git, MCP 연결의 요청에는 듣지 않습니다.",
        badge: "모두 막음",
        overrides: "차단이 앞섬",
        route:
          "이 차단은 모델, Git, MCP 요청에는 듣지 않습니다. 막으려면 그 연결을 지우세요.",
      },
    ],
    [
      "en",
      {
        scope:
          "A block on the workspace also shuts an agent's allow. It does not apply to requests of model, Git or MCP connections.",
        badge: "All blocked",
        overrides: "Block wins",
        route:
          "This block does not apply to model, Git or MCP requests. To stop them, remove that connection.",
      },
    ],
    [
      "ja",
      {
        scope:
          "ワークスペースに置いた遮断は、エージェントの許可も閉じます。モデル・Git・MCP 接続のリクエストには適用されません。",
        badge: "すべてブロック",
        overrides: "遮断が優先",
        route:
          "この遮断はモデル・Git・MCP のリクエストには適用されません。止めるにはその接続を削除してください。",
      },
    ],
  ] as const) {
    test(`[보안] ${locale}: 차단 줄은 표시가 붙고, 덮인 허용 줄은 남아 차단이 앞선다고 말하며 직접 부를 수 있다고 하지 않는다`, async () => {
      renderAt(
        PAGE,
        routes([
          blockRow("llm.example.com", { notice: "credential_route" }),
          destination({
            agent_id: AGENT,
            host: "llm.example.com",
            notice: "credential_route",
            direct_calls: true,
          }),
          PUBLIC,
        ]),
        locale,
      );
      await screen.findByText(words.scope);
      const blocked = (await screen.findByText(words.route)).closest("tr");
      const rows = within(blocked?.parentElement as HTMLElement).getAllByRole(
        "row",
      );
      expect(
        within(rows[0] as HTMLElement)
          .getAllByRole("cell")[2]
          ?.querySelector('[data-slot="badge"]')?.textContent,
      ).toBe(words.badge);
      expect(rows[0]?.textContent).toContain(words.route);
      expect(rows[1]?.textContent).toContain(words.overrides);
      expect(rows[1]?.textContent).not.toContain(words.route);
      expect(rows[1]?.textContent).not.toMatch(/직접 부를|directly|直接呼び出/);
      expect(rows[2]?.textContent).not.toContain(words.overrides);
    });
  }

  test("차단 줄은 좁히지 않은 허용 줄이 아니라서, 좁힌 허용 줄에 '좁히기가 적용되지 않는다'고 하지 않는다", async () => {
    renderAt(
      PAGE,
      routes([
        destination({ methods: READ_ONLY as ["GET"], path_patterns: [] }),
        blockRow("api.example.com", { methods: null, path_patterns: [] }),
      ]),
    );
    const rows = await rowsOf("허용 주소");
    expect(rows[0]?.textContent).toContain("차단이 앞섬");
    expect(rows[0]?.textContent).not.toContain("좁히기가 적용되지 않습니다");
  });

  test("[보안] '차단이 앞섬'은 그 차단이 덮는 호스트와 에이전트의 허용 줄에만 붙는다", async () => {
    const OTHER = "99999999-9999-4999-8999-999999999999";
    renderAt(
      PAGE,
      routes([
        blockRow("*.blocked.example"),
        blockRow("api.example.com"),
        blockRow("mine.example.org", { agent_id: AGENT }),
        destination({ host: "a.blocked.example" }),
        destination({ host: "xapi.example.com" }),
        destination({ host: "open.example.net" }),
        destination({ host: "mine.example.org", agent_id: AGENT }),
        destination({ host: "mine.example.org", agent_id: OTHER }),
      ]),
    );
    const rows = await rowsOf("허용 주소");
    expect(
      rows.slice(3).map((row) => row.textContent?.includes("차단이 앞섬")),
    ).toEqual([true, false, false, true, false]);
  });

  test("[보안] 차단을 고르면 호스트, 포트, 범위만 남고 kind block으로 저장하며, 자격 증명 주소면 바로 알린다", async () => {
    const { api } = renderAt(PAGE, {
      ...routes([PUBLIC]),
      [`POST ${LIST}`]: () =>
        json(201, blockRow("llm.example.com", { notice: "credential_route" })),
    });
    const { user, dialog } = await openForm();
    await user.click(within(dialog).getByRole("radio", { name: "차단" }));
    expect(dialog.textContent).not.toContain("메서드");
    await user.type(
      within(dialog).getByRole("textbox", { name: /호스트|주소/ }),
      "llm.example.com",
    );
    await user.click(within(dialog).getByRole("button", { name: "추가" }));
    // The list still answers without the row, so only the save's notice says it.
    await screen.findByText(/이 차단은 모델, Git, MCP 요청에는 듣지 않습니다/);
    expect(posts(api.calls)[0]?.body).toEqual({
      host: "llm.example.com",
      port: 443,
      kind: "block",
    });
  });

  for (const [status, code] of [
    [403, "FORBIDDEN"],
    [500, "INTERNAL"],
  ] as const) {
    test(`목록 읽기가 ${status}로 실패하면 빈 목록이 아니라 실패 알림과 다시 시도가 뜨고 더하기 버튼은 그대로다`, async () => {
      renderAt(PAGE, {
        ...routes([PUBLIC]),
        [`GET ${LIST}`]: () => apiError(status, code, "failed"),
      });
      const alert = await screen.findByRole("alert");
      expect(
        within(alert).getByRole("button", { name: "다시 시도" }),
      ).toBeDefined();
      expect(screen.queryByText("허용한 주소가 없습니다.")).toBe(null);
      expect(screen.queryByRole("table", { name: "허용 주소" })).toBe(null);
      expect(screen.getByRole("button", { name: "주소 추가" })).toBeDefined();
    });
  }

  test("주소로 찾기는 맞는 줄만 남긴다", async () => {
    renderAt(PAGE, routes([PUBLIC, PRIVATE]));
    await list();
    const user = await setupUser();
    const find = screen.getByLabelText("주소로 찾기");
    // The section is a column, where the input's 160px row basis is a height.
    expect(find.parentElement?.className).not.toContain("160px");
    await user.type(find, "10.0");
    await waitFor(async () =>
      expect((await rowsOf("허용 주소")).length).toBe(1),
    );
    expect((await list()).textContent).toContain("10.0.0.5:8443");
  });

  test("더하기: 포트를 비우면 443이고, 고급을 열지 않으면 읽기 전용으로 보내며, 201 뒤 목록을 한 번 다시 읽는다", async () => {
    const { api } = renderAt(PAGE, {
      ...routes([]),
      [`POST ${LIST}`]: () => json(201, PUBLIC),
    });
    await screen.findByText("허용한 주소가 없습니다.");
    const before = listReads(api.calls);
    const { user, dialog } = await openForm();
    await user.type(within(dialog).getByLabelText("주소"), "api.example.com");
    await user.clear(within(dialog).getByLabelText("포트"));
    await user.click(within(dialog).getByRole("button", { name: "추가" }));
    expect(
      await screen.findByText(
        "api.example.com:443 주소를 허용했습니다. 길게는 5초 뒤 새 연결부터 열립니다.",
      ),
    ).toBeDefined();
    expect(posts(api.calls).map((call) => call.body)).toEqual([
      { host: "api.example.com", port: 443, methods: READ_ONLY },
    ]);
    await waitFor(() => expect(listReads(api.calls)).toBe(before + 1));
  });

  test("에이전트를 고르면 body에 그 agent_id가 실린다", async () => {
    const { api } = renderAt(PAGE, {
      ...routes([]),
      [`POST ${LIST}`]: () =>
        json(201, destination({ agent_id: AGENT, port: 8443 })),
    });
    const { user, dialog } = await openForm();
    const scope = within(dialog).getByLabelText("적용 범위");
    await within(scope).findByRole("option", { name: "backend-fixer" });
    await user.type(within(dialog).getByLabelText("주소"), "api.example.com");
    const port = within(dialog).getByLabelText("포트");
    await user.clear(port);
    await user.type(port, "8443");
    await user.selectOptions(scope, AGENT);
    await user.click(within(dialog).getByRole("button", { name: "추가" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBe(null));
    expect(posts(api.calls).map((call) => call.body)).toEqual([
      {
        host: "api.example.com",
        port: 8443,
        agent_id: AGENT,
        methods: READ_ONLY,
      },
    ]);
  });

  test("[보안] 서버가 사설이라고 답하면 둘째 확인 뒤에만 acknowledge_private: true가 실린다", async () => {
    const { api } = renderAt(PAGE, {
      ...routes([]),
      [`POST ${LIST}`]: (request: Request) =>
        request
          .clone()
          .json()
          .then((body: { acknowledge_private?: boolean }) =>
            body.acknowledge_private === true
              ? json(201, PRIVATE)
              : apiError(400, "BAD_REQUEST", "refused", false, {
                  reason_code: "private_address_unacknowledged",
                }),
          ),
    } as never);
    const { user, dialog } = await openForm();
    await user.type(within(dialog).getByLabelText("주소"), "10.0.0.5");
    await user.click(within(dialog).getByRole("button", { name: "추가" }));
    const ask = await screen.findByRole("dialog", {
      name: "사설 주소를 허용할까요?",
    });
    expect(ask.textContent).toContain(
      "이 주소는 사설 네트워크 주소입니다. 허용하면 이 에이전트가 내부 망에 있는 이 주소에 접속할 수 있습니다.",
    );
    expect(ask.textContent).toContain("10.0.0.5:443");
    // The first ask carried no acknowledgement, and nothing went again yet.
    expect(posts(api.calls).map((call) => call.body)).toEqual([
      { host: "10.0.0.5", port: 443, methods: READ_ONLY },
    ]);
    await user.click(
      within(ask).getByRole("button", { name: "사설 주소 허용" }),
    );
    expect(
      await screen.findByText(
        "10.0.0.5:8443 주소를 허용했습니다. 길게는 5초 뒤 새 연결부터 열립니다.",
      ),
    ).toBeDefined();
    expect(posts(api.calls).map((call) => call.body)).toEqual([
      { host: "10.0.0.5", port: 443, methods: READ_ONLY },
      {
        host: "10.0.0.5",
        port: 443,
        methods: READ_ONLY,
        acknowledge_private: true,
      },
    ]);
  });

  test("[보안] 사설 확인을 취소하면 아무것도 다시 보내지 않고 더하기 창은 그대로다", async () => {
    const { api } = renderAt(PAGE, {
      ...routes([]),
      [`POST ${LIST}`]: () =>
        apiError(400, "BAD_REQUEST", "refused", false, {
          reason_code: "private_address_unacknowledged",
        }),
    });
    const { user, dialog } = await openForm();
    await user.type(within(dialog).getByLabelText("주소"), "10.0.0.5");
    await user.click(within(dialog).getByRole("button", { name: "추가" }));
    const ask = await screen.findByRole("dialog", {
      name: "사설 주소를 허용할까요?",
    });
    await user.click(within(ask).getByRole("button", { name: "취소" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "사설 주소를 허용할까요?" }),
      ).toBe(null),
    );
    expect(screen.getByRole("dialog", { name: "주소 추가" })).toBeDefined();
    expect(posts(api.calls).length).toBe(1);
    expect(JSON.stringify(api.calls.map((call) => call.body))).not.toContain(
      "acknowledge_private",
    );
  });

  const REFUSED: readonly (readonly [number, string, string, string])[] = [
    [
      400,
      "BAD_REQUEST",
      "credential_route_host",
      "이 주소와 포트로는 자격 증명이 실려 갑니다(모델 연결, 저장소의 Git 호스트, object store, MCP 서버, 패키지 레지스트리). 에이전트는 그 길로만 닿으므로 허용 주소에 넣을 수 없습니다.",
    ],
    [
      400,
      "BAD_REQUEST",
      "packages_redirect_host",
      "이 주소와 포트는 세션 규칙의 '패키지 파일을 받아 올 다른 주소'에 있습니다. 패키지 저장소가 넘겨줄 때만 받아 오는 주소라 허용 주소에 넣을 수 없습니다.",
    ],
    [
      400,
      "BAD_REQUEST",
      "resolves_to_private",
      "이 이름은 사설 주소로 풀려서 허용할 수 없습니다. 이름이 가리키는 주소는 나중에 바뀔 수 있기 때문입니다. 사설 목적지는 IP 주소로 적고 사설 주소 허용을 확인하세요.",
    ],
    [
      400,
      "BAD_REQUEST",
      "address_not_allowed",
      "이 주소는 metadata, loopback, link-local 같은 열 수 없는 주소나 이 설치 자신의 주소로 풀립니다. 허용할 수 없습니다.",
    ],
    [
      400,
      "BAD_REQUEST",
      "host_invalid",
      "주소는 정확한 이름이나 IP 주소 하나, 또는 맨 왼쪽 *.과 이름 둘 이상(*.example.com)입니다. 다른 와일드카드, scheme, 경로, 포트는 넣지 않습니다(포트는 따로 적습니다).",
    ],
    [
      503,
      "BACKEND_UNAVAILABLE",
      "unreachable",
      "이름이 풀리지 않았습니다. 아무것도 저장하지 않았습니다.",
    ],
    [
      503,
      "BACKEND_UNAVAILABLE",
      "installation_hosts_pending",
      "이 설치 자신의 주소를 아직 확인하는 중입니다. 잠시 뒤 다시 시도하세요. 아무것도 저장하지 않았습니다.",
    ],
    [
      503,
      "BACKEND_UNAVAILABLE",
      "installation_hosts_unavailable",
      "이 설치 자신의 주소를 읽지 못해 판정할 수 없습니다. 아무것도 저장하지 않았습니다.",
    ],
    [
      404,
      "NOT_FOUND",
      "agent_not_found",
      "이 워크스페이스에 그 에이전트가 없습니다.",
    ],
    [
      403,
      "FORBIDDEN",
      "web_session_required",
      "허용 주소는 콘솔에 로그인한 세션에서만 바꿀 수 있습니다.",
    ],
  ];
  for (const [status, code, reason, words] of REFUSED) {
    test(`거절 ${status} ${reason}: 제 문구가 뜨고 목록 줄 수는 그대로다`, async () => {
      const { api } = renderAt(PAGE, {
        ...routes([PUBLIC]),
        [`POST ${LIST}`]: () =>
          apiError(status, code, "refused", false, { reason_code: reason }),
      });
      await list();
      const { user, dialog } = await openForm();
      await user.type(within(dialog).getByLabelText("주소"), "api.example.com");
      await user.click(within(dialog).getByRole("button", { name: "추가" }));
      expect(await within(dialog).findByText(words)).toBeDefined();
      expect(
        screen.queryByRole("dialog", { name: "사설 주소를 허용할까요?" }),
      ).toBe(null);
      expect(posts(api.calls).length).toBe(1);
      // The page behind the open dialog is hidden from the accessibility tree.
      const table = screen.getByRole("table", {
        name: "허용 주소",
        hidden: true,
      });
      expect(within(table).getAllByRole("row", { hidden: true }).length).toBe(
        2,
      );
    });
  }

  test("삭제: 취소하면 DELETE 0회, 확인하면 DELETE 1회", async () => {
    const { api } = renderAt(PAGE, {
      ...routes([PUBLIC]),
      [`DELETE ${LIST}/${PUBLIC.id}`]: () =>
        json(200, { id: PUBLIC.id, deleted: true }),
    });
    await list();
    const user = await setupUser();
    const deletes = () =>
      api.calls.filter((call) => call.method === "DELETE").map((c) => c.path);
    const remove = screen.getByRole("button", {
      name: "api.example.com:443 삭제",
    });
    await user.click(remove);
    let confirm = await screen.findByRole("dialog", {
      name: "이 주소를 삭제할까요?",
    });
    await user.click(within(confirm).getByRole("button", { name: "취소" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBe(null));
    expect(deletes()).toEqual([]);
    await user.click(remove);
    confirm = await screen.findByRole("dialog", {
      name: "이 주소를 삭제할까요?",
    });
    await user.click(within(confirm).getByRole("button", { name: "삭제" }));
    expect(
      await screen.findByText(
        "api.example.com:443 주소를 삭제했습니다. 새 연결부터 막히고, 열린 연결은 30초 안에 끊깁니다.",
      ),
    ).toBeDefined();
    expect(deletes()).toEqual([`${LIST}/${PUBLIC.id}`]);
  });

  for (const [locale, words] of [
    [
      "ko",
      {
        remove: "llm.example.com:443 삭제",
        confirm: "삭제",
        consequence:
          "차단을 삭제하면 덮여 있던 허용과 공개 웹 읽기가 다시 열립니다.",
        removed:
          "llm.example.com:443 차단을 삭제했습니다. 이 차단이 덮고 있던 허용과 공개 웹 읽기는 다시 열립니다.",
        open: "주소 추가",
        block: "차단",
        submit: "추가",
        portOnly:
          "이 이름의 이 포트만 막습니다. 다른 포트도 막으려면 줄을 하나씩 추가하세요. 공개 웹 읽기가 켜져 있으면 이 사이트의 다른 포트나 IP 주소는 읽기 전용으로 열려 있을 수 있습니다.",
        added:
          "llm.example.com:443 주소를 차단했습니다. 새 연결은 바로 막히고, 열려 있던 연결은 보통 30초 안에 끊깁니다.",
      },
    ],
    [
      "en",
      {
        remove: "Remove llm.example.com:443",
        confirm: "Remove",
        consequence:
          "Removing the block opens again the allows and public web reading it covered.",
        removed:
          "Removed the block on llm.example.com:443. The allows and public web reading it covered are open again.",
        open: "Add address",
        block: "Block",
        submit: "Add",
        portOnly:
          "Only this port of this name is blocked. To block other ports too, add a row for each. If public web reading is on, other ports of this site or its IP address may still be open for reading only.",
        added:
          "Blocked llm.example.com:443. New connections are refused at once, and open connections usually close within 30 seconds.",
      },
    ],
    [
      "ja",
      {
        remove: "llm.example.com:443 を削除",
        confirm: "削除",
        consequence:
          "遮断を削除すると、覆われていた許可と公開 Web の読み取りが再び開きます。",
        removed:
          "llm.example.com:443 の遮断を削除しました。この遮断が覆っていた許可と公開 Web の読み取りは再び開きます。",
        open: "アドレスを追加",
        block: "遮断",
        submit: "追加",
        portOnly:
          "この名前のこのポートだけを遮断します。ほかのポートも遮断するには、行を一つずつ追加してください。 公開 Web の読み取りがオンの場合、このサイトのほかのポートや IP アドレスは読み取り専用で開いていることがあります。",
        added:
          "llm.example.com:443 を遮断しました。新しい接続はすぐに拒否され、開いている接続は通常30秒以内に切れます。",
      },
    ],
  ] as const) {
    test(`[보안] ${locale}: 차단 줄을 빼는 확인 창과 알림은 덮였던 것이 다시 열린다고 말한다`, async () => {
      const blocked = blockRow("llm.example.com");
      renderAt(
        PAGE,
        {
          ...routes([blocked]),
          [`DELETE ${LIST}/${blocked.id}`]: () =>
            json(200, { id: blocked.id, deleted: true }),
        },
        locale,
      );
      const user = await setupUser();
      await user.click(
        await screen.findByRole("button", { name: words.remove }),
      );
      const confirm = await screen.findByRole("dialog");
      expect(confirm.textContent).toContain(words.consequence);
      await user.click(
        within(confirm).getByRole("button", { name: words.confirm }),
      );
      expect(await screen.findByText(words.removed)).toBeDefined();
    });

    test(`[보안] ${locale}: 차단을 고르면 포트 아래에 닫지 않는 것을 말하고, 저장하면 끊기는 때를 알린다`, async () => {
      renderAt(
        PAGE,
        {
          ...routes([PUBLIC]),
          [`POST ${LIST}`]: () => json(201, blockRow("llm.example.com")),
        },
        locale,
      );
      const user = await setupUser();
      await user.click(await screen.findByRole("button", { name: words.open }));
      const dialog = await screen.findByRole("dialog");
      expect(dialog.textContent).not.toContain(words.portOnly);
      await user.click(
        within(dialog).getByRole("radio", { name: words.block }),
      );
      expect(dialog.textContent).toContain(words.portOnly);
      await user.type(
        dialog.querySelector('input[name="host"]') as HTMLElement,
        "llm.example.com",
      );
      await user.click(
        within(dialog).getByRole("button", { name: words.submit }),
      );
      expect(await screen.findByText(words.added)).toBeDefined();
    });
  }

  for (const [own, workspace, warns] of [
    [false, false, false],
    [true, false, true],
    [false, true, true],
  ] as const) {
    test(`[보안] 에이전트 차단의 공개 웹 읽기 안내: 에이전트 ${own}, 워크스페이스 ${workspace}면 ${warns ? "보인다" : "보이지 않는다"}`, async () => {
      const { api } = renderAt(PAGE, {
        ...routes([PUBLIC]),
        [`GET /v1/agents/${AGENT}/public-web-read`]: () =>
          json(200, {
            public_web_read: own,
            workspace_public_web_read: workspace,
          }),
      });
      const { user, dialog } = await openForm();
      await user.selectOptions(
        dialog.querySelector('select[name="agent_id"]') as HTMLElement,
        AGENT,
      );
      // Only a block needs the switch.
      expect(
        api.calls.filter((call) => call.path.endsWith("/public-web-read")),
      ).toEqual([]);
      await user.click(within(dialog).getByRole("radio", { name: "차단" }));
      await waitFor(() =>
        expect(dialog.textContent?.includes("공개 웹 읽기가 켜져")).toBe(warns),
      );
      expect(dialog.textContent).toContain("이 이름의 이 포트만 막습니다.");
    });
  }

  test("[보안] workspace.manage가 없는 member: 메뉴에 없고, 주소로 열면 거절 화면이고, 쓰기 버튼과 목록 읽기가 없다", async () => {
    const { api } = renderAt(PAGE, routes([PUBLIC], memberMe()));
    expect(
      await screen.findByText("이 화면을 볼 권한이 없습니다"),
    ).toBeDefined();
    expect(screen.queryByRole("link", { name: "외부 사이트 접속" })).toBe(null);
    expect(screen.queryByRole("button", { name: "주소 추가" })).toBe(null);
    expect(screen.queryByRole("button", { name: /삭제/ })).toBe(null);
    expect(listReads(api.calls)).toBe(0);
  });

  test("평문 포트 경고는 80에서만 보이고 443에서는 보이지 않는다", async () => {
    renderAt(PAGE, routes([]));
    const { user, dialog } = await openForm();
    const warning =
      "이 포트는 암호화되지 않은 연결에 자주 쓰입니다. 주고받는 내용이 보호되지 않을 수 있습니다.";
    const port = within(dialog).getByLabelText("포트") as HTMLInputElement;
    expect(port.value).toBe("443");
    expect(within(dialog).queryByText(warning)).toBe(null);
    await user.clear(port);
    await user.type(port, "80");
    expect(within(dialog).getByText(warning)).toBeDefined();
    await user.clear(port);
    await user.type(port, "443");
    expect(within(dialog).queryByText(warning)).toBe(null);
  });

  test("평문 포트 경고는 21, 23, 25, 80, 110, 143, 8080 일곱 곳에서 모두 보이고 그 밖에서는 보이지 않는다", async () => {
    renderAt(PAGE, routes([]));
    const { user, dialog } = await openForm();
    const warning =
      "이 포트는 암호화되지 않은 연결에 자주 쓰입니다. 주고받는 내용이 보호되지 않을 수 있습니다.";
    const port = within(dialog).getByLabelText("포트") as HTMLInputElement;
    for (const plain of ["21", "23", "25", "80", "110", "143", "8080"]) {
      await user.clear(port);
      await user.type(port, plain);
      expect(within(dialog).queryByText(warning)).not.toBe(null);
    }
    for (const other of ["22", "443", "993", "8443"]) {
      await user.clear(port);
      await user.type(port, other);
      expect(within(dialog).queryByText(warning)).toBe(null);
    }
  });

  test("더하기 창을 취소로 닫으면 연 버튼으로 초점이 돌아온다", async () => {
    renderAt(PAGE, routes([]));
    const { user, dialog } = await openForm();
    await user.click(within(dialog).getByRole("button", { name: "취소" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBe(null));
    const opener = screen.getByRole("button", { name: "주소 추가" });
    await waitFor(() => expect(document.activeElement === opener).toBe(true));
  });

  test("삭제 확인 창을 Esc로 닫으면 그 줄의 삭제 버튼으로 초점이 돌아온다", async () => {
    renderAt(PAGE, routes([PUBLIC]));
    await list();
    const user = await setupUser();
    const opener = screen.getByRole("button", {
      name: "api.example.com:443 삭제",
    });
    opener.focus();
    await user.keyboard("{Enter}");
    await screen.findByRole("dialog", { name: "이 주소를 삭제할까요?" });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBe(null));
    await waitFor(() => expect(document.activeElement === opener).toBe(true));
  });
});

describe("막힌 주소 탭", () => {
  const DENIALS = "/v1/workspace/egress-denials";
  const line = (
    agentId: string | null,
    host: string,
    port: number,
    turns: number,
  ) => ({
    agent_id: agentId,
    host,
    port,
    first_denied_at: AT,
    last_denied_at: "2026-12-02T09:00:00.000Z",
    denied_turns: turns,
  });
  const denialReads = <C extends Call>(calls: readonly C[]) =>
    calls.filter((call) => call.method === "GET" && call.path === DENIALS);

  test("에이전트와 주소마다 한 줄: 에이전트 이름, 막힌 turn 수, 다음 쪽은 더 보기로 읽는다", async () => {
    const { api } = renderAt(PAGE, {
      ...routes([PUBLIC]),
      [`GET ${DENIALS}`]: (request: Request) =>
        new URL(request.url).searchParams.get("cursor") === "next"
          ? json(200, {
              items: [line(null, "loose.example.com", 443, 1)],
              next_cursor: null,
            })
          : json(200, {
              items: [line(AGENT, "fd00::15", 8443, 3)],
              next_cursor: "next",
            }),
    });
    await list();
    expect(denialReads(api.calls)).toEqual([]);
    const user = await setupUser();
    await user.click(screen.getByRole("tab", { name: "막힌 주소" }));
    const rows = await screen.findByRole("table", { name: "막힌 주소" });
    await waitFor(() => expect(rows.textContent).toContain("backend-fixer"));
    expect(rows.textContent).toContain("[fd00::15]:8443");
    const cells = within(
      within(rows).getAllByRole("row")[1] as HTMLElement,
    ).getAllByRole("cell");
    expect(cells.at(-1)?.textContent).toBe("3");
    // On a phone, under the address; a line without reasons leaves no gap.
    expect(
      cells[0]?.querySelector("[data-slot=table-summary]")?.textContent,
    ).toMatch(/^backend-fixer · \d/);
    await user.click(screen.getByRole("button", { name: "더 보기" }));
    expect(
      await within(rows).findByText("loose.example.com:443"),
    ).toBeDefined();
    expect(rows.textContent).toContain("에이전트 없는 세션");
    expect(denialReads(api.calls).map((call) => call.search)).toEqual([
      "",
      "?cursor=next",
    ]);
  });

  test("막힌 주소가 없으면 그렇다고 쓴다", async () => {
    renderAt(PAGE, {
      ...routes([PUBLIC]),
      [`GET ${DENIALS}`]: () => json(200, { items: [], next_cursor: null }),
    });
    await list();
    const user = await setupUser();
    await user.click(screen.getByRole("tab", { name: "막힌 주소" }));
    expect(await screen.findByText("막힌 주소가 없습니다.")).toBeDefined();
  });

  test("[보안] workspace.manage가 없는 member는 막힌 주소도 읽지 않는다", async () => {
    const { api } = renderAt(PAGE, routes([PUBLIC], memberMe()));
    expect(
      await screen.findByText("이 화면을 볼 권한이 없습니다"),
    ).toBeDefined();
    expect(screen.queryByRole("tab", { name: "막힌 주소" })).toBe(null);
    expect(denialReads(api.calls)).toEqual([]);
  });
});
