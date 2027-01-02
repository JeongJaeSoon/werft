import { describe, expect, test } from "bun:test";
import {
  AUTHORIZATION_REASON_VALUES,
  type AuditEvent,
} from "@werft-ai/contracts";
import { formatTableDateTime } from "@werft-ai/ui";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { auditLogKo } from "../i18n/audit-log.ts";
import { atWidth } from "../test-support/at-width.ts";
import { agentServer } from "../test-support/fake-agents.ts";
import { json, me, USER_ID } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { cleanup, renderAt, screen, within, waitFor } = await appHarness();
const { continuesRequest } = await import("./audit-log-table.tsx");

const PAGE = "/audit-log";
const MEMBER_ID = crypto.randomUUID();
const AGENT_ID = crypto.randomUUID();
/** Who has the name of the member, and of the agent, above. */
const NAMESAKE_ID = crypto.randomUUID();
const TWIN_ID = crypto.randomUUID();

const row = (over: Partial<AuditEvent>): AuditEvent => ({
  kind: "decision",
  id: crypto.randomUUID(),
  at: "2026-11-20T06:51:25.123Z",
  request_id: null,
  actor: {
    principal_kind: "user",
    principal_id: USER_ID,
    user_id: USER_ID,
    agent_id: null,
  },
  action: "audit_log.read",
  target: { kind: "workspace", id: crypto.randomUUID(), name: "Acme" },
  outcome: "allow",
  reason_code: "ok",
  surface: "web",
  mcp: null,
  ...over,
});

const receipt = (over: Partial<AuditEvent>) =>
  row({
    kind: "receipt",
    outcome: "succeeded",
    reason_code: null,
    surface: null,
    ...over,
  });

const agentActor: AuditEvent["actor"] = {
  principal_kind: null,
  principal_id: null,
  user_id: null,
  agent_id: AGENT_ID,
};

async function show(
  rows: AuditEvent[],
  locale?: "ko" | "en" | "ja",
): Promise<HTMLElement> {
  renderAt(
    PAGE,
    {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/audit/actors": () =>
        json(200, {
          items: [
            { user_id: USER_ID, display_name: "Owner" },
            { user_id: MEMBER_ID, display_name: "Mina" },
            { user_id: NAMESAKE_ID, display_name: "Mina" },
          ],
        }),
      "GET /v1/agents": () =>
        json(200, {
          items: [AGENT_ID, TWIN_ID].map((id) => ({
            ...agentServer().detail().agent,
            id,
            name: "배포 지기",
          })),
          next_cursor: null,
        }),
      "GET /v1/audit/events": () =>
        json(200, {
          items: rows,
          next_cursor: null,
          retention_start: "2026-08-22T00:00:00.000Z",
        }),
    },
    locale,
  );
  return screen.findByRole("table");
}

/** The words of each row's cells, without what only a phone shows. */
const lines = (grid: HTMLElement): string[][] =>
  within(grid)
    .getAllByRole("row")
    .slice(1)
    .map((line) =>
      within(line)
        .getAllByRole("cell")
        .map((cell) => {
          const copy = cell.cloneNode(true) as HTMLElement;
          // Nor a person's letters, which stand for their photo.
          for (const extra of copy.querySelectorAll(
            "[data-slot=table-summary], [data-slot=phone-title], [data-slot=avatar]",
          ))
            extra.remove();
          return copy.textContent ?? "";
        }),
    );

/** The labelled values the panel shows. */
function facts(panel: HTMLElement): Record<string, string> {
  return Object.fromEntries(
    [...panel.querySelectorAll("dt")].map((label) => [
      label.textContent ?? "",
      label.nextElementSibling?.textContent ?? "",
    ]),
  );
}
/** What the row at that place opens, the head being the first. */
async function opened(at = 1): Promise<Record<string, string>> {
  const line = within(screen.getByRole("table")).getAllByRole("row")[at];
  await (await setupUser()).click(
    within(line as HTMLElement).getByRole("button"),
  );
  return facts(await page());
}
/** What stands in the list's place. */
const page = () =>
  waitFor(() => {
    const held = document.querySelector("[data-slot=detail-panel-page]");
    if (!held) throw new Error("nothing is open");
    return held as HTMLElement;
  });

describe("감사 기록의 표", () => {
  test("다섯 열이고, 동작은 읽는 글로 대상은 이름으로 보이며 코드와 번호는 줄에 없다", async () => {
    const session = crypto.randomUUID();
    const grid = await show([
      row({
        action: "session.audit_read",
        target: { kind: "session", id: session, name: "결제 웹훅 고치기" },
      }),
      receipt({
        action: "call_mcp",
        outcome: "accepted",
        request_id: "req-0123456789",
        target: { kind: "session", id: session, name: "결제 웹훅 고치기" },
        mcp: { server: "linear", tool: "create_issue" },
      }),
    ]);
    expect(
      within(grid)
        .getAllByRole("columnheader")
        .map((head) => head.textContent),
    ).toEqual(["시각", "실행자", "동작", "대상", "결과"]);
    await waitFor(() => expect(lines(grid)[0]?.[1]).toBe("Owner"));
    const [read, call] = lines(grid);
    expect(read?.slice(1)).toEqual([
      "Owner",
      "공유 밖 세션의 감사 보기",
      "결제 웹훅 고치기",
      "허용",
    ]);
    expect(call?.slice(3)).toEqual(["결제 웹훅 고치기", "접수"]);
    for (const hidden of [
      session.slice(0, 8),
      "session.audit_read",
      "call_mcp",
      "create_issue",
      "req-0123",
    ])
      expect(grid.textContent, hidden).not.toContain(hidden);
    // On a phone the action titles the row, and one line has the hidden cells.
    expect(grid.querySelector("[data-slot=phone-title]")?.textContent).toBe(
      "공유 밖 세션의 감사 보기",
    );
    expect(
      grid.querySelector("[data-slot=table-summary]")?.textContent,
    ).toEndWith("Owner · 결제 웹훅 고치기");
  });

  test("원격 MCP 호출의 둘째 줄에는 어느 서비스였는지 나온다", async () => {
    const grid = await show([
      receipt({
        action: "call_mcp",
        target: { kind: "session", id: crypto.randomUUID(), name: "주간 보고" },
        mcp: { server: "linear", tool: "create_issue" },
      }),
    ]);
    expect(lines(grid)[0]?.[2]).toBe("원격 MCP 호출linear");
    expect(
      grid.querySelector("[data-slot=table-summary]")?.textContent,
    ).toEndWith("linear · 주간 보고");
  });

  test.each([
    ["connect", "workspace", "워크스페이스 MCP 서버 연결"],
    ["connect", "agent", "에이전트의 MCP 서버 연결"],
    ["connect", "user", "개인 MCP 서버 연결"],
    ["disconnect", "workspace", "워크스페이스 MCP 서버 연결 끊기"],
    ["disconnect", "agent", "에이전트의 MCP 서버 연결 끊기"],
    ["disconnect", "user", "개인 MCP 서버 연결 끊기"],
    // A server from before the field.
    ["disconnect", undefined, "워크스페이스 MCP 서버 연결 끊기"],
  ] as const)(
    "%s, 누구의 연결인지(%s)가 이름에 있다",
    async (did, layer, said) => {
      const grid = await show([
        receipt({
          action: `${did}_workspace_mcp_server`,
          ...(layer && { connection_layer: layer }),
        }),
      ]);
      expect(lines(grid)[0]?.[2]).toBe(said);
    },
  );

  test("사람에게만 얼굴이 있고, 루틴이 한 일에는 없다", async () => {
    const person = { ...agentActor, user_id: MEMBER_ID };
    const grid = await show([
      receipt({ actor: person }),
      receipt({
        actor: person,
        routine: { id: crypto.randomUUID(), name: "주간 보고" },
      }),
      receipt({ actor: agentActor }),
    ]);
    await waitFor(() =>
      expect(
        within(grid)
          .getAllByRole("row")
          .slice(1)
          .map(
            (line) =>
              within(line)
                .getAllByRole("cell")[1]
                ?.querySelectorAll("[data-slot=avatar]").length,
          ),
      ).toEqual([1, 0, 0]),
    );
  });

  test.each([
    ["ko", "에이전트 (이름 표시 안 함)", "API 키"],
    ["en", "Agent (name not shown)", "API key"],
    ["ja", "エージェント（名前は非表示）", "API キー"],
  ] as const)(
    "이름 없는 대상은 까닭을 가리지 않는 한 가지 글이고, 이름이 없는 종류는 종류만 보인다 (%s)",
    async (locale, unnamed, key) => {
      const grid = await show(
        [
          { kind: "agent", id: AGENT_ID, name: null },
          // An API older than the names.
          { kind: "agent", id: AGENT_ID },
          { kind: "api_key", id: crypto.randomUUID(), name: null },
          { kind: "skill", id: "release-notes", name: null },
          // Each another action, so that no two are one line.
        ].map((target, at) => receipt({ action: `action_${at}`, target })),
        locale,
      );
      expect(lines(grid).map((cells) => cells[3])).toEqual([
        unnamed,
        unnamed,
        key,
        "release-notes",
      ]);
    },
  );

  test("이 화면이 모르는 동작, 결과, 대상도 줄을 무너뜨리지 않는다", async () => {
    const grid = await show([
      receipt({
        action: "operation_from_a_newer_replica",
        outcome: "constructor",
        target: { kind: "toString", id: null },
      }),
      row({ action: "constructor", outcome: "toString" }),
    ]);
    expect(lines(grid).map((cells) => cells.slice(2))).toEqual([
      ["operation_from_a_newer_replica", "다른 대상", "constructor"],
      ["constructor", "Acme", "toString"],
    ]);
    expect(within(grid).getByText("toString").getAttribute("data-status")).toBe(
      "idle",
    );
  });

  test("[보안] 차단한 주소의 추가와 삭제는 허용한 주소의 것과 다른 글이다", async () => {
    const grid = await show([
      receipt({ action: "allow_egress_destination", egress_block: true }),
      receipt({ action: "remove_egress_destination", egress_block: true }),
      receipt({ action: "allow_egress_destination" }),
    ]);
    const [added, removed, allowed] = lines(grid).map((cells) => cells[2]);
    expect([added, removed]).toEqual(["차단한 주소 추가", "차단한 주소 삭제"]);
    expect(allowed).not.toContain("차단");
    expect(allowed).not.toContain("_");
  });

  test("실행자 칸은 루틴의 일을 '루틴 이름, 에이전트 이름'으로, 나머지는 사람이나 에이전트로 보인다", async () => {
    const id = crypto.randomUUID();
    const person = { ...agentActor, user_id: MEMBER_ID };
    const nobody = { ...agentActor, agent_id: null };
    const grid = await show([
      receipt({ actor: agentActor, routine: { id, name: "주간 보고" } }),
      receipt({ actor: agentActor, routine: { id, name: null } }),
      receipt({ actor: agentActor }),
      receipt({ actor: person, routine: { id, name: "주간 보고" } }),
      receipt({ actor: person }),
      receipt({ actor: nobody }),
      receipt({
        actor: { ...nobody, principal_kind: "api_key", principal_id: id },
      }),
      receipt({ actor: { ...nobody, principal_kind: "api_key" } }),
      receipt({
        actor: { ...nobody, principal_kind: "user", principal_id: id },
      }),
      receipt({ actor: nobody, routine: { id: null, name: null } }),
    ]);
    await waitFor(() =>
      expect(lines(grid).map((cells) => cells[1])).toEqual([
        "주간 보고, 배포 지기",
        `routine ${id.slice(0, 8)}, 배포 지기`,
        "배포 지기",
        "주간 보고, 배포 지기",
        "Mina",
        "알 수 없음",
        auditLogKo["auditLog.actor.apiKey"].replace("{id}", id.slice(0, 8)),
        "알 수 없음",
        "알 수 없음",
        "루틴",
      ]),
    );
  });

  test.each([
    ["ko", "루틴", "볼 수 없는 에이전트"],
    ["en", "Routine", "An agent you cannot see"],
    ["ja", "ルーティン", "見られないエージェント"],
  ] as const)(
    "%s: 볼 수 없는 에이전트가 한 일은 그렇게만 말하고, 이어져도 접히지 않는다",
    async (locale, routine, unseen) => {
      const actor = {
        ...agentActor,
        agent_id: null,
        agent_hidden: true as const,
      };
      const grid = await show(
        [
          receipt({ actor }),
          receipt({ actor }),
          receipt({ actor, routine: { id: null, name: null } }),
        ],
        locale,
      );
      expect(lines(grid).map((cells) => cells[1])).toEqual([
        unseen,
        unseen,
        `${routine}, ${unseen}`,
      ]);
    },
  );

  test.each([
    ["ko", "공유 밖 세션의 감사 보기", "대화의 감사 보기"],
    [
      "en",
      "Audit view of sessions outside sharing",
      "Audit view of a conversation",
    ],
    ["ja", "共有範囲外のセッションの監査閲覧", "会話の監査閲覧"],
  ] as const)(
    "%s: 감사 보기로 읽은 것이 세션인지 대화인지 동작이 말한다",
    async (locale, session, conversation) => {
      const grid = await show(
        ["session", "conversation"].map((kind) =>
          row({
            action: "session.audit_read",
            target: { kind, id: crypto.randomUUID(), name: null },
            justification_category: "legal",
          }),
        ),
        locale,
      );
      expect(lines(grid).map((cells) => cells[2])).toEqual([
        session,
        conversation,
      ]);
    },
  );

  test.each([
    ["ko", "다시 확인한 같은 요청"],
    ["en", "Same request, checked again"],
    ["ja", "再確認した同じリクエスト"],
  ] as const)(
    "%s: 다시 확인한 같은 요청은 그렇게 말하고 앞의 줄과 접히지 않으며, 값이 없는 줄은 전과 같다",
    async (locale, said) => {
      const call = receipt({ action: "call_mcp", actor: agentActor });
      const grid = await show(
        [
          { ...call, id: crypto.randomUUID(), recheck_of: call.id },
          call,
          receipt({ action: "call_mcp", actor: agentActor }),
        ],
        locale,
      );
      const actions = lines(grid).map((cells) => cells[2] ?? "");
      expect(actions).toHaveLength(3);
      expect(actions[0]).toBe(`${actions[1]}${said}`);
      expect(actions[2]).toBe(actions[1] as string);
      expect((await opened())[said]).toBeString();
    },
  );
});

describe("이어진 같은 기록", () => {
  const read = (over: Partial<AuditEvent> = {}) =>
    row({
      action: "agent.read",
      target: { kind: "agent", id: AGENT_ID, name: "배포 지기" },
      ...over,
    });

  test("같은 말의 줄은 한 줄로 접혀 몇 번인지 말하고, 펴면 하나씩 고를 수 있다", () =>
    atWidth(1200, async () => {
      const change = {
        kind: "workspace",
        id: crypto.randomUUID(),
        name: "Acme",
      };
      const grid = await show([
        receipt({ action: "update_agent", target: change, request_id: "a" }),
        receipt({ action: "update_agent", target: change, request_id: "b" }),
        receipt({ action: "update_agent", target: change, outcome: "failed" }),
      ]);
      const before = lines(grid);
      expect(before).toHaveLength(2);
      expect(before[0]?.[2]).toEndWith(" · 2번");
      const user = await setupUser();
      const run = within(grid).getAllByRole("button")[0] as HTMLElement;
      expect(run.getAttribute("aria-expanded")).toBe("false");
      await user.click(run);
      expect(run.getAttribute("aria-expanded")).toBe("true");
      expect(lines(grid)).toHaveLength(4);
      await user.click(within(grid).getAllByRole("button")[2] as HTMLElement);
      expect(facts(await page())["요청 ID"]).toBe("b");
      await user.click(run);
      expect(lines(grid)).toHaveLength(2);
    }));

  test("여러 번 다시 확인한 요청은 한 줄로 접혀도 그렇다고 하고, 처음 줄과는 따로 선다", async () => {
    const call = receipt({
      action: "call_mcp",
      actor: agentActor,
      target: { kind: "session", id: crypto.randomUUID(), name: "주간 보고" },
    });
    const again = () => ({
      ...call,
      id: crypto.randomUUID(),
      recheck_of: call.id,
    });
    const grid = await show([again(), again(), call]);
    const [folded, first, ...rest] = lines(grid).map((cells) => cells[2] ?? "");
    expect(rest).toEqual([]);
    expect(folded).toBe(`${first} · 2번다시 확인한 같은 요청`);
    const [summary] = grid.querySelectorAll("[data-slot=table-summary]");
    expect(summary?.textContent).toEndWith("다시 확인한 같은 요청 · 주간 보고");
  });

  test("한 사람이 이어서 조회한 것은 대상이 달라도 한 줄이고, 한 시간 묶음의 수까지 더한다", async () => {
    const grid = await show([
      read(),
      row({
        action: "audit_log.read",
        counted: { count: 4, last_at: "2026-11-20T07:00:00.000Z" },
      }),
    ]);
    expect(lines(grid).map((line) => line.slice(2))).toEqual([
      ["조회 5건", "—", "허용"],
    ]);
  });

  test("거절, 다른 사람의 조회, 사유를 남긴 읽기는 접지 않는다", async () => {
    const other = {
      ...agentActor,
      principal_kind: "user" as const,
      user_id: MEMBER_ID,
      agent_id: null,
    };
    const grid = await show([
      read(),
      read({ outcome: "deny", reason_code: "role" }),
      read({ actor: other }),
      read({ justification: "a", justification_category: "legal_request" }),
      read({ justification: "b", justification_category: "legal_request" }),
    ]);
    expect(lines(grid)).toHaveLength(5);
  });

  const target = { kind: "workspace", id: crypto.randomUUID(), name: "Acme" };
  const person = (id: string, kind = "user"): AuditEvent["actor"] => ({
    principal_kind: kind as "user",
    principal_id: id,
    user_id: USER_ID,
    agent_id: null,
  });
  const nobody = { ...agentActor, agent_id: null };
  const made = (over: Partial<AuditEvent> = {}) =>
    receipt({ action: "set_workspace_permissions", target, ...over });

  test.each<[string, Partial<AuditEvent>, Partial<AuditEvent>]>([
    [
      "이름이 같은 두 사람",
      { actor: { ...person(MEMBER_ID), user_id: MEMBER_ID } },
      { actor: { ...person(NAMESAKE_ID), user_id: NAMESAKE_ID } },
    ],
    [
      "이름이 같은 두 에이전트",
      { actor: agentActor },
      { actor: { ...agentActor, agent_id: TWIN_ID } },
    ],
    [
      "웹과 API key로 한 한 사람",
      {},
      { actor: person(crypto.randomUUID(), "api_key") },
    ],
    ["누구인지 모르는 둘", { actor: nobody }, { actor: nobody }],
    [
      "이름 모르는 두 루틴",
      { actor: nobody, routine: { id: null, name: null } },
      { actor: nobody, routine: { id: null, name: null } },
    ],
  ])("%s의 기록은 조회도 변경도 접지 않는다", async (_, one, other) => {
    expect(lines(await show([read(one), read(other)]))).toHaveLength(2);
    cleanup();
    expect(lines(await show([made(one), made(other)]))).toHaveLength(2);
  });

  const nameless = { kind: "workspace", id: null, name: "Acme" };
  test.each<[string, Partial<AuditEvent>, Partial<AuditEvent>]>([
    ["거절", { outcome: "deny" }, { outcome: "deny" }],
    ["실패", { outcome: "failed" }, { outcome: "failed" }],
    [
      "사유를 남긴 일",
      { justification: "a", justification_category: "legal_request" },
      { justification: "a", justification_category: "legal_request" },
    ],
    ["번호 없는 대상", { target: nameless }, { target: nameless }],
    ["접속 경로가 다른 것", { surface: "web" }, { surface: "slack" }],
    ["이유가 다른 것", { reason_code: null }, { reason_code: "ok" }],
    [
      "MCP 도구가 다른 것",
      { mcp: { server: "linear", tool: "read" } },
      { mcp: { server: "linear", tool: "write" } },
    ],
    [
      "폐기한 키의 이유가 다른 것",
      { key_revocation: { name: "ci", reason: "a" } },
      { key_revocation: { name: "ci", reason: "b" } },
    ],
  ])("한 사람이 이어서 했어도 %s은 접지 않는다", async (_, one, other) => {
    expect(lines(await show([made(one), made(other)]))).toHaveLength(2);
  });

  const at = (time: string) => ({ at: `2026-11-${time}:00.000Z` });
  const when = async (rows: AuditEvent[], locale?: "ko" | "en" | "ja") => {
    const grid = await show(rows, locale);
    const [first] = lines(grid);
    // The button and a phone's line say the same span.
    const button = within(grid).getAllByRole("button")[0] as HTMLElement;
    expect(button.getAttribute("aria-label")).toStartWith(`${first?.[0]}, `);
    expect(
      grid.querySelector("[data-slot=table-summary]")?.textContent,
    ).toStartWith(first?.[0] ?? "");
    cleanup();
    return first?.[0];
  };
  const clock = (time: string, locale: "ko" | "en" | "ja" = "ko") =>
    formatTableDateTime(at(time).at, locale);

  test("접은 줄은 처음과 마지막 때를 보이고, 같은 날이면 날짜는 한 번만 적는다", async () => {
    for (const locale of ["ko", "en", "ja"] as const) {
      const from = clock("20T06:20", locale);
      const to = clock("20T06:51", locale);
      expect(
        await when([made(at("20T06:51")), made(at("20T06:20"))], locale),
      ).toBe(`${from}–${to.slice(-5)}`);
      // A run of reads, and one over more than a day.
      expect(
        await when([read(at("20T06:51")), read(at("17T06:20"))], locale),
      ).toBe(`${clock("17T06:20", locale)} – ${to}`);
    }
  });

  test("표에 보이는 때가 같으면 하나만 적고, 시간별 묶음은 마지막으로 읽은 때까지다", async () => {
    expect(
      await when([
        made({ at: "2026-11-20T06:51:40.000Z" }),
        made({ at: "2026-11-20T06:51:05.000Z" }),
      ]),
    ).toBe(clock("20T06:51"));
    expect(
      await when([
        read(at("20T06:30")),
        read({
          ...at("20T06:20"),
          counted: { count: 4, last_at: "2026-11-20T06:55:00.000Z" },
        }),
      ]),
    ).toBe(`${clock("20T06:20")}–${clock("20T06:55").slice(-5)}`);
  });
});

describe("Werft가 저절로 한 일", () => {
  const nobody = { ...agentActor, agent_id: null };

  test.each([
    ["revoked", "폐기함", "서비스가 토큰을 폐기했습니다."],
    ["same_account", "알리지 않음", "같은 계정을 다른 연결이 쓰고 있습니다."],
    ["no_way", "하지 못함", "서비스에 토큰을 폐기하는 길이 없습니다."],
    ["refused", "하지 못함", "서비스가 폐기를 거절했습니다."],
    ["gave_up", "하지 못함", "서비스에서 답을 받지 못했습니다."],
  ])(
    "토큰 폐기의 %s은 '%s'이고, 상세에 서버와 까닭이 있다",
    async (outcome, said, why) => {
      const grid = await show([
        receipt({
          action: "revoke_mcp_token",
          actor: nobody,
          automatic: true,
          token_revocation: { server: "linear", outcome },
        }),
      ]);
      expect(lines(grid)[0]?.[1]).toBe("Werft");
      expect(lines(grid)[0]?.[4]).toBe(said);
      expect(await opened()).toMatchObject({
        실행자: "Werft",
        결과: said,
        이유: why,
        "MCP 서버": "linear",
      });
    },
  );

  test("서버 이름이 없는 토큰 폐기는 상세에 서버 칸이 없다", async () => {
    await show([
      receipt({
        action: "revoke_mcp_token",
        actor: nobody,
        automatic: true,
        token_revocation: { server: null, outcome: "revoked" },
      }),
    ]);
    const shown = await opened();
    expect(shown).toMatchObject({ 실행자: "Werft", 결과: "폐기함" });
    expect(shown).not.toHaveProperty("MCP 서버");
  });

  const slack = { kind: "slack", name: null } as const;
  const okta = { kind: "login_provider", name: "Okta" } as const;
  const unnamed = { kind: "login_provider", name: null } as const;
  const OFF = "에서 계정이 비활성화되었습니다.";
  const ON = "에서 계정이 다시 활성화되었습니다.";
  test.each([
    ["disable_member", slack, "멤버 비활성화", "Slack", `Slack${OFF}`],
    ["disable_member", okta, "멤버 비활성화", "Okta", `Okta${OFF}`],
    [
      "disable_member",
      unnamed,
      "멤버 비활성화",
      "회사 로그인 서비스",
      `회사 로그인 서비스${OFF}`,
    ],
    ["block_member", okta, "멤버 로그인 막기", "Okta", `Okta${OFF}`],
    ["enable_member", okta, "멤버 재활성화", "Okta", `Okta${ON}`],
    [
      "unblock_member",
      slack,
      "멤버 로그인 막은 것 풀기",
      "Slack",
      `Slack${ON}`,
    ],
    [
      "disconnect_slack_system_app",
      slack,
      "Werft 알림 앱의 Slack 연결 해제",
      "Slack",
      "Slack",
    ],
  ] as const)(
    "%s의 줄과 상세는 Werft가 누구의 말로 했는지 보인다 (%j)",
    async (action, cause, said, note, why) => {
      const grid = await show([
        receipt({ action, actor: nobody, automatic: true, cause }),
      ]);
      expect(lines(grid)[0]?.slice(1, 3)).toEqual(["Werft", said + note]);
      expect(
        grid.querySelector("[data-slot=table-summary]")?.textContent,
      ).toContain(`Werft · ${note}`);
      expect(await opened()).toMatchObject({ 실행자: "Werft", 까닭: why });
    },
  );

  test.each([
    ["en", "Cause", "The account was deactivated in Okta."],
    ["ja", "理由", "Okta でアカウントが無効化されました。"],
  ] as const)("%s에도 까닭이 있다", async (locale, label, why) => {
    await show(
      [
        receipt({
          action: "disable_member",
          actor: nobody,
          automatic: true,
          cause: okta,
        }),
      ],
      locale,
    );
    expect((await opened())[label]).toBe(why);
  });

  test("사람이 비활성화한 줄에는 까닭 칸이 없다", async () => {
    const grid = await show([
      receipt({ action: "disable_member" }),
      receipt({ action: "disable_member", actor: nobody, automatic: true }),
    ]);
    expect(await opened()).not.toHaveProperty("까닭");
    expect(lines(grid)[1]?.[1]).toBe("Werft"); // No cause is known.
  });

  test("Git 동기화는 Werft가, 서버 명령은 서버 운영자가 한 일이고, 누가 했는지 모르는 기록은 알 수 없음이다", async () => {
    const grid = await show([
      receipt({ action: "register_extension", actor: nobody, automatic: true }),
      receipt({ action: "reset_password", actor: nobody, operator: true }),
      receipt({ action: "register_extension", actor: nobody }),
    ]);
    expect(lines(grid).map((line) => line[1])).toEqual([
      "Werft",
      "서버 운영자",
      "알 수 없음",
    ]);
  });
});

describe("감사 기록의 상세", () => {
  test("거절한 줄은 까닭, 접속 경로, 이벤트 이름을 보이고, 허용한 줄에는 까닭이 없다", async () => {
    const target = crypto.randomUUID();
    await show([
      row({
        action: "member.manage",
        outcome: "deny",
        reason_code: "role",
        surface: "slack",
        request_id: "req-1",
        target: { kind: "workspace", id: target, name: "Acme" },
      }),
    ]);
    const denied = await opened();
    expect(denied).toMatchObject({
      대상: "Acme",
      결과: "거절",
      "접속 경로": "Slack",
      "이벤트 이름": "member.manage",
      "대상 ID": `workspace ${target}`,
      "요청 ID": "req-1",
    });
    expect(denied["거절한 까닭"]).toBe("역할에 없는 권한role");
    cleanup();

    await show([row({})]);
    const allowed = await opened();
    expect(allowed).toMatchObject({ 결과: "허용", "접속 경로": "웹 콘솔" });
    expect(Object.keys(allowed)).not.toContain("거절한 까닭");
  });

  test("MCP 줄만 서버와 도구를 보인다", async () => {
    await show([
      receipt({
        action: "call_mcp",
        mcp: { server: "linear", tool: "create_issue" },
      }),
    ]);
    expect(await opened()).toMatchObject({
      "MCP 서버": "linear",
      도구: "create_issue",
    });
    cleanup();

    await show([row({})]);
    const other = Object.keys(await opened());
    expect(other).not.toContain("MCP 서버");
    expect(other).not.toContain("도구");
  });

  test("상한을 넘은 거절의 요약 줄은 이 뒤의 거절이 하나씩 남지 않았다고 말한다", async () => {
    await show([
      receipt({
        action: "call_mcp",
        outcome: "failed",
        reason_code: "more_refusals",
      }),
    ]);
    expect((await opened())["거절한 까닭"]).toContain(
      "하나씩 기록하지 않았습니다",
    );
  });

  test("실패한 명령의 줄은 오류 코드를 보이고, 오류 코드를 모르는 줄에는 그 칸이 없다", async () => {
    await show([
      receipt({
        action: "update_member",
        outcome: "failed",
        reason_code: "LAST_OWNER",
      }),
    ]);
    const failed = await opened();
    expect(failed["오류 코드"]).toBe("LAST_OWNER");
    expect(Object.keys(failed)).not.toContain("거절한 까닭");
    cleanup();

    await show([receipt({ action: "update_member", outcome: "failed" })]);
    expect(Object.keys(await opened())).not.toContain("오류 코드");
  });

  test("push의 결과를 사람이 정한 줄은 그렇게 말하고, 거절한 까닭으로 읽히지 않는다", async () => {
    await show([
      receipt({
        action: "push",
        outcome: "succeeded",
        reason_code: "said_by_person",
      }),
    ]);
    const said = await opened();
    expect(said["결과"]).toContain("사람이 GitHub에서 확인하고 고른");
    expect(Object.keys(said)).not.toContain("거절한 까닭");
  });

  test("남긴 사유는 종류와 번호와 글을 적은 그대로, 예전 줄은 글만 보인다", async () => {
    await show([
      row({
        justification: "<b>유출</b>\n확인",
        justification_category: "security_incident",
        justification_reference: "SEC-1",
      }),
    ]);
    expect(await opened()).toMatchObject({
      "사유 종류": "보안 사고",
      "사유 번호": "SEC-1",
      "남긴 사유": "<b>유출</b>\n확인",
    });
    cleanup();

    await show([row({ justification: "예전 사유" })]);
    const old = await opened();
    expect(old["남긴 사유"]).toBe("예전 사유");
    expect(Object.keys(old)).not.toContain("사유 종류");
    expect(Object.keys(old)).not.toContain("사유 번호");
    cleanup();

    await show([row({})]);
    expect(Object.keys(await opened())).not.toContain("남긴 사유");
  });

  test("다른 사람의 키를 폐기한 줄은 키 이름과 까닭을 보인다", async () => {
    const grid = await show([
      receipt({
        action: "revoke_api_key",
        target: { kind: "api_key", id: crypto.randomUUID(), name: null },
        key_revocation: { name: "배포 점검", reason: "저장소에 올라감" },
      }),
      // For who may not list that person's keys.
      receipt({
        action: "revoke_api_key",
        target: { kind: "api_key", id: null, name: null },
        key_revocation: { name: null, reason: null },
      }),
    ]);
    expect(lines(grid).map((cells) => cells[3])).toEqual([
      "배포 점검",
      auditLogKo["auditLog.target.api_key"],
    ]);
    expect((await opened())["키를 폐기한 까닭"]).toBe("저장소에 올라감");
    const withheld = await opened(2);
    expect(withheld["이벤트 이름"]).toBe("revoke_api_key");
    expect(Object.keys(withheld)).not.toContain("키를 폐기한 까닭");
  });

  test("워크스페이스 이름을 바꾼 줄은 목록과 상세에 앞뒤 이름을 보인다", async () => {
    const grid = await show([
      receipt({
        action: "rename_workspace",
        target: { kind: "workspace", id: crypto.randomUUID(), name: "지금" },
        renamed: { before: "옛 이름", after: "새 이름" },
      }),
    ]);
    expect(lines(grid)[0]?.[3]).toBe("옛 이름 → 새 이름");
    expect((await opened()).대상).toBe("옛 이름 → 새 이름");
  });

  test("받지 않은 패키지의 줄은 무엇을 왜 거절했는지 상세에 보이고, 알 수 없으면 그 칸이 없다", async () => {
    const action = "fetch_package";
    await show([
      receipt({
        action,
        package: {
          registry: "npm",
          name: "example-lib",
          version: "1.0.7",
          reason: "known_malware",
        },
      }),
      receipt({ action }),
    ]);
    expect(await opened()).toMatchObject({
      패키지: "example-lib@1.0.7",
      "거절한 까닭": "악성으로 알려진 패키지",
    });
    const withheld = Object.keys(await opened(2));
    expect(withheld).not.toContain("패키지");
    expect(withheld).not.toContain("거절한 까닭");
  });

  test("한 턴의 도구 내용을 읽은 줄은 어느 턴인지 상세에 보인다", async () => {
    await show([
      row({
        action: "session.audit_read",
        target: { kind: "session", id: crypto.randomUUID(), name: "배포 확인" },
        turn_id: 3,
      }),
    ]);
    expect((await opened()).대상).toBe("배포 확인턴 3의 도구 내용");
  });

  test("한 시간 묶음으로 센 읽기는 몇 번이었는지 보인다", async () => {
    await show([
      row({ counted: { count: 12, last_at: "2026-11-20T06:58:00.000Z" } }),
    ]);
    expect((await opened())["같은 읽기"]).toContain("12번");
  });

  const pair = () => [
    row({ request_id: "req-1", action: "member.manage" }),
    row({ request_id: "req-1", action: "workspace.manage" }),
  ];

  test("누른 줄의 상세가 목록 자리에 열리고, 위의 화면 이름이 목록으로 돌아간다", () =>
    atWidth(1200, async () => {
      await show(pair());
      expect(
        document.querySelector("[data-slot=detail-panel-page]") === null,
      ).toBe(true);
      expect(await opened(2)).toMatchObject({
        "이벤트 이름": "workspace.manage",
        "요청 ID": "req-1바로 위 기록과 같은 요청",
      });
      await (await setupUser()).click(
        within(await page()).getByRole("button", { name: "감사 기록" }),
      );
      await waitFor(() =>
        expect(
          document.querySelector("[data-slot=detail-panel-page]") === null,
        ).toBe(true),
      );
    }));

  test("좁으면 누른 줄의 상세가 창으로 열리고, 닫으면 초점이 그 줄로 돌아온다", () =>
    atWidth(400, async () => {
      const grid = await show(pair());
      const user = await setupUser();
      const second = within(grid).getAllByRole("row")[2] as HTMLElement;
      await user.click(within(second).getAllByRole("cell")[3] as HTMLElement);
      const sheet = await screen.findByRole("dialog", { name: "기록 상세" });
      expect(facts(sheet)["이벤트 이름"]).toBe("workspace.manage");
      await user.click(within(sheet).getByRole("button", { name: "닫기" }));
      await waitFor(() =>
        expect(screen.queryByRole("dialog") === null).toBe(true),
      );
      await waitFor(() =>
        expect(
          document.activeElement === within(second).getByRole("button"),
        ).toBe(true),
      );
    }));

  test("every reason the policy records has words", () => {
    expect(
      AUTHORIZATION_REASON_VALUES.filter(
        (code) => code !== "ok" && !(`auditLog.refusal.${code}` in auditLogKo),
      ),
    ).toEqual([]);
  });

  test("a row continues the request of the row above only with the same id", () => {
    const rows = [
      row({ request_id: "a" }),
      row({ request_id: "a" }),
      row({ request_id: null }),
      row({ request_id: null }),
    ];
    expect(rows.map((_, index) => continuesRequest(rows, index))).toEqual([
      false,
      true,
      false,
      false,
    ]);
  });
});
