import { describe, expect, test } from "bun:test";
import type {
  EgressDenialReason,
  EgressLogDenied,
  EgressLogReached,
} from "@werft-ai/contracts";
import { refusalNote, setupUser } from "@werft-ai/ui/test-support/dom";
import { agentMenu } from "../test-support/agent-menu.ts";
import { AGENT_ID, agentServer } from "../test-support/fake-agents.ts";
import { apiError, json, me, memberMe } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { cleanup, renderAt, screen, waitFor, within } = await appHarness();

const PAGE = `/agents/${AGENT_ID}?tab=network#con-log`;
const WORKSPACE_PAGE = "/settings/workspace/network-access?tab=blocked";
const LOG = `/v1/agents/${AGENT_ID}/egress-log`;
const WORKSPACE_LOG = "/v1/workspace/egress-log";
const ASKS = `/v1/agents/${AGENT_ID}/egress-allow-requests`;
const DESTINATIONS = "/v1/workspace/egress-destinations";
const SESSION_ID = "0f8b6a52-3d1e-4c7a-9b2f-5e6d7c8a9b01";
const GIT_FETCH = "git 받기";

type Line = EgressLogReached | EgressLogDenied;

const common = {
  agent_id: AGENT_ID,
  agent_name: "결제 담당",
  port: 443,
  first_on: "2026-12-08",
  last_on: "2026-12-09",
  turns: 2,
  sessions: [
    { id: SESSION_ID, title: null, last_at: "2026-12-09T03:00:00.000Z" },
  ] satisfies EgressLogReached["sessions"],
};
const reached = (
  host: string,
  over: Partial<EgressLogReached> = {},
): EgressLogReached => ({
  ...common,
  host,
  result: "reached",
  route: "forward",
  route_ref: null,
  network: "public",
  allowed_by: [],
  requests: 12,
  bytes_sent: 1500,
  bytes_received: 2_500_000,
  ...over,
});
const denied = (
  host: string,
  over: Partial<EgressLogDenied> = {},
): EgressLogDenied => ({
  ...common,
  host,
  result: "denied",
  reasons: ["not_listed"],
  last_reason: "not_listed",
  methods: [],
  hints: [],
  blocked: false,
  allowed: false,
  secret_levels: [],
  request: null,
  notice: null,
  action: null,
  ...over,
});

/** The line as it comes to a reader who may view none of its sessions. */
function unseen<L extends Line>(line: L): L {
  const kept = { ...line };
  delete kept.turns;
  delete kept.sessions;
  return kept;
}

const listed = (items: readonly Line[], next_cursor: string | null = null) =>
  json(200, { items, next_cursor });

const agentLog = (items: readonly Line[], who = memberMe()) => ({
  ...agentServer().routes,
  "GET /v1/auth/me": () => json(200, who),
  "GET /v1/my-teams": () => json(200, { items: [], next_cursor: null }),
  [`GET ${LOG}`]: () => listed(items),
});

const table = () => screen.findByRole("table", { name: "접속 기록" });
const rows = async () =>
  within(await table())
    .getAllByRole("row")
    .slice(1);
/** The line of this address, with what opens under it once pressed. */
async function opened(address: string) {
  const toggle = within(await table()).getByRole("button", { name: address });
  await (await setupUser()).click(toggle);
  return document.getElementById(
    toggle.getAttribute("aria-controls") ?? "",
  ) as HTMLElement;
}
const facts = (detail: HTMLElement) =>
  Object.fromEntries(
    [...detail.querySelectorAll("dt")].map((name) => [
      name.textContent,
      name.nextElementSibling?.textContent,
    ]),
  );
const asked = (
  api: { calls: readonly { method: string; path: string; search: string }[] },
  path: string,
) =>
  api.calls
    .filter((call) => call.method === "GET" && call.path === path)
    .map((call) => Object.fromEntries(new URLSearchParams(call.search)));

describe("에이전트의 접속 기록", () => {
  test("접속한 주소와 막힌 주소를 한 표에 놓고, 어떻게 나갔는지와 왜 막혔는지, 보낸 양, 마지막 날짜를 말한다", async () => {
    renderAt(
      PAGE,
      agentLog([
        reached("api.example.com"),
        reached("github.com", { route: "repository", route_ref: "app" }),
        denied("[fd00::15]", { host: "fd00::15", port: 8443 }),
      ]),
    );
    expect(
      within(await table())
        .getAllByRole("columnheader")
        .map((head) => head.textContent),
    ).toEqual(["주소", "결과", "전송량", "마지막 (UTC)", "할 일"]);
    const cells = (await rows()).map((row) =>
      within(row)
        .getAllByRole("cell")
        .slice(1, 4)
        .map((cell) => cell.textContent),
    );
    expect(cells).toEqual([
      ["접속함허용 주소", "1.5kB", "12월 9일"],
      ["접속함Git · app", "1.5kB", "12월 9일"],
      ["막힘허용한 주소가 아님", "—", "12월 9일"],
    ]);
    const names = (await rows()).map(
      (row) => within(row).getAllByRole("button")[0]?.textContent,
    );
    // The usual port is not said.
    expect(names).toEqual(["api.example.com", "github.com", "[fd00::15]:8443"]);
  });

  test("줄을 펼치면 요청 수와 양, 허용한 주소, 처음 날짜와 볼 수 있는 세션이 있고, 다시 누르면 접힌다", async () => {
    renderAt(
      PAGE,
      agentLog([
        reached("a.docs.example.com", {
          allowed_by: ["*.docs.example.com"],
          sessions: [
            {
              id: SESSION_ID,
              title: "배포 점검",
              last_at: "2026-12-09T03:00:00.000Z",
            },
          ],
        }),
      ]),
    );
    const detail = await opened("a.docs.example.com");
    expect(facts(detail)).toEqual({
      요청: "12번 (턴 2개)",
      전송량: "1.5kB",
      수신량: "2.4MB",
      "허용한 주소": "*.docs.example.com",
      "처음 (UTC)": "12월 8일",
      세션: "배포 점검 12월 9일 12:00",
    });
    expect(
      within(detail)
        .getByRole("link", { name: "배포 점검" })
        .getAttribute("href"),
    ).toBe(`/sessions/${SESSION_ID}`);
    await (await setupUser()).click(
      within(await table()).getByRole("button", { name: "a.docs.example.com" }),
    );
    expect(await rows()).toHaveLength(1);
  });

  test("[보안] 턴과 세션이 없는 줄에는 두 칸이 없고, 까닭도 말하지 않는다", async () => {
    const rest = unseen(reached("hidden.example.com"));
    const stopped = unseen(denied("stop.example.com"));
    renderAt(
      PAGE,
      agentLog([
        rest,
        { ...rest, host: "raw.example.com", requests: null },
        stopped,
      ]),
    );
    expect(facts(await opened("hidden.example.com"))).toEqual({
      요청: "12번",
      전송량: "1.5kB",
      수신량: "2.4MB",
      "처음 (UTC)": "12월 8일",
    });
    expect(facts(await opened("raw.example.com"))).toMatchObject({
      요청: "알 수 없음",
    });
    expect(Object.keys(facts(await opened("stop.example.com")))).toEqual([
      "이유",
      "처음 (UTC)",
    ]);
    expect(document.body.textContent).not.toContain("볼 수 있는 세션");
  });

  test("허용해도 열리지 않는 주소는 허용했다고 하지 않고, 어디서 여는지 또는 여는 방법이 없다고 말한다", async () => {
    renderAt(
      PAGE,
      agentLog([
        denied("registry.npmjs.org", {
          notice: "packages_route",
          allowed: true,
        }),
        denied("pypi.org", { notice: "packages_route", agent_id: null }),
        denied("npm.pkg.github.com", {
          notice: "credential_route",
          hints: ["git_fetch"],
        }),
      ]),
    );
    expect((await rows())[0]?.textContent).not.toContain("허용됨");
    for (const [host, says] of [
      ["registry.npmjs.org", "'공개 레지스트리 사용'를 켜야 받습니다."],
      ["pypi.org", "에이전트 없이 실행한 세션에서는 여는 방법이 없습니다."],
      ["npm.pkg.github.com", "연결한 저장소, MCP 서버, GitHub Packages로만"],
    ] as const) {
      const detail = await opened(host);
      expect(facts(detail).이유).toContain("허용해도 열리지 않습니다.");
      expect(facts(detail).이유).toContain(says);
      expect(detail.textContent).not.toContain(GIT_FETCH);
    }
    expect(screen.queryByRole("button", { name: /허용/ })).toBeNull();
  });

  test("[보안] 관리자가 아니면 서버가 볼 수 있다고 한 사람에게만 접속 기록 탭이 있다", async () => {
    for (const [actions, tabs] of [
      [["egress_access.read"], ["허용 주소", "접속 기록"]],
      [[], []],
    ] as const) {
      renderAt(PAGE, {
        ...agentLog([reached("api.example.com")]),
        ...agentServer({ actions: [...actions] }).routes,
        "GET /v1/auth/me": () => json(200, memberMe()),
      });
      if (tabs.length > 0) {
        expect(await rows()).toHaveLength(1);
      } else {
        await screen.findByText("에이전트 관리자와 오너만 볼 수 있습니다.");
        expect(screen.queryByRole("table", { name: "접속 기록" })).toBeNull();
      }
      expect(
        screen.queryAllByRole("tab").map((tab) => tab.textContent),
      ).toEqual([...tabs]);
      cleanup();
    }
  });

  test.each([
    ["ko", "워크스페이스 멤버만 볼 수 있습니다.", "워크스페이스 오너에게"],
    ["en", "Only members of the workspace", "ask a workspace owner"],
    ["ja", "ワークスペースのメンバーだけです", "ワークスペースオーナーに"],
  ] as const)(
    "[보안] 서버가 주소를 거절하면 표와 찾기 없이 까닭과 물어볼 사람만 말한다 (%s)",
    async (locale, why, whom) => {
      renderAt(
        PAGE,
        {
          ...agentLog([]),
          [`GET ${LOG}`]: () => apiError(403, "FORBIDDEN", "role"),
        },
        locale,
      );
      const said = (await screen.findByText(new RegExp(why))).textContent;
      expect(said).toContain(whom);
      expect(said).not.toMatch(/\d/);
      expect(screen.queryByRole("table")).toBeNull();
      expect(screen.queryByRole("searchbox")).toBeNull();
    },
  );

  test("세지 못한 요청과 양은 0이 아니라 알 수 없다고 한다", async () => {
    renderAt(
      PAGE,
      agentLog([
        reached("registry.npmjs.org", {
          route: "packages",
          route_ref: "npm",
          requests: null,
          bytes_sent: null,
          bytes_received: null,
        }),
        reached("empty.example.com", { bytes_sent: 0 }),
      ]),
    );
    const [unknown, none] = await rows();
    expect(
      within(unknown as HTMLElement).getAllByRole("cell")[2]?.textContent,
    ).toBe("알 수 없음");
    expect(
      within(none as HTMLElement).getAllByRole("cell")[2]?.textContent,
    ).toBe("0B");
    expect(facts(await opened("registry.npmjs.org"))).toMatchObject({
      요청: "알 수 없음 (턴 2개)",
      전송량: "알 수 없음",
      수신량: "알 수 없음",
    });
  });

  for (const [locale, table, mixed, known, none, turns] of [
    ["ko", "접속 기록", "20B 이상", "2B", "알 수 없음", "3번 이상 (턴 2개)"],
    [
      "en",
      "Access log",
      "20 B or more",
      "2 B",
      "Unknown",
      "3 or more (turns: 2)",
    ],
    [
      "ja",
      "アクセス記録",
      "20 B 以上",
      "2 B",
      "不明",
      "3 回以上 (ターン 2 件)",
    ],
  ] as const)
    test(`세지 않은 때가 섞인 주소는 아는 만큼을 이상으로 말한다 (${locale})`, async () => {
      const uncounted = {
        requests: null,
        bytes_sent: null,
        bytes_received: null,
      };
      renderAt(
        PAGE,
        agentLog([
          reached("mixed.example.com", {
            ...uncounted,
            at_least: { requests: 3, bytes_sent: 20, bytes_received: 0 },
          }),
          reached("counted.example.com", { requests: 3, bytes_sent: 2 }),
          reached("before.example.com", uncounted),
        ]),
        locale,
      );
      const log = await screen.findByRole("table", { name: table });
      expect(
        within(log)
          .getAllByRole("row")
          .slice(1)
          .map((row) => within(row).getAllByRole("cell")[2]?.textContent),
      ).toEqual([mixed, known, none]);
      const toggle = within(log).getByRole("button", {
        name: "mixed.example.com",
      });
      await (await setupUser()).click(toggle);
      const detail = document.getElementById(
        toggle.getAttribute("aria-controls") ?? "",
      ) as HTMLElement;
      expect(Object.values(facts(detail))).toContain(turns);
    });

  test("막힌 줄을 펼치면 까닭 모두,막힌 메서드, git 받기 안내, 거절한 이유가 있다", async () => {
    renderAt(
      PAGE,
      agentLog([
        denied("git.example.com", {
          reasons: ["method", "websocket"],
          last_reason: "method",
          methods: ["POST"],
          hints: ["git_fetch"],
          request: {
            id: crypto.randomUUID(),
            state: "returned",
            reason: "Use the mirror",
          },
        }),
      ]),
    );
    const [row] = await rows();
    // Beside the result, the latest reason alone and what came of asking.
    expect(
      within(row as HTMLElement).getAllByRole("cell")[1]?.textContent,
    ).toBe("막힘허용한 메서드가 아님 · 거절");
    const detail = await opened("git.example.com");
    const said = facts(detail);
    expect(said["이유"]).toContain("허용한 메서드가 아님, websocket");
    expect(said["이유"]).toContain(GIT_FETCH);
    expect(said["차단된 메서드"]).toBe("POST");
    expect(said["거절 이유"]).toBe("Use the mirror");
    expect(
      within(detail)
        .getByRole("link", { name: /받기만 예 보기/ })
        .getAttribute("href"),
    ).toBe(
      "https://jeongjaesoon.github.io/werft/ko/agents/network-access/#git-fetch-only",
    );
  });

  test("등록하지 않아 막힌 주소가 IP면, 이름과 달리 웹 읽기로도 열리지 않는다고 한다", async () => {
    renderAt(
      PAGE,
      agentLog([denied("93.184.216.34"), denied("name.example.com")]),
    );
    const says = "IP로 적은 주소는 열리지 않습니다.";
    expect(facts(await opened("93.184.216.34"))["이유"]).toContain(says);
    expect(facts(await opened("name.example.com"))["이유"]).not.toContain(says);
  });

  test("결과, 기간, 찾는 글은 서버에 묻고, 결과가 없으면 그렇다고 한다", async () => {
    const { api } = renderAt(PAGE, {
      ...agentLog([]),
      [`GET ${LOG}`]: (request: Request) =>
        listed(
          new URL(request.url).searchParams.has("q")
            ? []
            : [denied("api.example.com")],
        ),
    });
    await table();
    const monthAgo = asked(api, LOG)[0]?.from ?? "";
    // Thirty UTC days, today among them.
    expect(
      Math.round((Date.now() - Date.parse(monthAgo)) / 86_400_000 - 0.5),
    ).toBe(29);
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "막힘" }));
    await waitFor(() =>
      expect(asked(api, LOG).at(-1)).toMatchObject({
        result: "denied",
        from: monthAgo,
      }),
    );
    await user.selectOptions(
      screen.getByRole("combobox", { name: "기간" }),
      "전체 기간",
    );
    await waitFor(() =>
      expect(Object.keys(asked(api, LOG).at(-1) ?? {}).sort()).toEqual([
        "limit",
        "result",
      ]),
    );
    await user.type(
      screen.getByRole("searchbox", { name: "주소로 찾기" }),
      "nowhere",
    );
    expect(await screen.findByText("찾는 주소가 없습니다.")).toBeDefined();
    expect(asked(api, LOG).at(-1)).toMatchObject({
      result: "denied",
      q: "nowhere",
    });
  });

  test("한 쪽은 열 줄이고, 다음은 받은 줄을 다 본 뒤에 서버에 묻는다", async () => {
    const page = (name: string, count: number) =>
      Array.from({ length: count }, (_, n) =>
        reached(`${name}${n}.example.com`),
      );
    const { api } = renderAt(PAGE, {
      ...agentLog([]),
      [`GET ${LOG}`]: (request: Request) =>
        new URL(request.url).searchParams.get("cursor") === "next"
          ? listed(page("late", 3))
          : listed(page("early", 10), "next"),
    });
    expect(await rows()).toHaveLength(10);
    // The API counts no lines: while more are to be read, only that.
    expect(screen.getByText("10개 넘음 · 1–10")).toBeDefined();
    await (await setupUser()).click(
      screen.getByRole("button", { name: /다음/ }),
    );
    await waitFor(async () => expect(await rows()).toHaveLength(3));
    expect((await rows())[0]?.textContent).toContain("late0.example.com");
    expect(screen.getByText("13개 가운데 11–13")).toBeDefined();
    expect(asked(api, LOG).at(-1)).toMatchObject({ cursor: "next" });
  });

  test("읽지 못하면 비었다고 하지 않고 다시 읽을 수 있다", async () => {
    let fail = true;
    renderAt(PAGE, {
      ...agentLog([]),
      [`GET ${LOG}`]: () =>
        fail
          ? apiError(500, "INTERNAL_ERROR", "down")
          : listed([reached("api.example.com")]),
    });
    const retry = await screen.findByRole("button", { name: "다시 시도" });
    expect(screen.queryByText("찾는 주소가 없습니다.")).toBeNull();
    fail = false;
    await (await setupUser()).click(retry);
    expect(await rows()).toHaveLength(1);
  });

  test("이 콘솔이 모르는 길, 까닭, 요청 상태는 받은 그대로 보인다", async () => {
    renderAt(
      PAGE,
      agentLog([
        reached("new.example.com", {
          route: "tunnel" as "forward",
        }),
        denied("old.example.com", {
          reasons: ["later_reason" as "blocked"],
          last_reason: null,
          request: {
            id: crypto.randomUUID(),
            state: "withdrawn" as "open",
            reason: null,
          },
        }),
      ]),
      "ko",
      // A newer server's values break the contract; production only warns.
      "warn",
    );
    const [way, reason] = await rows();
    expect(way?.textContent).toContain("tunnel");
    expect(reason?.textContent).toContain("later_reason");
    expect(reason?.textContent).not.toContain("undefined");
  });

  test("[보안] 관리하지 않는 멤버는 누가 볼 수 있는지만 보고, 서버에 묻지도 않는다", async () => {
    const { api } = renderAt(PAGE, {
      ...agentLog([denied("api.example.com")]),
      ...agentServer({ actions: [] }).routes,
    });
    await agentMenu(screen).ready();
    expect(
      screen.getByText("에이전트 관리자와 오너만 볼 수 있습니다."),
    ).toBeDefined();
    expect(screen.queryByRole("tab")).toBeNull();
    expect(api.calls.filter((call) => call.path.includes("/egress-"))).toEqual(
      [],
    );
  });
});

/** What a line whose address no allow would open says to do instead. */
const FIXED_BY = {
  traversal: "경로를 정해 둔 주소에서는",
  websocket: "websocket을 쓸 수 없습니다",
  tls_handshake_failed: "도구가 Werft 인증서를 믿게 설정하세요",
  web_search_off: "오너가 웹 검색을 켜야 합니다",
  foreign_key: "비밀 값의 환경 변수를 그대로 쓰게 하세요",
  look_around: "에이전트에게 직접 시키세요",
  two_connections: "요청을 나누어 보내게 하세요",
  place: "멤버가 새로 시켜야 합니다",
  no_key: "[변경]에서 값을 다시 넣으세요",
  key_unusable: "[변경]에서 값을 다시 넣으세요",
  github_read_only: "push는 git으로",
  github_api_only: "gh 명령을 쓰게 하세요",
  github_unavailable: "GitHub App의 설치와 저장소를 확인해야",
  access_lost: "이 세션을 쓸 수 있는 사람이 다시",
  budget_spent: "월 예산을 올려야 합니다",
} as const satisfies Partial<Record<EgressDenialReason, string>>;

describe("[보안] 막힌 줄에서 할 수 있는 일은 서버가 정한 대로다", () => {
  test("서버가 허용이나 요청을 준 줄에만 그 단추가 있다", async () => {
    renderAt(
      PAGE,
      agentLog([
        denied("allow.example.com", { action: "allow" }),
        denied("ask.example.com", { action: "request" }),
        denied("none.example.com"),
        reached("open.example.com"),
      ]),
    );
    expect(
      (await rows()).map((row) =>
        within(row)
          .getAllByRole("button")
          .slice(1)
          .map((button) => button.getAttribute("aria-label")),
      ),
    ).toEqual([
      ["allow.example.com:443 허용하기"],
      ["ask.example.com:443 허용 요청"],
      [],
      [],
    ]);
  });

  test("요청의 상태를 결과 옆에 말하고, 그 뒤에 허용된 주소는 허용됨이다", async () => {
    const request = (state: "open" | "returned" | "cancelled") => ({
      id: crypto.randomUUID(),
      state,
      reason: null,
    });
    renderAt(
      PAGE,
      agentLog([
        denied("a.example.com", { request: request("open") }),
        denied("b.example.com", { request: request("returned") }),
        denied("c.example.com", { request: request("cancelled") }),
        denied("d.example.com", { request: request("open"), allowed: true }),
        denied("e.example.com"),
      ]),
    );
    expect(
      (await rows()).map(
        (row) =>
          within(row)
            .getAllByRole("cell")[1]
            ?.textContent?.split("허용한 주소가 아님")[1],
      ),
    ).toEqual([
      " · 요청함",
      " · 거절",
      " · 담당 팀이 바뀌어 취소됨",
      " · 허용됨",
      "",
    ]);
  });

  test("오너가 막은 주소는 요청할 수 없다고 한다", async () => {
    renderAt(
      PAGE,
      agentLog([
        denied("api.example.com", {
          reasons: ["blocked"],
          last_reason: "blocked",
          blocked: true,
        }),
      ]),
    );
    expect(facts(await opened("api.example.com"))["이유"]).toContain(
      "오너가 차단한 주소라 허용을 요청할 수 없습니다.",
    );
  });

  for (const [reason, says] of Object.entries(FIXED_BY))
    test(`허용해도 열리지 않는 까닭이면 대신 할 일을 말한다: ${reason}`, async () => {
      renderAt(
        PAGE,
        agentLog([
          denied("api.example.com", {
            // An earlier reason of the line's does not decide it.
            reasons: ["not_listed", reason as EgressDenialReason],
            last_reason: reason as EgressDenialReason,
          }),
        ]),
      );
      expect(facts(await opened("api.example.com"))["이유"]).toContain(says);
    });

  for (const [levels, says] of [
    [
      ["workspace"],
      '오너가 워크스페이스 비밀 값의 [변경]에서 "모든 요청"을 골라야 합니다.',
    ],
    [["agent"], "이 에이전트의 비밀 값을 삭제하고 다시 추가하세요."],
    [
      ["workspace", "agent"],
      "비밀 값 화면에서 이 값이 붙는 요청을 확인하세요.",
    ],
  ] as const)
    test(`비밀 값이 붙지 않는 요청은 값을 둔 곳(${levels.join(", ")})에서 할 일을 말한다`, async () => {
      renderAt(
        PAGE,
        agentLog([
          denied("api.example.com", {
            reasons: ["key_rules"],
            last_reason: "key_rules",
            secret_levels: [...levels],
          }),
        ]),
      );
      expect(facts(await opened("api.example.com"))["이유"]).toContain(says);
    });
});

async function askFor(address: string, note?: string) {
  const user = await setupUser();
  await user.click(
    await screen.findByRole("button", { name: `${address} 허용 요청` }),
  );
  const dialog = await screen.findByRole("dialog", {
    name: `${address} 허용을 요청할까요?`,
  });
  if (note !== undefined)
    await user.type(within(dialog).getByLabelText("메모 (선택)"), note);
  await user.click(within(dialog).getByRole("button", { name: "요청" }));
  return dialog;
}

const request = (state: "open" | "allowed") => ({
  id: crypto.randomUUID(),
  host: "api.example.com",
  port: 8443,
  state,
  agents: [
    {
      agent_id: AGENT_ID,
      requested_by: null,
      note: null,
      first_denied_on: "2026-12-08",
      last_denied_on: "2026-12-08",
      recorded_denied_turns: 1,
      requested_at: "2026-12-08T09:00:00.000Z",
    },
  ],
  created_at: "2026-12-08T09:00:00.000Z",
  decided_by: null,
  decided_at: state === "open" ? null : "2026-12-08T09:00:00.000Z",
  scope: state === "allowed" ? "agent" : null,
  reason: null,
  last_returned: null,
});

describe("막힌 주소의 허용을 요청하기", () => {
  test("주소와 port, 메모를 보내고, 다시 읽은 줄은 요청함이며 단추가 없다", async () => {
    let line = denied("api.example.com", { port: 8443, action: "request" });
    const { api } = renderAt(PAGE, {
      ...agentLog([]),
      [`GET ${LOG}`]: () => listed([line]),
      [`POST ${ASKS}`]: () => {
        const made = request("open");
        line = {
          ...line,
          action: null,
          request: { id: made.id, state: "open", reason: null },
        };
        return json(201, { outcome: "created", request: made });
      },
    });
    await askFor("api.example.com:8443", "  release notes ");
    expect(
      await screen.findByText("api.example.com:8443 허용을 요청했습니다."),
    ).toBeDefined();
    await waitFor(async () =>
      expect((await rows())[0]?.textContent).toContain("요청함"),
    );
    expect(
      screen.queryByRole("button", { name: "api.example.com:8443 허용 요청" }),
    ).toBeNull();
    expect(
      api.calls.filter((call) => call.method === "POST").map((c) => c.body),
    ).toEqual([{ host: "api.example.com", port: 8443, note: "release notes" }]);
  });

  test("이미 요청했거나 그새 열린 주소는 창을 닫고 그렇다고 하며, 열린 줄은 허용됨으로 바뀐다. 막힌 적이 없는 주소는 창을 두고 까닭을 말한다", async () => {
    let second = denied("b.example.com", { action: "request" });
    const answers = [
      () =>
        json(200, {
          outcome: "already_requested",
          request: request("open"),
        }),
      () => {
        second = { ...second, action: null, allowed: true };
        return apiError(409, "REVISION_CONFLICT", "allowed", false, {
          reason_code: "already_allowed",
        });
      },
      () =>
        apiError(400, "BAD_REQUEST", "no", false, {
          reason_code: "not_denied",
        }),
    ];
    renderAt(PAGE, {
      ...agentLog([]),
      [`GET ${LOG}`]: () =>
        listed([
          denied("a.example.com", { action: "request" }),
          second,
          denied("c.example.com", { action: "request" }),
        ]),
      [`POST ${ASKS}`]: () => (answers.shift() as () => Response)(),
    });
    await askFor("a.example.com:443");
    expect(
      await screen.findByText(
        "이미 요청함: 이 에이전트가 a.example.com:443 주소를 이미 요청했습니다. 결과를 함께 알립니다.",
      ),
    ).toBeDefined();
    const open = await askFor("b.example.com:443");
    expect(
      await screen.findByText(
        "이미 허용됨: 워크스페이스 전체나 이 에이전트에 b.example.com:443 주소가 이미 허용되어 있습니다.",
      ),
    ).toBeDefined();
    expect(open.isConnected).toBe(false);
    await waitFor(async () =>
      expect((await rows())[1]?.textContent).toContain("허용됨"),
    );
    expect(
      screen.queryByRole("button", { name: "b.example.com:443 허용 요청" }),
    ).toBeNull();
    const never = await askFor("c.example.com:443");
    expect((await refusalNote()).textContent).toBe(
      "이 주소가 막힌 기록이 없습니다. 에이전트가 다시 이 주소에 닿으려다 막히면 요청할 수 있습니다.",
    );
    expect(never.isConnected).toBe(true);
  });
});

async function allow(address: string, scope?: string) {
  const user = await setupUser();
  await user.click(
    await screen.findByRole("button", { name: `${address} 허용하기` }),
  );
  const dialog = await screen.findByRole("dialog", {
    name: `${address} 주소를 허용할까요?`,
  });
  if (scope !== undefined)
    await user.selectOptions(within(dialog).getByRole("combobox"), scope);
  await user.click(within(dialog).getByRole("button", { name: "허용" }));
  return dialog;
}

const posts = (api: {
  calls: { method: string; path: string; body: unknown }[];
}) =>
  api.calls
    .filter((call) => call.method === "POST")
    .map((call) => [call.path, call.body]);

const made = (host: string, agentId: string | null) => ({
  id: crypto.randomUUID(),
  agent_id: agentId,
  host,
  port: 443,
  network: "public",
  created_by: null,
  created_at: "2026-12-10T09:00:00.000Z",
});

describe("[보안] 막힌 주소를 그 자리에서 허용하기", () => {
  const READ_ONLY = ["GET", "HEAD", "OPTIONS"];
  const allowable = (over: Partial<EgressLogDenied> = {}) =>
    denied("docs.example.com", { action: "allow", ...over });

  test("열린 요청이 없으면 이 에이전트에만 주소를 더하고, 다시 읽은 줄은 허용됨이다", async () => {
    let line = allowable();
    const { api } = renderAt(PAGE, {
      ...agentLog([], me()),
      [`GET ${LOG}`]: () => listed([line]),
      [`POST ${DESTINATIONS}`]: () => {
        line = { ...line, action: null, allowed: true };
        return json(201, made("docs.example.com", AGENT_ID));
      },
    });
    await allow("docs.example.com:443");
    expect(
      await screen.findByText(/^docs\.example\.com:443 주소를 허용했습니다\./),
    ).toBeDefined();
    await waitFor(async () =>
      expect((await rows())[0]?.textContent).toContain("허용됨"),
    );
    expect(posts(api)).toEqual([
      [
        DESTINATIONS,
        {
          host: "docs.example.com",
          port: 443,
          agent_id: AGENT_ID,
          methods: READ_ONLY,
        },
      ],
    ]);
  });

  test("워크스페이스 전체로 고르면 에이전트를 적지 않고, 막힌 메서드가 미리 골라져 있다", async () => {
    const { api } = renderAt(PAGE, {
      ...agentLog([allowable({ methods: ["POST"] })], me()),
      [`POST ${DESTINATIONS}`]: () => json(201, made("docs.example.com", null)),
    });
    await allow("docs.example.com:443", "워크스페이스 전체");
    await screen.findByText(/허용했습니다/);
    expect(posts(api)).toEqual([
      [
        DESTINATIONS,
        { host: "docs.example.com", port: 443, methods: ["POST"] },
      ],
    ]);
  });

  for (const [state, path] of [
    ["open", "decision"],
    ["returned", "destination"],
  ] as const) {
    test(`${state} 요청이 있는 주소를 허용하면 ${path === "decision" ? "그 요청에 답한다" : "요청에 답하지 않고 주소를 더한다"}`, async () => {
      const id = crypto.randomUUID();
      const decision = `/v1/workspace/egress-allow-requests/${id}/decision`;
      const { api } = renderAt(PAGE, {
        ...agentLog(
          [allowable({ request: { id, state, reason: null } })],
          me(),
        ),
        [`POST ${decision}`]: () => json(200, request("allowed")),
        [`POST ${DESTINATIONS}`]: () =>
          json(201, made("docs.example.com", AGENT_ID)),
      });
      await allow("docs.example.com:443");
      await screen.findByText(/허용했습니다/);
      expect(posts(api)).toEqual([
        path === "decision"
          ? [
              decision,
              { decision: "allow", scope: "agent", methods: READ_ONLY },
            ]
          : [
              DESTINATIONS,
              {
                host: "docs.example.com",
                port: 443,
                agent_id: AGENT_ID,
                methods: READ_ONLY,
              },
            ],
      ]);
    });
  }

  test("사설 주소는 오너가 확인한 뒤에만 다시 보내고, 거절은 창에서 말한다", async () => {
    const answers = ["private_address_unacknowledged", "address_not_allowed"];
    const { api } = renderAt(PAGE, {
      ...agentLog([allowable()], me()),
      [`POST ${DESTINATIONS}`]: () =>
        apiError(400, "BAD_REQUEST", "no", false, {
          reason_code: answers.shift() as string,
        }),
    });
    await allow("docs.example.com:443");
    await (await setupUser()).click(
      await screen.findByRole("button", { name: "사설 주소 허용" }),
    );
    const refused = await screen.findByRole("alert");
    await waitFor(() => expect(refused.textContent).toBeTruthy());
    expect(
      posts(api).map(
        ([, body]) =>
          (body as { acknowledge_private?: true }).acknowledge_private,
      ),
    ).toEqual([undefined, true]);
  });
});

describe("워크스페이스 설정의 접속 기록", () => {
  const server = agentServer();
  const workspace = (items: readonly Line[], who = me()) => ({
    ...server.routes,
    "GET /v1/auth/me": () => json(200, who),
    [`GET ${DESTINATIONS}`]: () => json(200, { items: [] }),
    [`GET ${WORKSPACE_LOG}`]: () => listed(items),
  });

  test("줄마다 어느 에이전트인지 말하고, 에이전트를 고르면 그 에이전트의 줄만 묻는다", async () => {
    const { api } = renderAt(
      WORKSPACE_PAGE,
      workspace([
        reached("api.example.com"),
        denied("loose.example.com", { agent_id: null, agent_name: null }),
        denied("gone.example.com", { agent_name: null }),
      ]),
    );
    expect(
      within(await table())
        .getAllByRole("columnheader")
        .map((head) => head.textContent),
    ).toEqual(["주소", "에이전트", "결과", "전송량", "마지막 (UTC)", "할 일"]);
    const names = (await rows()).map(
      (row) =>
        within(row)
          .getAllByRole("cell")[1]
          ?.querySelector(".truncate:last-child")?.textContent,
    );
    expect(names).toEqual(["결제 담당", "에이전트 없는 세션", AGENT_ID]);
    const user = await setupUser();
    const chooser = screen.getByRole("combobox", { name: "에이전트" });
    await within(chooser).findByRole("option", {
      name: server.detail().agent.name,
    });
    await user.selectOptions(chooser, server.detail().agent.name);
    await waitFor(() =>
      expect(asked(api, WORKSPACE_LOG).at(-1)).toMatchObject({
        agent_id: AGENT_ID,
      }),
    );
  });

  test("[보안] 워크스페이스를 관리하지 않는 멤버는 탭도 없고 묻지도 않는다", async () => {
    const { api } = renderAt(
      WORKSPACE_PAGE,
      workspace([reached("api.example.com")], memberMe()),
    );
    expect(
      await screen.findByText("이 화면을 볼 권한이 없습니다"),
    ).toBeDefined();
    expect(screen.queryByRole("tab", { name: "접속 기록" })).toBeNull();
    expect(asked(api, WORKSPACE_LOG)).toEqual([]);
    cleanup();
  });
});
