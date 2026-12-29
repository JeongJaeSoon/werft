import { describe, expect, test } from "bun:test";
import type { EgressDenialReason } from "@werft-ai/contracts";
import { refusalNote, setupUser } from "@werft-ai/ui/test-support/dom";
import { AGENT_ID, agentServer } from "../../test-support/fake-agents.ts";
import { apiError, json, me, memberMe } from "../../test-support/fake-api.ts";
import { AGENT_LIST, listed } from "../../test-support/fake-secrets.ts";
import { appHarness } from "../../test-support/render-app.tsx";

const { cleanup, renderAt, screen, waitFor, within } = await appHarness();

const ACCESS = `/agents/${AGENT_ID}?tab=connect`;
const ALLOWED = `/v1/agents/${AGENT_ID}/egress-destinations`;
const REFUSED = `/v1/agents/${AGENT_ID}/egress-denials`;
const AT = "2026-12-08T09:00:00.000Z";

const destination = (
  host: string,
  agentId: string | null,
  network: "public" | "private" = "public",
) => ({
  id: crypto.randomUUID(),
  agent_id: agentId,
  host,
  port: 443,
  network,
  created_by: null,
  created_at: AT,
});

const line = (host: string, port: number, turns: number) => ({
  agent_id: AGENT_ID,
  host,
  port,
  first_denied_at: AT,
  last_denied_at: "2026-12-09T09:00:00.000Z",
  denied_turns: turns,
});

const section = async (name: string) =>
  (await screen.findByRole("heading", { name })).closest(
    "section",
  ) as HTMLElement;

describe("an agent's allowed and refused addresses", () => {
  test("its manager reads both, read only: scope and private marks, turns per refused address, the next page on request", async () => {
    const { api } = renderAt(ACCESS, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${ALLOWED}`]: () =>
        json(200, {
          items: [
            destination("api.example.com", null),
            destination("fd00::15", AGENT_ID, "private"),
          ],
        }),
      [`GET ${REFUSED}`]: (request: Request) =>
        new URL(request.url).searchParams.get("cursor") === "next"
          ? json(200, {
              items: [line("old.example.com", 443, 1)],
              next_cursor: null,
            })
          : json(200, {
              items: [line("api.other.com", 8443, 3)],
              next_cursor: "next",
            }),
    });
    const allowed = await section("허용 주소");
    const rows = await within(allowed).findByRole("table", {
      name: "허용 주소",
    });
    expect(rows.textContent).toContain("api.example.com:443");
    expect(rows.textContent).toContain("워크스페이스 전체");
    expect(rows.textContent).toContain("[fd00::15]:443");
    expect(rows.textContent).toContain("이 에이전트만");
    expect(rows.textContent).toContain("사설 주소");
    expect(within(allowed).queryByRole("button")).toBeNull();

    const refused = await section("막힌 주소");
    const lines = await within(refused).findByRole("table", {
      name: "막힌 주소",
    });
    expect(lines.textContent).toContain("api.other.com:8443");
    expect(lines.textContent).toContain("턴 3개에서 막힘");
    expect(lines.textContent).not.toContain("old.example.com");
    const user = await setupUser();
    await user.click(within(refused).getByRole("button", { name: "더 보기" }));
    expect(await within(lines).findByText("old.example.com:443")).toBeDefined();
    expect(
      api.calls
        .filter((call) => call.path === REFUSED)
        .map((call) => call.search),
    ).toEqual(["", "?cursor=next"]);
  });

  test("each allowed address says the date it was last used and no time, a dash when no use is recorded", async () => {
    renderAt(ACCESS, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${ALLOWED}`]: () =>
        json(200, {
          items: [
            {
              ...destination("api.example.com", null),
              last_used_on: "2026-12-08",
            },
            { ...destination("docs.example.com", null), last_used_on: null },
          ],
        }),
      [`GET ${REFUSED}`]: () => json(200, { items: [], next_cursor: null }),
    });
    const table = await within(await section("허용 주소")).findByRole("table");
    const [head, used, never] = within(table).getAllByRole("row");
    const last = (
      row: HTMLElement | undefined,
      role: "cell" | "columnheader",
    ) =>
      within(row as HTMLElement)
        .getAllByRole(role)
        .at(-1)?.textContent;
    expect(last(head, "columnheader")).toBe("마지막 사용 (UTC)");
    expect(last(used, "cell")).toBe("12월 8일");
    expect(used?.textContent).toContain("마지막 사용 12월 8일 (UTC)");
    expect(used?.textContent).not.toContain("어느 줄로");
    expect(last(never, "cell")).toBe("—");
    expect(never?.textContent).not.toContain("마지막 사용");
  });

  test("rows that overlap, by one address or a wildcard over it, each say that the date is not the row's own", async () => {
    const row = (
      methods: string[],
      agentId: string | null,
      port = 443,
      host = "api.example.com",
    ) => ({
      ...destination(host, agentId),
      port,
      methods,
      last_used_on: "2026-12-08",
    });
    renderAt(ACCESS, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${ALLOWED}`]: () =>
        json(200, {
          items: [
            row(["GET"], null),
            row(["POST"], AGENT_ID),
            row(["POST"], AGENT_ID, 8443),
            {
              ...destination("api.example.com", AGENT_ID),
              port: 8443,
              kind: "block",
              network: null,
            },
            row(["GET"], AGENT_ID, 443, "x.example.org"),
            row(["POST"], null, 443, "*.example.org"),
            row(["POST"], null, 443, "*.example.net"),
          ],
        }),
      [`GET ${REFUSED}`]: () => json(200, { items: [], next_cursor: null }),
    });
    const table = await within(await section("허용 주소")).findByRole("table");
    expect(
      within(table)
        .getAllByRole("row")
        .slice(1)
        .map((one) =>
          one.textContent?.includes("어느 줄로 접속했는지는 남지 않습니다"),
        ),
    ).toEqual([true, true, false, false, true, true, false]);
  });

  test("[보안] a model host refused only because web search is off says why and offers no request to allow it", async () => {
    renderAt(ACCESS, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, memberMe()),
      [`GET ${ALLOWED}`]: () => json(200, { items: [] }),
      [`GET ${REFUSED}`]: () =>
        json(200, {
          items: [
            {
              ...line("litellm.example.com", 443, 1),
              reasons: ["web_search_off"],
            },
            line("api.other.com", 443, 1),
          ],
          next_cursor: null,
        }),
    });
    const refused = await section("막힌 주소");
    const lines = await within(refused).findByRole("table", {
      name: "막힌 주소",
    });
    const [model, other] = within(lines).getAllByRole("row").slice(1);
    expect(model?.textContent).toContain(
      "웹 검색이 꺼진 에이전트의 모델 요청에 웹 검색 도구가 들어 있었음",
    );
    expect(within(model as HTMLElement).queryByRole("button")).toBeNull();
    expect(
      within(other as HTMLElement).getByRole("button", {
        name: "api.other.com:443 허용 요청",
      }),
    ).toBeDefined();
  });

  test("[보안] a blocked address says so in place of the request button, and the allow row under the block stays with 'block wins'", async () => {
    renderAt(ACCESS, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${ALLOWED}`]: () =>
        json(200, {
          items: [
            {
              ...destination("api.other.com", null),
              kind: "block",
              network: null,
            },
            destination("api.other.com", AGENT_ID),
          ],
        }),
      [`GET ${REFUSED}`]: () =>
        json(200, {
          items: [{ ...line("api.other.com", 443, 1), reasons: ["blocked"] }],
          next_cursor: null,
        }),
    });
    const rows = within(
      await within(await section("허용 주소")).findByRole("table", {
        name: "허용 주소",
      }),
    )
      .getAllByRole("row")
      .slice(1);
    expect(within(rows[0] as HTMLElement).getByText("차단")).toBeDefined();
    expect(rows[1]?.textContent).toContain("차단이 앞섬");
    const refused = await section("막힌 주소");
    const lines = await within(refused).findByRole("table", {
      name: "막힌 주소",
    });
    expect(lines.textContent).toContain("오너가 차단한 주소");
    expect(lines.textContent).toContain(
      "오너가 차단한 주소라 허용을 요청할 수 없습니다.",
    );
    expect(within(lines).queryByRole("button")).toBeNull();
  });

  test("[보안] once the block is removed the request button comes back, though the line's history still says blocked", async () => {
    renderAt(ACCESS, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, memberMe()),
      [`GET ${ALLOWED}`]: () => json(200, { items: [] }),
      [`GET ${REFUSED}`]: () =>
        json(200, {
          items: [
            {
              ...line("api.other.com", 443, 2),
              reasons: ["blocked", "not_listed"],
            },
          ],
          next_cursor: null,
        }),
    });
    const refused = await section("막힌 주소");
    expect(
      await within(refused).findByRole("button", {
        name: "api.other.com:443 허용 요청",
      }),
    ).toBeDefined();
    expect(refused.textContent).not.toContain("허용을 요청할 수 없습니다");
  });

  test("nothing allowed or refused says so", async () => {
    renderAt(ACCESS, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${ALLOWED}`]: () => json(200, { items: [] }),
      [`GET ${REFUSED}`]: () => json(200, { items: [], next_cursor: null }),
    });
    expect(
      await screen.findByText("이 에이전트에 허용된 주소가 없습니다."),
    ).toBeDefined();
    expect(await screen.findByText("막힌 주소가 없습니다.")).toBeDefined();
  });

  test("[보안] a narrowed row covered by an open row of the same address says its narrowing does not apply, and a lone narrowed row does not", async () => {
    renderAt(ACCESS, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${ALLOWED}`]: () =>
        json(200, {
          items: [
            {
              ...destination("covered.example.com", null),
              methods: ["GET"],
            },
            {
              ...destination("covered.example.com", AGENT_ID),
              methods: null,
              path_patterns: [],
            },
            {
              ...destination("alone.example.com", null),
              methods: ["GET"],
            },
          ],
        }),
      [`GET ${REFUSED}`]: () => json(200, { items: [], next_cursor: null }),
    });
    const allowed = await section("허용 주소");
    const rows = within(
      await within(allowed).findByRole("table", { name: "허용 주소" }),
    )
      .getAllByRole("row")
      .slice(1);
    const UNNARROWED =
      "같은 주소에 모든 요청을 경로 없이 허용하는 줄이 있어 이 줄의 좁히기가 적용되지 않습니다. 요청은 한 줄이라도 허용하면 지나갑니다.";
    expect(
      rows.flatMap((row, n) =>
        row.textContent?.includes(UNNARROWED) ? [n] : [],
      ),
    ).toEqual([0]);
  });

  test("a member who does not manage the agent asks for none of them", async () => {
    const { api } = renderAt(ACCESS, {
      ...agentServer({ actions: [] }).routes,
      "GET /v1/auth/me": () => json(200, me(undefined, "member")),
      "GET /v1/my-teams": () => json(200, { items: [], next_cursor: null }),
    });
    await screen.findByRole("heading", { name: "MCP 서버" });
    expect(screen.queryByRole("heading", { name: "막힌 주소" })).toBeNull();
    expect(
      api.calls.filter(
        (call) =>
          call.path === ALLOWED || call.path === REFUSED || call.path === ASKED,
      ),
    ).toEqual([]);
  });
});

const ASKED = `/v1/agents/${AGENT_ID}/egress-allow-requests`;

const asked = (
  host: string,
  port: number,
  state: "open" | "allowed" | "returned" | "cancelled",
  reason: string | null = null,
) => ({
  id: crypto.randomUUID(),
  host,
  port,
  state,
  agents: [
    {
      agent_id: AGENT_ID,
      requested_by: null,
      note: null,
      first_denied_at: AT,
      last_denied_at: AT,
      recorded_denied_turns: 1,
      requested_at: AT,
    },
  ],
  created_at: AT,
  decided_by: null,
  decided_at: state === "open" ? null : AT,
  scope: state === "allowed" ? "workspace" : null,
  reason,
  last_returned: null,
});

const refusedRoutes = (
  requests: readonly ReturnType<typeof asked>[],
  post?: (request: Request) => Response | Promise<Response>,
) => ({
  ...agentServer().routes,
  // Manages the agent, not the workspace.
  "GET /v1/auth/me": () => json(200, memberMe()),
  [`GET ${ALLOWED}`]: () => json(200, { items: [] }),
  [`GET ${REFUSED}`]: () =>
    json(200, {
      items: [
        line("api.other.com", 8443, 3),
        line("docs.example.com", 443, 1),
        line("old.example.com", 443, 2),
      ],
      next_cursor: null,
    }),
  [`GET ${ASKED}`]: () => json(200, { items: requests, next_cursor: null }),
  ...(post === undefined ? {} : { [`POST ${ASKED}`]: post }),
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

/** Whether allowing the address ends a refusal of each reason, or its fix. */
const FIXED_BY = {
  not_listed: "allow",
  blocked: "allow",
  method: "allow",
  path: "allow",
  rule_error: "allow",
  not_connected: "allow",
  keyless: "allow",
  key_rules: "이 요청에는 비밀 값이 붙지 않아",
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
} as const satisfies Record<EgressDenialReason, string>;

describe("[보안] a refused line offers the button only where allowing the address ends its latest refusal", () => {
  const refusedFor = (over: object, secrets?: readonly unknown[]) => ({
    ...refusedRoutes([]),
    [`GET ${REFUSED}`]: () =>
      json(200, {
        items: [{ ...line("docs.example.com", 443, 1), ...over }],
        next_cursor: null,
      }),
    ...(secrets && {
      [`GET ${AGENT_LIST}`]: () => json(200, { connections: secrets }),
    }),
  });
  const only = async () => {
    const rows = await within(await section("막힌 주소")).findAllByRole("row");
    return rows[1] as HTMLElement;
  };
  const button = { name: "docs.example.com:443 허용 요청" };

  for (const [reason, by] of Object.entries(FIXED_BY))
    test(reason, async () => {
      // An earlier reason of the line's does not decide it.
      const earlier = by === "allow" ? "place" : "not_listed";
      renderAt(
        ACCESS,
        refusedFor({ reasons: [earlier, reason], last_reason: reason }),
      );
      const row = await only();
      if (by === "allow") {
        expect(await within(row).findByRole("button", button)).toBeDefined();
        return;
      }
      await waitForText(row, by);
      expect(within(row).queryByRole("button")).toBeNull();
    });

  const strict = { follows_allowed: false, methods: ["GET" as const] };
  for (const [what, secrets, says] of [
    [
      "the workspace's",
      [listed("A_KEY", "docs.example.com", { ...strict, level: "workspace" })],
      '오너가 워크스페이스 비밀 값의 [변경]에서 "모든 요청"을 골라야 합니다.',
    ],
    [
      "the agent's",
      [listed("A_KEY", "docs.example.com", strict)],
      "이 에이전트의 비밀 값을 삭제하고 다시 추가하세요.",
    ],
    [
      "one of each",
      [
        listed("A_KEY", "docs.example.com", strict),
        listed("B_KEY", "docs.example.com", { ...strict, level: "workspace" }),
      ],
      "비밀 값 화면에서 이 값이 붙는 요청을 확인하세요.",
    ],
  ] as const)
    test(`a request a secret is not to go with says what to do for ${what}, and once no secret is so limited, the button is back`, async () => {
      const over = { reasons: ["key_rules"], last_reason: "key_rules" };
      renderAt(ACCESS, refusedFor(over, secrets));
      const row = await only();
      await waitForText(row, says);
      expect(within(row).queryByRole("button")).toBeNull();
      cleanup();
      renderAt(ACCESS, refusedFor(over, [listed("A_KEY", "docs.example.com")]));
      expect(
        await within(await only()).findByRole("button", button),
      ).toBeDefined();
    });
});

describe("asking the workspace owners to allow a refused address", () => {
  test("each line shows where the agent's request stands; an open or allowed one has no button, a returned one shows why and can be asked again", async () => {
    renderAt(
      ACCESS,
      refusedRoutes([
        asked("api.other.com", 8443, "open"),
        {
          ...asked("docs.example.com", 443, "allowed"),
          decided_at: "2026-12-10T09:00:00.000Z",
        },
        asked("old.example.com", 443, "returned", "Use the mirror"),
      ]),
    );
    const refused = await section("막힌 주소");
    const rows = within(
      await within(refused).findByRole("table", { name: "막힌 주소" }),
    )
      .getAllByRole("row")
      .slice(1);
    await waitForText(rows[0], "요청함");
    expect(rows[1]?.textContent).toContain("허용됨");
    expect(rows[2]?.textContent).toContain("거절함");
    expect(rows[2]?.textContent).toContain("거절한 이유: Use the mirror");
    expect(
      within(refused)
        .getAllByRole("button", { name: /허용 요청$/ })
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["old.example.com:443 허용 요청"]);
  });

  test("an address refused again after its request was allowed can be asked for again", async () => {
    renderAt(
      ACCESS,
      refusedRoutes([asked("docs.example.com", 443, "allowed")]),
    );
    expect(
      await screen.findByRole("button", {
        name: "docs.example.com:443 허용 요청",
      }),
    ).toBeDefined();
  });

  test("a request cancelled with the change of team says so, and can be asked again", async () => {
    renderAt(
      ACCESS,
      refusedRoutes([asked("api.other.com", 8443, "cancelled")]),
    );
    const refused = await section("막힌 주소");
    const [row] = within(
      await within(refused).findByRole("table", { name: "막힌 주소" }),
    )
      .getAllByRole("row")
      .slice(1);
    await waitForText(row, "담당 팀이 바뀌어 취소됨");
    expect(
      within(refused).getByRole("button", {
        name: "api.other.com:8443 허용 요청",
      }),
    ).toBeDefined();
  });

  test("a line never asked for says so once every page of requests is read", async () => {
    const pages = [
      { items: [asked("api.other.com", 8443, "open")], next_cursor: "next" },
      { items: [asked("old.example.com", 443, "open")], next_cursor: null },
    ];
    renderAt(ACCESS, {
      ...refusedRoutes([]),
      [`GET ${ASKED}`]: (request: Request) =>
        json(
          200,
          pages[new URL(request.url).searchParams.has("cursor") ? 1 : 0],
        ),
    });
    const refused = await section("막힌 주소");
    const rows = within(
      await within(refused).findByRole("table", { name: "막힌 주소" }),
    )
      .getAllByRole("row")
      .slice(1);
    await waitForText(rows[1], "요청 없음");
    expect(rows[0]?.textContent).toContain("요청함");
    expect(rows[2]?.textContent).toContain("요청함");
    expect(
      rows.filter((row) => row.textContent?.includes("요청 없음")),
    ).toHaveLength(1);
  });

  test("a failed read of the requests claims no state, and asking still works", async () => {
    renderAt(ACCESS, {
      ...refusedRoutes([]),
      [`GET ${ASKED}`]: () => apiError(500, "INTERNAL_ERROR", "down"),
    });
    const refused = await section("막힌 주소");
    await within(refused).findByRole("button", {
      name: "docs.example.com:443 허용 요청",
    });
    expect(refused.textContent).not.toContain("요청 없음");
  });

  test("a state this console does not know shows as sent, and the screen stays up", async () => {
    // Production only warns on a value the contract does not list.
    renderAt(
      ACCESS,
      refusedRoutes([
        {
          ...asked("api.other.com", 8443, "open"),
          state: "withdrawn" as "open",
        },
      ]),
      "ko",
      "warn",
    );
    const refused = await section("막힌 주소");
    const rows = within(
      await within(refused).findByRole("table", { name: "막힌 주소" }),
    )
      .getAllByRole("row")
      .slice(1);
    await waitForText(rows[0], "withdrawn");
    expect(rows[1]?.textContent).toContain("docs.example.com:443");
  });

  test("the ask carries the line's host and port and the note; the line then reads as requested", async () => {
    let requests: ReturnType<typeof asked>[] = [];
    const { api } = renderAt(ACCESS, {
      ...refusedRoutes([], () => {
        requests = [asked("api.other.com", 8443, "open")];
        return json(201, { outcome: "created", request: requests[0] });
      }),
      // Every reread answers the requests as they stand.
      [`GET ${ASKED}`]: () => json(200, { items: requests, next_cursor: null }),
    });
    await askFor("api.other.com:8443", "  release notes ");
    expect(
      await screen.findByText("api.other.com:8443 허용을 요청했습니다."),
    ).toBeDefined();
    const refused = await section("막힌 주소");
    // In its column, and in the line that stands for it on a phone.
    expect(await within(refused).findAllByText("요청함")).toHaveLength(2);
    expect(
      within(refused).queryByRole("button", {
        name: "api.other.com:8443 허용 요청",
      }),
    ).toBeNull();
    expect(
      api.calls
        .filter((call) => call.method === "POST" && call.path === ASKED)
        .map((call) => call.body),
    ).toEqual([{ host: "api.other.com", port: 8443, note: "release notes" }]);
  });

  test("asking again what the agent already asked says so, and so does an address allowed meanwhile, whose line then reads as allowed; one never refused says why in the dialog", async () => {
    let allowed: ReturnType<typeof destination>[] = [];
    const answers = [
      () =>
        json(200, {
          outcome: "already_requested",
          request: asked("api.other.com", 8443, "open"),
        }),
      () => {
        allowed = [
          {
            ...destination("docs.example.com", null),
            created_at: "2026-12-10T09:00:00.000Z",
          },
        ];
        return apiError(409, "REVISION_CONFLICT", "allowed", false, {
          reason_code: "already_allowed",
        });
      },
      () =>
        apiError(400, "BAD_REQUEST", "no", false, {
          reason_code: "not_denied",
        }),
    ];
    let at = 0;
    renderAt(ACCESS, {
      ...refusedRoutes([], () => {
        const answer = answers[at] ?? answers[0];
        at += 1;
        return (answer as () => Response)();
      }),
      [`GET ${ALLOWED}`]: () => json(200, { items: allowed }),
    });
    await askFor("api.other.com:8443");
    expect(
      await screen.findByText(
        "이미 요청함: 이 에이전트가 api.other.com:8443 주소를 이미 요청했습니다.",
      ),
    ).toBeDefined();

    const known = await askFor("docs.example.com:443");
    expect(
      await screen.findByText(
        "이미 허용됨: 워크스페이스 전체나 이 에이전트에 docs.example.com:443 주소가 이미 허용되어 있습니다.",
      ),
    ).toBeDefined();
    expect(known.isConnected).toBe(false);
    const refused = await section("막힌 주소");
    // In its column, and in the line that stands for it on a phone.
    expect(await within(refused).findAllByText("허용됨")).toHaveLength(2);
    expect(
      within(refused).queryByRole("button", {
        name: "docs.example.com:443 허용 요청",
      }) === null,
    ).toBe(true);

    const never = await askFor("old.example.com:443");
    expect((await refusalNote()).textContent).toBe(
      "이 주소가 막힌 기록이 없습니다. 에이전트가 다시 이 주소에 닿으려다 막히면 요청할 수 있습니다.",
    );
    expect(never.isConnected).toBe(true);
  });
});

const DESTINATIONS = "/v1/workspace/egress-destinations";
const decision = (id: string) =>
  `/v1/workspace/egress-allow-requests/${id}/decision`;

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

describe("[보안] a workspace owner allowing a refused address on the agent's tab", () => {
  const READ_ONLY = ["GET", "HEAD", "OPTIONS"];

  test("only an owner of the workspace gets the button; the agent's own manager is still left to ask", async () => {
    for (const [who, allows, asks] of [
      [me(), 3, 0],
      [memberMe(), 0, 3],
    ] as const) {
      renderAt(ACCESS, {
        ...refusedRoutes([]),
        "GET /v1/auth/me": () => json(200, who),
      });
      const refused = await section("막힌 주소");
      await within(refused).findAllByRole("button", { name: /허용/ });
      expect(
        within(refused).queryAllByRole("button", { name: /허용하기$/ }),
      ).toHaveLength(allows);
      expect(
        within(refused).queryAllByRole("button", { name: /허용 요청$/ }),
      ).toHaveLength(asks);
      cleanup();
    }
  });

  test("with no request open the address is added for this agent alone, and the line then reads as allowed with no button", async () => {
    let rows: ReturnType<typeof destination>[] = [];
    const { api } = renderAt(ACCESS, {
      ...refusedRoutes([]),
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${ALLOWED}`]: () => json(200, { items: rows }),
      [`POST ${DESTINATIONS}`]: () => {
        const row = {
          ...destination("docs.example.com", AGENT_ID),
          created_at: "2026-12-10T09:00:00.000Z",
        };
        rows = [row];
        return json(201, row);
      },
    });
    await allow("docs.example.com:443");
    expect(
      await screen.findByText(/^docs\.example\.com:443 주소를 허용했습니다\./),
    ).toBeDefined();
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
    const refused = await section("막힌 주소");
    expect(await within(refused).findAllByText("허용됨")).toHaveLength(2);
    expect(
      within(refused)
        .getAllByRole("button", { name: /허용하기$/ })
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["api.other.com:8443 허용하기", "old.example.com:443 허용하기"]);
  });

  test("the whole workspace names no agent, and the methods refused are picked ahead", async () => {
    const { api } = renderAt(ACCESS, {
      ...refusedRoutes([]),
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${REFUSED}`]: () =>
        json(200, {
          items: [{ ...line("docs.example.com", 443, 1), methods: ["POST"] }],
          next_cursor: null,
        }),
      [`POST ${DESTINATIONS}`]: () =>
        json(201, destination("docs.example.com", null)),
    });
    await allow("docs.example.com:443", "워크스페이스 전체");
    await waitForText(document.body, "허용했습니다");
    expect(posts(api)).toEqual([
      [
        DESTINATIONS,
        { host: "docs.example.com", port: 443, methods: ["POST"] },
      ],
    ]);
  });

  test("the agent's open request is answered, not gone around", async () => {
    const open = asked("api.other.com", 8443, "open");
    const { api } = renderAt(ACCESS, {
      ...refusedRoutes([open]),
      "GET /v1/auth/me": () => json(200, me()),
      [`POST ${decision(open.id)}`]: () =>
        json(200, asked("api.other.com", 8443, "allowed")),
    });
    await screen.findAllByText("요청함");
    await allow("api.other.com:8443");
    await waitForText(document.body, "허용했습니다");
    expect(posts(api)).toEqual([
      [
        decision(open.id),
        { decision: "allow", scope: "agent", methods: READ_ONLY },
      ],
    ]);
  });

  test("a returned request is closed: allowing the address then adds it and answers no request", async () => {
    const { api } = renderAt(ACCESS, {
      ...refusedRoutes([asked("api.other.com", 8443, "returned")]),
      "GET /v1/auth/me": () => json(200, me()),
      [`POST ${DESTINATIONS}`]: () =>
        json(201, destination("api.other.com", AGENT_ID)),
    });
    await screen.findAllByText("거절함");
    await allow("api.other.com:8443");
    await waitForText(document.body, "허용했습니다");
    expect(posts(api)).toEqual([
      [
        DESTINATIONS,
        {
          host: "api.other.com",
          port: 8443,
          agent_id: AGENT_ID,
          methods: READ_ONLY,
        },
      ],
    ]);
  });

  test("a newer block, or a newer allow of another port, does not read as allowed", async () => {
    const created_at = "2026-12-10T09:00:00.000Z";
    renderAt(ACCESS, {
      ...refusedRoutes([]),
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${ALLOWED}`]: () =>
        json(200, {
          items: [
            {
              ...destination("docs.example.com", null),
              kind: "block",
              network: null,
              created_at,
            },
            { ...destination("api.other.com", AGENT_ID), created_at },
          ],
        }),
    });
    const refused = await section("막힌 주소");
    await within(refused).findByText(
      "오너가 차단한 주소라 허용을 요청할 수 없습니다.",
    );
    expect(within(refused).queryByText("허용됨")).toBeNull();
    expect(
      within(refused)
        .getAllByRole("button", { name: /허용하기$/ })
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["api.other.com:8443 허용하기", "old.example.com:443 허용하기"]);
  });

  test("an address refused again after it was allowed can be allowed again", async () => {
    renderAt(ACCESS, {
      ...refusedRoutes([asked("api.other.com", 8443, "allowed")]),
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${ALLOWED}`]: () =>
        json(200, { items: [destination("docs.example.com", null)] }),
    });
    const refused = await section("막힌 주소");
    await screen.findAllByText("허용됨");
    expect(
      await within(refused).findAllByRole("button", { name: /허용하기$/ }),
    ).toHaveLength(3);
  });

  test("a private address is sent again only once the owner confirms it, and a refusal is said in the dialog", async () => {
    const answers = [
      () =>
        apiError(400, "BAD_REQUEST", "private", false, {
          reason_code: "private_address_unacknowledged",
        }),
      () =>
        apiError(400, "BAD_REQUEST", "no", false, {
          reason_code: "address_not_allowed",
        }),
    ];
    const { api } = renderAt(ACCESS, {
      ...refusedRoutes([]),
      "GET /v1/auth/me": () => json(200, me()),
      [`POST ${DESTINATIONS}`]: () => (answers.shift() as () => Response)(),
    });
    await allow("docs.example.com:443");
    const user = await setupUser();
    await user.click(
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

async function waitForText(element: HTMLElement | undefined, text: string) {
  await screen.findAllByText(text, { exact: false });
  expect(element?.textContent).toContain(text);
}
