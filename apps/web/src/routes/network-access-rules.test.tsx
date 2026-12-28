import { describe, expect, test } from "bun:test";
import type { EgressDestination, EgressEntryMethod } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { AGENT_ID, agentServer } from "../test-support/fake-agents.ts";
import { apiError, json, me, USER_ID } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";
import {
  allowRequestRules,
  isIpHost,
  NEW_ENTRY_RULES,
  narrowsNothing,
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
  'git 받기가 막혔습니다. "모든 요청"으로 바꾸거나 문서의 받기만 예를 쓰세요.';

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
  await user.click(await screen.findByRole("button", { name: "주소 추가" }));
  const dialog = await screen.findByRole("dialog", { name: "주소 추가" });
  await user.type(within(dialog).getByLabelText("주소"), "git.example.com");
  await user.click(within(dialog).getByText("고급: 읽기만"));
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

  test("허용 요청은 proxy가 읽은 그대로의 메서드를 대문자로 바꿔 고르고, 일곱 밖이거나 공백·ASCII 밖 글자가 든 메서드는 고르지 못한다", () => {
    expect(
      allowRequestRules([
        { denied_methods: ["post", "Delete", "propfind", "poſt", "patch "] },
        { denied_methods: ["fetch", "delete"] },
      ]),
    ).toEqual({ choice: "custom", custom: ["POST", "DELETE"], patterns: "" });
    expect(
      allowRequestRules([{ denied_methods: ["propfind", "optıons"] }]),
    ).toEqual(NEW_ENTRY_RULES);
  });

  test("[보안] 전체 메서드는 일곱 메서드를 모두 싣는다: 메서드를 빼면 API가 읽기 전용으로 연다", () => {
    const all: EgressEntryMethod[] = [
      "GET",
      "HEAD",
      "POST",
      "PUT",
      "PATCH",
      "DELETE",
      "OPTIONS",
    ];
    expect(rulesBody({ choice: "all", custom: [], patterns: " \n" })).toEqual({
      methods: all,
    });
    expect(
      rulesBody({ choice: "all", custom: [], patterns: " ^/a \n\n^/b" }),
    ).toEqual({ methods: all, path_patterns: ["^/a", "^/b"] });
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

describe("isIpHost", () => {
  test("IPv4와 IPv6(괄호 있든 없든)는 IP 주소이고, 이름과 모자란 숫자 줄은 아니다", () => {
    for (const host of ["10.0.0.5", "255.255.255.255", "::1", "[fe80::1]"])
      expect(isIpHost(host)).toBe(true);
    for (const host of [
      "",
      "git.example.com",
      "1.2.3",
      "256.1.1.1",
      "1.2.3.4.5",
      "abc",
      "a:b",
    ])
      expect(isIpHost(host)).toBe(false);
  });
});

const IP_WARNING = {
  ko: 'IP 주소는 메서드나 경로를 가려 볼 수 없어 이 주소의 HTTPS가 거절됩니다. Werft가 HTTPS를 읽으려면 주소 이름으로 인증서를 만들어야 하는데, IP 주소에는 만들 수 없습니다. "모든 요청"에 경로 없이 열어야 통과합니다.',
  en: 'An IP address cannot be narrowed by method or path, so its HTTPS is refused. To read HTTPS, Werft must make a certificate for the address\'s name, and none can be made for an IP address. Open it to "All requests" with no paths and it passes.',
  ja: "IP アドレスはメソッドやパスで絞って見られないため、このアドレスの HTTPS が拒否されます。Werft が HTTPS を読むにはアドレスの名前で証明書を作る必要がありますが、IP アドレスには作れません。「すべてのリクエスト」でパスなしにすると通ります。",
} as const;

const ADD_WORDS = {
  ko: {
    add: "주소 추가",
    host: "주소",
    advanced: "고급: 읽기만",
    readOnly: "읽기만",
    all: "모든 요청",
    custom: "사용자 지정",
  },
  en: {
    add: "Add address",
    host: "Address",
    advanced: "Advanced: Read only",
    readOnly: "Read only",
    all: "All requests",
    custom: "Custom",
  },
  ja: {
    add: "アドレスを追加",
    host: "アドレス",
    advanced: "詳細: 読み取りのみ",
    readOnly: "読み取りのみ",
    all: "すべてのリクエスト",
    custom: "カスタム",
  },
} as const;

describe("주소 추가 창의 IP 주소 읽기 전용 경고", () => {
  for (const locale of ["ko", "en", "ja"] as const) {
    test(`[${locale}] IP 주소 + 읽기 전용이면 고급을 닫은 채로 보이고, 이름이거나 전체 메서드면 안 보인다`, async () => {
      const words = ADD_WORDS[locale];
      const warning = IP_WARNING[locale];
      renderAt(PAGE, routes([]), locale);
      const user = await setupUser();
      await user.click(await screen.findByRole("button", { name: words.add }));
      const dialog = await screen.findByRole("dialog", { name: words.add });
      const host = within(dialog).getByLabelText(words.host);

      // Read-only is where a new entry starts, and advanced is closed.
      expect(within(dialog).queryByText(warning)).toBe(null);
      await user.type(host, "10.0.0.5");
      expect((dialog.querySelector("details") as HTMLDetailsElement).open).toBe(
        false,
      );
      expect(await within(dialog).findByText(warning)).toBeDefined();

      await user.clear(host);
      await user.type(host, "git.example.com");
      expect(within(dialog).queryByText(warning)).toBe(null);

      await user.clear(host);
      await user.type(host, "10.0.0.5");
      expect(await within(dialog).findByText(warning)).toBeDefined();
      await user.click(within(dialog).getByText(words.advanced));
      await user.click(within(dialog).getByLabelText(words.all));
      expect(within(dialog).queryByText(warning)).toBe(null);
      await user.click(within(dialog).getByLabelText(words.readOnly));
      expect(within(dialog).getByText(warning)).toBeDefined();
    });
  }

  test("사용자 지정 메서드이거나 경로 패턴이 있으면 IP 주소에 경고가 보이고, 전체 메서드에 경로가 없으면 IP 주소에도 이름에도 보이지 않는다", async () => {
    renderAt(PAGE, routes([]));
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "주소 추가" }));
    const dialog = await screen.findByRole("dialog", { name: "주소 추가" });
    const host = within(dialog).getByLabelText("주소");
    const shown = () => within(dialog).queryByText(IP_WARNING.ko) !== null;
    await user.type(host, "10.0.0.5");
    await user.click(within(dialog).getByText("고급: 읽기만"));

    await user.click(within(dialog).getByLabelText("모든 요청"));
    expect(shown()).toBe(false);

    await user.click(within(dialog).getByLabelText("사용자 지정"));
    expect(shown()).toBe(true);
    await user.click(within(dialog).getByLabelText("POST"));
    expect(shown()).toBe(true);

    await user.click(within(dialog).getByLabelText("모든 요청"));
    expect(shown()).toBe(false);
    await user.click(within(dialog).getByLabelText("경로 패턴(선택)"));
    await user.paste("^/api/");
    expect(shown()).toBe(true);

    await user.clear(host);
    await user.type(host, "git.example.com");
    expect(shown()).toBe(false);
  });

  test("IPv6 주소도 괄호 있든 없든 읽기 전용이면 보이고, 저장은 막지 않고 읽기 전용 그대로 보낸다", async () => {
    const { api } = renderAt(PAGE, {
      ...routes([]),
      [`POST ${LIST}`]: () => json(201, destination({})),
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "주소 추가" }));
    const dialog = await screen.findByRole("dialog", { name: "주소 추가" });
    // Typed, `[` would start a key name; pasted, it is text.
    await user.click(within(dialog).getByLabelText("주소"));
    await user.paste("[2001:db8::1]");
    expect(await within(dialog).findByText(IP_WARNING.ko)).toBeDefined();
    await user.click(within(dialog).getByRole("button", { name: "추가" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBe(null));
    expect(posts(api.calls)).toEqual([
      {
        host: "[2001:db8::1]",
        port: 443,
        methods: ["GET", "HEAD", "OPTIONS"],
      },
    ]);
  });
});

describe("주소 추가 창의 고급", () => {
  test("사용자 지정에서 메서드를 하나도 고르지 않으면 저장을 막고 그렇게 알린다", async () => {
    const { api } = renderAt(PAGE, routes([]));
    const { user, dialog } = await openAdvanced();
    await user.click(within(dialog).getByLabelText("사용자 지정"));
    await user.click(within(dialog).getByRole("button", { name: "추가" }));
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
    await user.click(within(dialog).getByRole("button", { name: "추가" }));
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

  test("[보안] 전체 메서드에 경로가 없으면 일곱 메서드를 모두 싣고 경로는 싣지 않으며, 풀어 본다는 안내도 없다", async () => {
    const { api } = renderAt(PAGE, {
      ...routes([]),
      [`POST ${LIST}`]: () => json(201, destination({})),
    });
    const { user, dialog } = await openAdvanced();
    expect(within(dialog).getByText(INSPECTED)).toBeDefined();
    await user.click(within(dialog).getByLabelText("모든 요청"));
    expect(within(dialog).queryByText(INSPECTED)).toBe(null);
    await user.click(within(dialog).getByRole("button", { name: "추가" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBe(null));
    expect(posts(api.calls)).toEqual([
      {
        host: "git.example.com",
        port: 443,
        methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      },
    ]);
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
    await user.click(within(dialog).getByRole("button", { name: "추가" }));
    expect(
      await within(dialog).findByText(
        "경로 패턴 1(^/a(?=b))의 4번째 글자를 읽을 수 없습니다. 앞뒤보기, 뒤참조, 게으른 반복, 이름 붙은 묶음은 받지 않습니다.",
      ),
    ).toBeDefined();
  });
});

describe("허용 주소 줄의 메서드와 경로", () => {
  const rowsOf = async (name: string) =>
    within(await screen.findByRole("table", { name }))
      .getAllByRole("row")
      .slice(1);
  const NOTE = /Werft가 HTTPS를 풀어 확인합니다. Java와 JVM 도구/;

  test("표 아래의 풀어 본다는 안내는 좁힌 줄이 있을 때만 보인다", async () => {
    renderAt(PAGE, routes([destination({ host: "e.example.com" })]));
    await rowsOf("허용 주소");
    expect(screen.queryByText(NOTE)).toBe(null);
  });

  test("줄마다 허용하는 요청이 보인다: 읽기만, 경로, 고른 메서드, 그리고 칸이 없거나 전부 연 줄은 모두", async () => {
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
        destination({ host: "f.example.com", methods: ["GET", "PUT", "POST"] }),
      ]),
    );
    expect(
      (await rowsOf("허용 주소")).map(
        (row) => within(row).getAllByRole("cell")[2]?.textContent,
      ),
    ).toEqual([
      "읽기만",
      "모두 · ^/v1/",
      "GET, POST",
      "모두",
      "모두",
      "GET, PUT, POST",
    ]);
    expect(screen.getByText(NOTE)).toBeDefined();
  });

  test("[보안] 같은 host:port에 그 줄의 에이전트 모두에게 전체를 연 줄이 있으면 좁힌 줄 아래에 좁히기가 적용되지 않는다고 알린다", async () => {
    const x = crypto.randomUUID();
    const y = crypto.randomUUID();
    const narrowed = (host: string, over: Partial<EgressDestination> = {}) =>
      destination({ host, methods: ["GET"], ...over });
    const open = (host: string, over: Partial<EgressDestination> = {}) =>
      destination({ host, methods: null, path_patterns: [], ...over });
    const c = [
      narrowed("c.example.com"),
      open("c.example.com", { agent_id: x }),
    ];
    const d = [
      narrowed("d.example.com"),
      open("d.example.com", { port: 8443 }),
    ];
    const items = [
      narrowed("a.example.com"),
      open("a.example.com"),
      narrowed("b.example.com", {
        agent_id: x,
        methods: null,
        path_patterns: ["^/v1/"],
      }),
      open("b.example.com"),
      ...c,
      ...d,
      narrowed("e.example.com", { agent_id: x }),
      open("e.example.com", { agent_id: y }),
      narrowed("f.example.com"),
      narrowed("f.example.com", { methods: ["POST"] }),
    ];
    renderAt(PAGE, routes(items));
    const rows = await rowsOf("허용 주소");
    const UNNARROWED =
      "같은 주소에 모든 요청을 경로 없이 허용하는 줄이 있어 이 줄의 좁히기가 적용되지 않습니다. 요청은 한 줄이라도 허용하면 지나갑니다.";
    expect(rows).toHaveLength(items.length);
    expect(
      rows.flatMap((row, n) =>
        row.textContent?.includes(UNNARROWED) ? [n] : [],
      ),
    ).toEqual([0, 2]);
    // One agent's list holds only rows for it, so any open row of the
    // address leaves its narrowed rows narrowing nothing.
    expect(c.map((row) => narrowsNothing(row, c, true))).toEqual([true, false]);
    expect(d.map((row) => narrowsNothing(row, d, true))).toEqual([
      false,
      false,
    ]);
  });
});

describe("막힌 주소의 까닭, 메서드, git 받기 안내", () => {
  const line = (host: string, more: Record<string, unknown>) => ({
    agent_id: null,
    host,
    port: 443,
    first_denied_on: AT.slice(0, 10),
    last_denied_on: AT.slice(0, 10),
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
    const rows = await screen.findByRole("table", { name: "막힌 주소" });
    expect(rows.textContent).toContain(
      "허용한 메서드가 아님, websocket 같은 연결 바꾸기(풀어 보는 주소에서는 받지 않음) (POST)",
    );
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
      await screen.findByRole("table", { name: "막힌 주소" }),
    ).getAllByRole("row");
    expect(
      rows
        .slice(1)
        .map((row) => within(row).getAllByRole("cell")[2]?.textContent),
    ).toEqual(["", "later_reason"]);
    for (const row of rows) expect(row.textContent).not.toContain("git 받기");
  });

  test("에이전트 연결 탭의 막힌 주소도 같은 안내를 보인다", async () => {
    renderAt(`/agents/${AGENT_ID}?tab=connect`, {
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
    const refused = await screen.findByRole("table", { name: "막힌 기록" });
    await waitFor(() => expect(refused.textContent).toContain(GIT_FETCH));
    expect(refused.textContent).toContain("막힌 메서드: POST");
    const allowed = await screen.findByRole("table", { name: "허용 주소" });
    expect(allowed.textContent).toContain("메서드 GET");
  });
});
