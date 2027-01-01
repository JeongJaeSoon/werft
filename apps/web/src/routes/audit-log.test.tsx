import { describe, expect, spyOn, test } from "bun:test";
import {
  type AuditEvent,
  type AuditExportStatus,
  type AuthMeResponse,
  AUDIT_EXPORT_MEDIA_TYPE as CONTRACT_MEDIA_TYPE,
  INSTALLATION_CONFIG,
  INSTALLATION_CONFIG_KEYS,
} from "@werft-ai/contracts";
import { rowDetails, setupUser } from "@werft-ai/ui/test-support/dom";
import { auditLogEn, auditLogJa, auditLogKo } from "../i18n/audit-log.ts";
import { agentServer } from "../test-support/fake-agents.ts";
import {
  apiError,
  auditExport,
  coAdminMe,
  json,
  me,
  memberMe,
  USER_ID,
  WORKSPACE_ID,
} from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { cleanup, renderAt, screen, within, waitFor } = await appHarness();
const { AUDIT_EXPORT_MEDIA_TYPE, exportEnd, queryOf, readExport } =
  await import("./audit-log.tsx");

const PAGE = "/audit-log";
const API = "GET /v1/audit/events";
const RETENTION = "2026-08-22T00:00:00.000Z";
const MEMBER_ID = "0b1d0c7e-1f27-4a3e-8a8e-9c1b2d3e4f51";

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
  target: { kind: "workspace", id: "6d4c1f5e-4c39-4d7a-9a51-0f4f3c7a2b10" },
  outcome: "allow",
  reason_code: null,
  surface: "web",
  mcp: null,
  ...over,
});

const page = (items: AuditEvent[], next: string | null = null) =>
  json(200, { items, next_cursor: next, retention_start: RETENTION });

const actors = () =>
  json(200, {
    items: [
      { user_id: USER_ID, display_name: "Owner" },
      { user_id: MEMBER_ID, display_name: "Mina" },
    ],
  });

const AGENT_ID = crypto.randomUUID();
const OTHER_AGENT_ID = crypto.randomUUID();
const agents = () =>
  json(200, {
    items: [
      { ...agentServer().detail().agent, id: AGENT_ID, name: "배포 지기" },
      { ...agentServer().detail().agent, id: OTHER_AGENT_ID, name: "리뷰어" },
    ],
    next_cursor: null,
  });

const routes = (
  events: (request?: Request) => Response,
  role: "owner" | "member" = "owner",
) => ({
  "GET /v1/auth/me": () => json(200, me(undefined, role)),
  "GET /v1/audit/actors": actors,
  "GET /v1/agents": agents,
  [API]: events,
});

/** Lists `rows`, and answers an export with no row. */
const listsAndExports = (request?: Request) =>
  request?.headers.get("accept") === CONTRACT_MEDIA_TYPE
    ? new Response(`{"kind":"end","rows":0}\n`, {
        headers: { "content-type": CONTRACT_MEDIA_TYPE },
      })
    : page([row({})]);

const table = () => screen.findByRole("table", { name: "감사 기록" });
const filter = (name: string) =>
  screen.getByRole("combobox", { name }) as HTMLSelectElement;
const chosen = (name: string) => filter(name).selectedOptions[0]?.textContent;

type Api = ReturnType<typeof renderAt>["api"];
const reads = (api: Api) =>
  api.calls
    .filter((call) => call.path === "/v1/audit/events")
    .map((call) => ({
      accept: call.headers.get("accept"),
      query: new URLSearchParams(call.search),
    }));
const lastRead = (api: Api) =>
  reads(api).at(-1)?.query ?? new URLSearchParams();

describe("설정 › 감사 기록", () => {
  test("only the primary owner gets the way to the audit view", async () => {
    renderAt(
      PAGE,
      routes(() => page([row({})])),
    );
    await table();
    expect(screen.queryByRole("link", { name: "감사 보기" })).toBeNull();
    cleanup();

    const owner = me();
    renderAt(PAGE, {
      ...routes(() => page([row({})])),
      "GET /v1/auth/me": () =>
        json(200, { ...owner, user: { ...owner.user, primary_owner: true } }),
    });
    expect(
      (await screen.findByRole("link", { name: "감사 보기" })).getAttribute(
        "href",
      ),
    ).toContain("/audit-log/view");
  });

  test("the reason-kind filter in the address is sent to the list", async () => {
    const { api } = renderAt(
      `${PAGE}?justification_category=legal_request`,
      routes(() => page([row({})])),
    );
    await table();
    expect(reads(api)[0]?.query.get("justification_category")).toBe(
      "legal_request",
    );
  });

  test("맞는 기록이 없으면 빈 상태이고, 거르기를 지우면 처음 조건으로 다시 읽는다", async () => {
    const { api } = renderAt(
      `${PAGE}?kind=receipt&period=week`,
      routes(() => page([])),
    );
    await screen.findByText("이 조건에 맞는 기록이 없습니다.");
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "거르기 지우기" }));
    await waitFor(() => expect(lastRead(api).toString()).toBe("limit=50"));
    await screen.findByText("이 조건에 맞는 기록이 없습니다.");
    expect(document.activeElement === filter("기간")).toBe(true);
    expect(
      screen.queryByRole("button", { name: "거르기 지우기" }) === null,
    ).toBe(true);
  });

  test("수는 거르기와 같은 조건으로 읽어 쪽 옆에 적고, 1,000에서 멈춘 수는 1,000개 넘음이다", async () => {
    const many = Array.from({ length: 50 }, () => row({}));
    for (const [total, said] of [
      [{ count: 242, more: false }, "242개 가운데 1–10"],
      [{ count: 1_000, more: true }, "1,000개 넘음 · 1–10"],
      [undefined, "1–10"],
    ] as const) {
      const { api } = renderAt(`${PAGE}?kind=receipt`, {
        ...routes(() => page(many, "next-1")),
        "GET /v1/audit/events/counts": () =>
          total
            ? json(200, {
                counts: { decision: { count: 0, more: false }, receipt: total },
                total,
              })
            : apiError(503, "BACKEND_UNAVAILABLE", "down"),
      });
      expect(await screen.findByText(said)).toBeDefined();
      expect(
        api.calls.find((call) => call.path === "/v1/audit/events/counts")
          ?.search,
      ).toBe("?kind=receipt");
      cleanup();
    }
  });

  test("처음에는 거름 없이 보존 기간 전체를 읽고, 다섯 거르기 옆에 건수가 없다", async () => {
    const { api } = renderAt(
      PAGE,
      routes(() => page([row({})])),
    );
    await table();
    expect(reads(api).map((read) => read.query.toString())).toEqual([
      "limit=50",
    ]);
    await waitFor(() => expect(filter("에이전트").options).toHaveLength(3));
    expect(
      screen
        .getAllByRole("combobox")
        .map((one) => [
          one.getAttribute("aria-label"),
          ...[...(one as HTMLSelectElement).options].map(
            (option) => option.textContent,
          ),
        ]),
    ).toEqual([
      ["기간", "표시 기간 전체", "지난 24시간", "지난 7일", "지난 30일"],
      ["종류", "모든 종류", "허용·거절", "실행한 작업"],
      ["사람", "모든 사람", "Owner", "Mina"],
      ["에이전트", "모든 에이전트", "배포 지기", "리뷰어"],
      [
        "사유 종류",
        "모든 사유",
        "보안 사고",
        "법무 요청",
        "당사자 요청",
        "장애 지원",
        "기타",
      ],
    ]);
    expect(screen.queryByRole("searchbox") === null).toBe(true);
  });

  test("거르기 다섯이 저마다 목록과 내보내기의 query가 된다", async () => {
    const { api } = renderAt(PAGE, routes(listsAndExports));
    await table();
    const user = await setupUser();
    await waitFor(() => expect(filter("에이전트").options).toHaveLength(3));
    await user.selectOptions(filter("기간"), "지난 7일");
    await user.selectOptions(filter("종류"), "허용·거절");
    await user.selectOptions(filter("사람"), "Mina");
    await user.selectOptions(filter("에이전트"), "배포 지기");
    await user.selectOptions(filter("사유 종류"), "법무 요청");
    const wanted = {
      kind: "decision",
      actor_user_id: MEMBER_ID,
      agent_id: AGENT_ID,
      justification_category: "legal_request",
    };
    await waitFor(() =>
      expect(Object.fromEntries(lastRead(api))).toMatchObject(wanted),
    );
    const from = lastRead(api).get("from");
    const back = Date.now() - Date.parse(from ?? "");
    expect(Math.abs(back - 7 * 86_400_000)).toBeLessThan(60_000);

    await user.click(await screen.findByRole("button", { name: "내보내기" }));
    await screen.findByText("0행을 내보냈습니다.");
    expect(
      reads(api)
        .filter((read) => read.accept === CONTRACT_MEDIA_TYPE)
        .map((read) => Object.fromEntries(read.query)),
    ).toEqual([{ ...wanted, from: from ?? "" }]);

    await user.selectOptions(filter("종류"), "모든 종류");
    await waitFor(() => expect(lastRead(api).has("kind")).toBe(false));
    expect(lastRead(api).get("from")).toBe(from);
  });

  test("링크가 실은 에이전트·동작·기간으로 열면 목록과 내보내기가 그 거르기로 읽고, API가 거절할 값은 버린다", async () => {
    const { api } = renderAt(
      `${PAGE}?agent_id=${AGENT_ID}&action=call_mcp&period=week&kind=nope&actor_user_id=not-an-id`,
      routes(listsAndExports),
    );
    await table();
    const first = reads(api)[0]?.query;
    expect([...(first?.keys() ?? [])].sort()).toEqual([
      "action",
      "agent_id",
      "from",
      "limit",
    ]);
    expect(first?.get("agent_id")).toBe(AGENT_ID);
    expect(first?.get("action")).toBe("call_mcp");
    await waitFor(() => expect(chosen("에이전트")).toBe("배포 지기"));
    expect(chosen("기간")).toBe("지난 7일");
    expect(chosen("동작")).toBe("call_mcp");

    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "내보내기" }));
    await screen.findByText("0행을 내보냈습니다.");
    const exported = reads(api).filter(
      (read) => read.accept === CONTRACT_MEDIA_TYPE,
    );
    expect(exported.map((read) => read.query.get("action"))).toEqual([
      "call_mcp",
    ]);

    await user.selectOptions(filter("동작"), "모든 동작");
    await waitFor(() => expect(lastRead(api).has("action")).toBe(false));
    expect(lastRead(api).get("agent_id")).toBe(AGENT_ID);
  });

  test("화면에 있는 채로 다른 링크가 오면 그 링크의 거르기로 새로 읽고, `action=all`과 버전 자리가 틀린 id는 버린다", async () => {
    const { api, history } = renderAt(
      `${PAGE}?agent_id=${AGENT_ID}`,
      routes(() => page([row({})])),
    );
    await table();
    expect(lastRead(api).get("agent_id")).toBe(AGENT_ID);
    const notV = "11111111-1111-1111-1111-111111111111";
    history.push(
      `${PAGE}?agent_id=${OTHER_AGENT_ID}&action=all&actor_user_id=${notV}`,
    );
    await waitFor(() =>
      expect(lastRead(api).get("agent_id")).toBe(OTHER_AGENT_ID),
    );
    expect([...lastRead(api).keys()].sort()).toEqual(["agent_id", "limit"]);
    await waitFor(() => expect(chosen("에이전트")).toBe("리뷰어"));
  });

  test("목록에 없는 에이전트를 실은 링크도 그 id로 거르고 그 id를 보인다", async () => {
    const gone = crypto.randomUUID();
    const { api } = renderAt(
      `${PAGE}?agent_id=${gone}`,
      routes(() => page([row({})])),
    );
    await table();
    expect(chosen("에이전트")).toBe(gone);
    expect(reads(api)[0]?.query.get("agent_id")).toBe(gone);
  });

  test("129자 이상의 동작은 버려 목록이 400을 받지 않게 하고, 128자는 그대로 보낸다", async () => {
    const { api, history } = renderAt(
      `${PAGE}?action=${"a".repeat(129)}`,
      routes(() => page([row({})])),
    );
    await table();
    expect(lastRead(api).has("action")).toBe(false);
    history.push(`${PAGE}?action=${"a".repeat(128)}`);
    await waitFor(() =>
      expect(lastRead(api).get("action")).toBe("a".repeat(128)),
    );
  });

  // Reading the log is the one part a permission policy gives a member or
  // denies a manager; the retention setting stays with the managers.
  const menu = () => screen.findByRole("navigation", { name: "주요 메뉴" });
  const underMenu = () => screen.findByRole("navigation", { name: "더보기" });
  /** The settings' rows, by name, as the log's page has them beside it. */
  const settingsRows = async () => {
    const nav = await menu();
    await waitFor(() =>
      expect(nav.querySelector("[data-slot=app-nav-title]")?.textContent).toBe(
        "워크스페이스 설정",
      ),
    );
    return within(nav)
      .getAllByRole("link")
      .map((row) => row.textContent);
  };
  const withoutRead = (self: AuthMeResponse): AuthMeResponse => ({
    ...self,
    permissions: self.permissions.filter((each) => each !== "audit_log.read"),
  });
  const change = () => screen.findByRole("button", { name: "표시 기간 변경" });
  const copyRow = async () =>
    (await screen.findByText("감사 기록 사본")).closest("li") as HTMLElement;
  /** The retention row is locked, and says why. */
  const locked = async () => {
    const button = await change();
    expect(button).toHaveProperty("disabled", true);
    expect(
      document.getElementById(button.getAttribute("aria-describedby") ?? "")
        ?.textContent,
    ).toBe("프라이머리 오너만 바꿀 수 있습니다.");
  };

  test("[보안] 감사 기록 읽기를 받은 멤버에게는 워크스페이스 설정에 감사 기록 하나만 있고, 보존 기간은 읽기만 한다", async () => {
    const self = memberMe();
    const { api, history } = renderAt("/agents", {
      ...routes(() => page([row({})])),
      "GET /v1/auth/me": () =>
        json(200, {
          ...self,
          permissions: [...self.permissions, "audit_log.read"],
        }),
    });
    // The menu's way there opens the one settings page they have.
    await (await setupUser()).click(
      await within(await underMenu()).findByRole("link", {
        name: "워크스페이스 설정",
      }),
    );
    await table();
    expect(history.location.pathname).toBe(PAGE);
    expect(await settingsRows()).toEqual(["감사 기록"]);
    await locked();
    // The copy too, without its value, which only its managers may read.
    const copy = await copyRow();
    expect(copy.textContent).toContain("오너만 할 수 있습니다");
    expect(within(copy).queryAllByRole("switch").length).toBe(0);
    expect(
      api.calls.filter((c) => c.path === "/v1/installation-config"),
    ).toEqual([]);
    // Both are under the records.
    expect(
      (await table()).compareDocumentPosition(copy) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  test("[보안] 권한이 없는 멤버에게는 메뉴 줄이 없고 주소도 없는 화면이다", async () => {
    const { api } = renderAt(PAGE, {
      ...routes(() => page([row({})]), "member"),
    });
    await screen.findByText("찾을 수 없는 화면입니다");
    await within(await underMenu()).findByRole("link", { name: "현황" });
    for (const name of ["워크스페이스 설정", "감사 기록"])
      expect(screen.queryAllByRole("link", { name }).length).toBe(0);
    expect(api.calls.filter((c) => c.path.startsWith("/v1/audit"))).toEqual([]);
  });

  test("[보안] 읽기가 거부된 프라이머리 오너는 메뉴 줄로 와서 보존 기간을 바꾸고, 기록은 보지 못한다", async () => {
    const path = `/v1/workspaces/${WORKSPACE_ID}/audit-retention`;
    const { api, history } = renderAt("/settings/workspace", {
      ...routes(() => page([row({})])),
      "GET /v1/auth/me": () => json(200, withoutRead(me())),
      [`POST ${path}`]: () => json(200, { audit_retention_days: 180 }),
    });
    const user = await setupUser();
    await user.click(
      await within(await menu()).findByRole("link", { name: "감사 기록" }),
    );
    await user.click(await change());
    expect(history.location.pathname).toBe(PAGE);
    const days = await screen.findByRole("spinbutton", {
      name: "표시 기간",
    });
    await user.clear(days);
    await user.type(days, "180");
    await user.click(screen.getByRole("button", { name: "저장" }));
    await screen.findByText("감사 기록 화면에 180일치를 보여 줍니다.");
    expect(api.calls.filter((c) => c.path === path).map((c) => c.body)).toEqual(
      [{ audit_retention_days: 180 }],
    );
    expect(screen.queryAllByRole("table").length).toBe(0);
    expect(api.calls.filter((c) => c.path.startsWith("/v1/audit"))).toEqual([]);
  });

  const withExport = (status: AuditExportStatus) => ({
    ...routes(() => page([row({})])),
    "GET /v1/installation-config": () =>
      json(200, {
        ...Object.fromEntries(
          INSTALLATION_CONFIG_KEYS.map((key) => {
            const value = INSTALLATION_CONFIG[key].default;
            return [
              key,
              { value, default: value, saved: false, blocked: false },
            ];
          }),
        ),
        session_archive: { available: true, reason: null },
        audit_export: status,
      }),
  });

  test("파일 저장소에 사본이 있으면 보존 기간 줄이 그것을 말하고, 상태 줄이 남은 수를 말한다", async () => {
    renderAt(
      PAGE,
      withExport(
        auditExport("running", {
          last_uploaded_at: "2026-12-25T02:00:00.000Z",
        }),
      ),
    );
    await screen.findByText(
      "화면에는 90일까지 보입니다. 그보다 오래된 기록도 지워지지 않고, 파일 저장소(S3)에도 사본이 있습니다.",
    );
    const more = await rowDetails(await setupUser(), await copyRow());
    expect(more.textContent).toMatch(
      /사본을 만들고 있습니다.*사본이 없는 기록은 없습니다/,
    );
  });

  test.each([
    ["아직 하나도 만들지 못한 동안", {}],
    [
      "켜기 전의 기록을 읽는 동안",
      {
        last_uploaded_at: "2026-12-25T02:00:00.000Z",
        reading_earlier_rows: true,
      },
    ],
  ])("%s에는 오래된 기록의 사본이 있다고 말하지 않는다", async (_, over) => {
    renderAt(PAGE, withExport(auditExport("running", over)));
    const row = await copyRow();
    await within(row).findByRole("switch");
    const more = await rowDetails(await setupUser(), row);
    expect(more.textContent).toContain("사본을 만들고 있습니다");
    expect(screen.getByText(/최근 90일의 기록이 보입니다/)).toBeTruthy();
    expect(screen.queryByText(/에도 사본이 있습니다/)).toBeNull();
  });

  test.each(["off", "unavailable"] as const)(
    "사본이 %s이면 사본이 있다고 말하지 않는다",
    async (state) => {
      renderAt(PAGE, withExport(auditExport(state)));
      await copyRow();
      expect(screen.queryByText(/에도 사본이 있습니다/)).toBeNull();
      expect(screen.queryByText(/사본을 만들고 있습니다/)).toBeNull();
    },
  );

  test("사본 설정을 읽지 못하면 그 줄이 그렇게 말하고, 다시 시도하면 설정이 나온다", async () => {
    const read = withExport(auditExport("off"));
    let failing = true;
    renderAt(PAGE, {
      ...read,
      "GET /v1/installation-config": () =>
        failing
          ? apiError(503, "DEPENDENCY_UNAVAILABLE", "down", true)
          : read["GET /v1/installation-config"](),
    });
    const retry = async () =>
      within((await copyRow()).nextElementSibling as HTMLElement).findByRole(
        "button",
        { name: "다시 시도" },
      );
    const button = await retry();
    failing = false;
    await (await setupUser()).click(button);
    await waitFor(async () =>
      expect(within(await copyRow()).queryAllByRole("switch").length).toBe(1),
    );
  });

  test("[보안] 읽기가 거부된 다른 오너는 보존 기간을 읽기만 하고, 기록은 보지 못한다", async () => {
    const { api } = renderAt(PAGE, {
      ...routes(() => page([row({})])),
      "GET /v1/auth/me": () => json(200, withoutRead(coAdminMe())),
    });
    await locked();
    expect(screen.getByText(/최근 90일의 기록이 보입니다/)).toBeTruthy();
    expect(await settingsRows()).toContain("감사 기록");
    expect(screen.queryAllByRole("table").length).toBe(0);
    expect(api.calls.filter((c) => c.path.startsWith("/v1/audit"))).toEqual([]);
  });

  test("내보내기는 끝 줄이 온 파일만 저장하고, 기다리는 동안 앞선 수를 말하되 그 줄은 파일에 넣지 않는다", async () => {
    const user = await setupUser();
    const line = JSON.stringify({ ...row({}), cursor: "c-row" });
    const encoder = new TextEncoder();
    // Handed over when the reader pulls, as a socket's bytes are.
    const pending: (string | null)[] = [];
    let more = () => {};
    const waiting = new ReadableStream<Uint8Array>({
      async pull(controller) {
        while (pending.length === 0) {
          await new Promise<void>((resolve) => {
            more = resolve;
          });
        }
        const next = pending.shift();
        if (next == null) controller.close();
        else controller.enqueue(encoder.encode(next));
      },
    });
    const send = (text: string | null) => {
      pending.push(text);
      more();
    };
    const close = () => send(null);
    const exports: (string | ReadableStream<Uint8Array>)[] = [
      // Cut: no end line.
      `${line}\n`,
      waiting,
    ];
    const saved: Blob[] = [];
    const create = URL.createObjectURL;
    const revoke = URL.revokeObjectURL;
    URL.createObjectURL = (file: Blob) => {
      saved.push(file);
      return "blob:test";
    };
    URL.revokeObjectURL = () => {};
    const names: string[] = [];
    // The link is never attached, so the click is caught on the prototype.
    const click = spyOn(
      HTMLAnchorElement.prototype,
      "click",
    ).mockImplementation(function (this: HTMLAnchorElement) {
      names.push(this.download);
    });
    try {
      const { api } = renderAt(
        PAGE,
        routes((request?: Request) =>
          request?.headers.get("accept") === CONTRACT_MEDIA_TYPE
            ? new Response(exports.shift(), {
                headers: { "content-type": CONTRACT_MEDIA_TYPE },
              })
            : page([row({})]),
        ),
      );
      await table();
      const button = () => screen.getByRole("button", { name: "내보내기" });
      // One height across the toolbar, and the file says it holds reasons.
      const tall = "h-[var(--werft-control-height)]";
      expect(filter("기간").className).toContain(tall);
      expect(button().className).toContain(tall);
      expect(button().getAttribute("title")).toContain("사유");

      await user.click(button());
      expect(
        await screen.findByText(
          /내보내기가 끝까지 오지 않아 파일을 저장하지 않았습니다/,
        ),
      ).toBeTruthy();
      expect(saved.length).toBe(0);

      await user.click(button());
      // The line is split mid-way: it is read only once whole.
      send(`{"kind":"waiting","ahead":2}\n{"kind":"wai`);
      expect(
        await screen.findByText(
          "차례를 기다립니다. 이 워크스페이스에서 앞선 내보내기가 2개 있습니다.",
        ),
      ).toBeTruthy();
      send(`ting","ahead":1}\n`);
      expect(
        await screen.findByText(
          "차례를 기다립니다. 이 워크스페이스에서 앞선 내보내기가 1개 있습니다.",
        ),
      ).toBeTruthy();
      expect(saved.length).toBe(0);
      send(`${line}\n`);
      send(`{"kind":"end","rows":1}\n`);
      close();
      expect(await screen.findByText("1행을 내보냈습니다.")).toBeTruthy();
      expect(screen.queryByText(/차례를 기다립니다/)).toBeNull();
      expect(saved.length).toBe(1);
      expect(await saved[0]?.text()).toBe(`${line}\n{"kind":"end","rows":1}\n`);
      expect(names).toHaveLength(1);
      expect(names[0]).toMatch(/^audit-log-[\dT-]+\.ndjson$/);
      expect(
        reads(api)
          .filter((read) => read.accept === CONTRACT_MEDIA_TYPE)
          .map((read) => read.query.get("cursor")),
      ).toEqual([null, null]);
    } finally {
      URL.createObjectURL = create;
      URL.revokeObjectURL = revoke;
      click.mockRestore();
    }
  });

  test("화면을 떠나면 진행 중인 내보내기를 끊고 그 파일을 저장하지 않는다", async () => {
    const user = await setupUser();
    let answer: (response: Response) => void = () => {};
    let signal: AbortSignal | undefined;
    const saved: Blob[] = [];
    const create = URL.createObjectURL;
    URL.createObjectURL = (file: Blob) => {
      saved.push(file);
      return "blob:test";
    };
    try {
      const { history } = renderAt(
        PAGE,
        routes((request?: Request) => {
          if (request?.headers.get("accept") !== CONTRACT_MEDIA_TYPE) {
            return page([row({})]);
          }
          signal = request.signal;
          return new Promise<Response>((resolve) => {
            answer = resolve;
          }) as unknown as Response;
        }),
      );
      await table();
      await user.click(screen.getByRole("button", { name: "내보내기" }));
      await screen.findByRole("button", { name: "내보내는 중…" });
      history.push("/achievements/rules");
      await screen.findByRole("heading", { level: 1, name: "성과" });
      expect(signal?.aborted).toBe(true);
      answer(
        new Response(`{"kind":"end","rows":0}\n`, {
          headers: { "content-type": CONTRACT_MEDIA_TYPE },
        }),
      );
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(saved.length).toBe(0);
    } finally {
      URL.createObjectURL = create;
    }
  });

  test("audit_log.read만 받은 멤버도 사람을 이름으로 보고 거르며, 멤버 목록은 읽지 않는다", async () => {
    const self = me(undefined, "member");
    const { api } = renderAt(PAGE, {
      ...routes(() =>
        page([
          row({
            actor: {
              principal_kind: "user",
              principal_id: MEMBER_ID,
              user_id: MEMBER_ID,
              agent_id: null,
            },
          }),
        ]),
      ),
      "GET /v1/auth/me": () =>
        json(200, {
          ...self,
          permissions: [...self.permissions, "audit_log.read"],
        }),
    });
    await within(await table()).findAllByText("Mina");
    const user = await setupUser();
    await user.selectOptions(filter("사람"), "Mina");
    await waitFor(() =>
      expect(lastRead(api).get("actor_user_id")).toBe(MEMBER_ID),
    );
    expect(api.calls.some((call) => call.path === "/v1/members")).toBe(false);
  });

  test("줄 서기 전 API가 둘째 내보내기를 429로 거절하면 다른 내보내기가 진행 중이라고 말한다", async () => {
    const user = await setupUser();
    renderAt(
      PAGE,
      routes((request?: Request) =>
        request?.headers.get("accept") === CONTRACT_MEDIA_TYPE
          ? apiError(429, "RATE_LIMITED", "busy", true)
          : page([row({})]),
      ),
    );
    await table();
    await user.click(screen.getByRole("button", { name: "내보내기" }));
    expect(
      await screen.findByText(/다른 내보내기가 진행 중입니다/),
    ).toBeTruthy();
  });
});

describe("exportEnd", () => {
  const file = (text: string) => new Blob([text]);

  test("reads the end line", async () => {
    expect(
      await exportEnd(file(`{"kind":"decision"}\n{"kind":"end","rows":1}\n`)),
    ).toEqual({ kind: "end", rows: 1 });
  });

  test("an export cut while it waited is a file with no end line", async () => {
    const waits: (number | null)[] = [];
    const body = new Response(
      `{"kind":"waiting","ahead":1}\n{"kind":"waiting","ahead":1}\n`,
    ).body;
    if (!body) throw new Error("no body");
    const file = await readExport(body, (ahead) => waits.push(ahead));
    expect(waits).toEqual([1, 1, null]);
    expect(await file.text()).toBe("");
    expect(await exportEnd(file)).toBeNull();
  });

  test("a stream cut before its end line, or cut mid-line, has none", async () => {
    expect(await exportEnd(file(`{"kind":"decision"}\n`))).toBeNull();
    expect(
      await exportEnd(file(`{"kind":"decision"}\n{"kind":"en`)),
    ).toBeNull();
    expect(await exportEnd(file(""))).toBeNull();
  });

  test("the filters become the query, each only when picked", () => {
    expect(
      queryOf({
        period: "all",
        from: undefined,
        kind: undefined,
        actor: undefined,
        agent: undefined,
        action: undefined,
        reason: undefined,
      }),
    ).toEqual({});
    expect(
      queryOf({
        period: "week",
        from: "2026-11-13T00:00:00.000Z",
        kind: "decision",
        actor: MEMBER_ID,
        agent: AGENT_ID,
        action: "call_mcp",
        reason: undefined,
      }),
    ).toEqual({
      from: "2026-11-13T00:00:00.000Z",
      kind: "decision",
      actor_user_id: MEMBER_ID,
      agent_id: AGENT_ID,
      action: "call_mcp",
    });
  });

  test("the export label names no format in any language", () => {
    expect(
      [auditLogKo, auditLogEn, auditLogJa].map(
        (words) => words["auditLog.export"],
      ),
    ).toEqual(["내보내기", "Export", "エクスポート"]);
  });

  test("the copies are the contract's", () => {
    expect(AUDIT_EXPORT_MEDIA_TYPE).toBe(CONTRACT_MEDIA_TYPE);
  });
});
