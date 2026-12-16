import { describe, expect, test } from "bun:test";
import type { EgressDestination } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { AGENT_ID, agentServer } from "../test-support/fake-agents.ts";
import { apiError, json, me, USER_ID } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";
import {
  allowRequestRules,
  NEW_ENTRY_RULES,
  patternRefusal,
  rulesBody,
} from "./network-access-rules.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const PAGE = "/settings/workspace/network-access";
const LIST = "/v1/workspace/egress-destinations";
const DENIALS = "/v1/workspace/egress-denials";
const AT = "2026-12-01T09:00:00.000Z";

const INSPECTED =
  "이 주소는 Werft가 내용을 풀어 봅니다. Java와 JVM 도구(Maven, Gradle), 인증서를 고정한 도구는 이 주소에서 실패합니다. 그런 도구가 쓰는 주소는 메서드와 경로를 걸지 않은 항목으로 두세요.";
const GIT_FETCH =
  "git 받기가 막혔습니다. 전체 메서드로 바꾸거나 문서의 받기만 예를 쓰세요.";

/** A translate that answers the key and the values it was given. */
const ko = (key: string, vars: Record<string, string | number> = {}) =>
  `${key}${JSON.stringify(vars)}`;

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

const routes = (
  items: readonly EgressDestination[],
  denials: readonly unknown[] = [],
) => ({
  "GET /v1/auth/me": () => json(200, me()),
  [`GET ${LIST}`]: () => json(200, { items }),
  [`GET ${DENIALS}`]: () => json(200, { items: denials, next_cursor: null }),
  "GET /v1/workspace/egress-ca": () => json(200, { items: [], waiting: false }),
  "GET /v1/agents": () => json(200, { items: [], next_cursor: null }),
});

type Call = {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
};
const posts = (calls: readonly Call[]) =>
  calls
    .filter((call) => call.method === "POST" && call.path === LIST)
    .map((call) => call.body);

async function openAdvanced() {
  const user = await setupUser();
  await user.click(await screen.findByRole("button", { name: "주소 더하기" }));
  const dialog = await screen.findByRole("dialog", { name: "주소 더하기" });
  await user.type(within(dialog).getByLabelText("주소"), "git.example.com");
  await user.click(within(dialog).getByText("고급: 읽기 전용"));
  return { user, dialog };
}

describe("rulesBody", () => {
  test("새 항목과 막힌 메서드가 없는 허용 요청은 읽기 전용에서 시작한다", () => {
    expect(rulesBody(NEW_ENTRY_RULES)).toEqual({
      methods: ["GET", "HEAD", "OPTIONS"],
    });
    expect(rulesBody(allowRequestRules([{}, { denied_methods: [] }]))).toEqual({
      methods: ["GET", "HEAD", "OPTIONS"],
    });
  });

  test("허용 요청은 요청한 에이전트들의 막힌 메서드를 한 번씩, API의 차례로 미리 고르고, 일곱 밖의 메서드는 고르지 못한다", () => {
    expect(
      allowRequestRules([
        { denied_methods: ["POST", "PROPFIND"] },
        { denied_methods: ["DELETE", "POST"] },
      ]),
    ).toEqual({ choice: "custom", custom: ["POST", "DELETE"], patterns: "" });
    expect(allowRequestRules([{ denied_methods: ["PROPFIND"] }])).toEqual(
      NEW_ENTRY_RULES,
    );
  });

  test("전체 메서드에 경로가 없으면 칸을 하나도 싣지 않고, 경로가 있으면 경로만 싣는다", () => {
    expect(rulesBody({ choice: "all", custom: [], patterns: " \n" })).toEqual(
      {},
    );
    expect(
      rulesBody({ choice: "all", custom: [], patterns: " ^/a \n\n^/b" }),
    ).toEqual({ path_patterns: ["^/a", "^/b"] });
  });

  test("사용자 지정은 고른 메서드를 API의 차례로 싣고, 하나도 고르지 않으면 null이다", () => {
    expect(
      rulesBody({ choice: "custom", custom: ["POST", "GET"], patterns: "" }),
    ).toEqual({ methods: ["GET", "POST"] });
    expect(rulesBody({ choice: "custom", custom: [], patterns: "^/a" })).toBe(
      null,
    );
  });
});

describe("patternRefusal", () => {
  const t = ko as never;

  test("틀린 패턴은 몇 번째 패턴의 몇 번째 글자인지와 그 패턴을 1부터 센 수로 낸다", () => {
    expect(
      patternRefusal(
        t,
        {
          details: {
            reason_code: "path_pattern_invalid",
            index: 1,
            problem: "syntax",
            at: 4,
          },
        },
        ["^/a", "^/a(?=b)"],
      ),
    ).toBe(
      'networkAccess.error.pattern.syntax{"index":2,"at":5,"pattern":"^/a(?=b)"}',
    );
  });

  test("합계가 넘으면 센 바이트를 낸다", () => {
    expect(
      patternRefusal(
        t,
        { details: { reason_code: "path_patterns_too_long", bytes: 2001 } },
        [],
      ),
    ).toBe('networkAccess.error.path_patterns_too_long{"bytes":"2,001"}');
  });

  test("다른 거절과 모르는 problem은 null이다", () => {
    expect(
      patternRefusal(t, { details: { reason_code: "host_invalid" } }, []),
    ).toBe(null);
    expect(
      patternRefusal(
        t,
        {
          details: {
            reason_code: "path_pattern_invalid",
            index: 0,
            problem: "newer",
            at: 0,
          },
        },
        ["^/a"],
      ),
    ).toBe(null);
  });
});

describe("주소 더하기 창의 고급", () => {
  test("사용자 지정에서 메서드를 하나도 고르지 않으면 저장을 막고 그렇게 알린다", async () => {
    const { api } = renderAt(PAGE, routes([]));
    const { user, dialog } = await openAdvanced();
    await user.click(within(dialog).getByLabelText("사용자 지정"));
    await user.click(within(dialog).getByRole("button", { name: "더하기" }));
    expect(
      await within(dialog).findByText("메서드를 하나 이상 고르세요."),
    ).toBeDefined();
    expect(posts(api.calls)).toEqual([]);
  });

  test("사용자 지정 GET·POST와 받기만 경로를 그대로 싣는다", async () => {
    const { api } = renderAt(PAGE, {
      ...routes([]),
      [`POST ${LIST}`]: () => json(201, destination({})),
    });
    const { user, dialog } = await openAdvanced();
    await user.click(within(dialog).getByLabelText("사용자 지정"));
    await user.click(within(dialog).getByLabelText("POST"));
    await user.click(within(dialog).getByLabelText("GET"));
    // Typed, `[` would start a key name; pasted, it is text.
    await user.click(within(dialog).getByLabelText("경로 패턴(선택)"));
    await user.paste("^/[^/]+/[^/]+/(info/refs|git-upload-pack)$");
    expect(within(dialog).getByText(INSPECTED)).toBeDefined();
    await user.click(within(dialog).getByRole("button", { name: "더하기" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBe(null));
    expect(posts(api.calls)).toEqual([
      {
        host: "git.example.com",
        port: 443,
        methods: ["GET", "POST"],
        path_patterns: ["^/[^/]+/[^/]+/(info/refs|git-upload-pack)$"],
      },
    ]);
  });

  test("전체 메서드에 경로가 없으면 메서드도 경로도 싣지 않고, 풀어 본다는 안내도 없다", async () => {
    const { api } = renderAt(PAGE, {
      ...routes([]),
      [`POST ${LIST}`]: () => json(201, destination({})),
    });
    const { user, dialog } = await openAdvanced();
    expect(within(dialog).getByText(INSPECTED)).toBeDefined();
    await user.click(within(dialog).getByLabelText("전체 메서드"));
    expect(within(dialog).queryByText(INSPECTED)).toBe(null);
    await user.click(within(dialog).getByRole("button", { name: "더하기" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBe(null));
    expect(posts(api.calls)).toEqual([{ host: "git.example.com", port: 443 }]);
  });

  test("읽기 전용 설명이 git clone·fetch가 POST를 쓴다고 알린다", async () => {
    renderAt(PAGE, routes([]));
    const { dialog } = await openAdvanced();
    expect(
      within(dialog).getByText(
        "GET, HEAD, OPTIONS만 엽니다. git clone·fetch는 POST를 씁니다. 바꾸는 요청(POST 등)은 막지만, 주소와 헤더에 실어 내보내는 것까지 막지는 못합니다.",
      ),
    ).toBeDefined();
  });

  test("서버가 틀린 패턴이라고 답하면 몇 번째 패턴의 몇 번째 글자인지 창에 남는다", async () => {
    renderAt(PAGE, {
      ...routes([]),
      [`POST ${LIST}`]: () =>
        apiError(400, "BAD_REQUEST", "refused", false, {
          reason_code: "path_pattern_invalid",
          index: 0,
          problem: "syntax",
          at: 3,
        }),
    });
    const { user, dialog } = await openAdvanced();
    await user.type(
      within(dialog).getByLabelText("경로 패턴(선택)"),
      "^/a(?=b)",
    );
    await user.click(within(dialog).getByRole("button", { name: "더하기" }));
    expect(
      await within(dialog).findByText(
        "경로 패턴 1(^/a(?=b))의 4번째 글자를 읽을 수 없습니다. 앞뒤보기, 뒤참조, 게으른 반복, 이름 붙은 묶음은 받지 않습니다.",
      ),
    ).toBeDefined();
  });
});

describe("허용 주소 줄의 메서드와 경로", () => {
  test("좁힌 줄은 메서드·경로와 풀어 본다는 안내를 보이고, 칸이 없거나 전부 연 줄은 보이지 않는다", async () => {
    renderAt(
      PAGE,
      routes([
        destination({
          host: "a.example.com",
          methods: ["HEAD", "GET", "OPTIONS"],
        }),
        destination({
          host: "b.example.com",
          methods: null,
          path_patterns: ["^/v1/"],
        }),
        destination({ host: "c.example.com", methods: ["GET", "POST"] }),
        destination({
          host: "d.example.com",
          methods: null,
          path_patterns: [],
        }),
        destination({ host: "e.example.com" }),
      ]),
    );
    const rows = within(
      await screen.findByRole("list", { name: "허용 주소" }),
    ).getAllByRole("listitem");
    expect(rows[0]?.textContent).toContain("읽기 전용(GET, HEAD, OPTIONS)");
    expect(rows[1]?.textContent).toContain("전체 메서드 · 경로 ^/v1/");
    expect(rows[2]?.textContent).toContain("메서드 GET, POST");
    for (const row of rows.slice(0, 3))
      expect(row.textContent).toContain(INSPECTED);
    for (const row of rows.slice(3)) {
      expect(row.textContent).not.toContain(INSPECTED);
      expect(row.textContent).not.toContain("메서드");
    }
  });
});

describe("막힌 주소의 까닭, 메서드, git 받기 안내", () => {
  const line = (host: string, more: Record<string, unknown>) => ({
    agent_id: null,
    host,
    port: 443,
    first_denied_at: AT,
    last_denied_at: AT,
    denied_turns: 1,
    ...more,
  });

  test("까닭 여덟 가운데 websocket까지 문구로, 메서드와 git 받기 안내를 문서 링크와 함께 보인다", async () => {
    renderAt(
      PAGE,
      routes(
        [],
        [
          line("git.example.com", {
            reasons: ["method", "websocket"],
            methods: ["POST"],
            hints: ["git_fetch"],
          }),
        ],
      ),
    );
    const user = await setupUser();
    await user.click(await screen.findByRole("tab", { name: "막힌 주소" }));
    const rows = await screen.findByRole("list", { name: "막힌 주소" });
    expect(rows.textContent).toContain(
      "까닭: 허용한 메서드가 아님, websocket 같은 연결 바꾸기(풀어 보는 주소에서는 받지 않음)",
    );
    expect(rows.textContent).toContain("막힌 메서드: POST");
    expect(rows.textContent).toContain(GIT_FETCH);
    expect(
      within(rows)
        .getByRole("link", { name: /받기만 예 보기/ })
        .getAttribute("href"),
    ).toBe(
      "https://jeongjaesoon.github.io/werft/ko/agents/network-access/#git-fetch-only",
    );
  });

  test("칸이 없는 옛 api의 줄에는 까닭도 안내도 없고, 모르는 까닭은 받은 그대로, 모르는 안내는 버린다", async () => {
    renderAt(
      PAGE,
      routes(
        [],
        [
          line("old.example.com", {}),
          line("new.example.com", {
            reasons: ["later_reason"],
            hints: ["later"],
          }),
        ],
      ),
      "ko",
      // A newer server's values break the contract; production only warns.
      "warn",
    );
    const user = await setupUser();
    await user.click(await screen.findByRole("tab", { name: "막힌 주소" }));
    const rows = within(
      await screen.findByRole("list", { name: "막힌 주소" }),
    ).getAllByRole("listitem");
    expect(rows[0]?.textContent).not.toContain("까닭");
    expect(rows[0]?.textContent).not.toContain("git 받기");
    expect(rows[1]?.textContent).toContain("까닭: later_reason");
    expect(rows[1]?.textContent).not.toContain("git 받기");
  });

  test("에이전트 접근 탭의 막힌 주소도 같은 안내를 보인다", async () => {
    renderAt(`/agents/${AGENT_ID}?tab=access`, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET /v1/agents/${AGENT_ID}/egress-destinations`]: () =>
        json(200, {
          items: [destination({ agent_id: AGENT_ID, methods: ["GET"] })],
        }),
      [`GET /v1/agents/${AGENT_ID}/egress-denials`]: () =>
        json(200, {
          items: [
            {
              ...line("git.example.com", {
                reasons: ["method"],
                methods: ["POST"],
                hints: ["git_fetch"],
              }),
              agent_id: AGENT_ID,
            },
          ],
          next_cursor: null,
        }),
    });
    const refused = await screen.findByRole("list", { name: "막힌 주소" });
    await waitFor(() => expect(refused.textContent).toContain(GIT_FETCH));
    expect(refused.textContent).toContain("막힌 메서드: POST");
    const allowed = await screen.findByRole("list", { name: "허용 주소" });
    expect(allowed.textContent).toContain("메서드 GET");
  });
});
