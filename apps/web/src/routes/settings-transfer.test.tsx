import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import type { SettingDefinition, SettingsPlan } from "@werft-ai/contracts";
import * as contracts from "@werft-ai/contracts";
import {
  MEMORY_SETTINGS,
  SETTINGS_IMPORT_BODY_MAX_BYTES,
  SIGN_IN_SETTINGS,
  WORKSPACE_SETTINGS,
} from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { isMessageKey } from "../i18n/i18n.tsx";
import {
  apiError,
  json,
  KEY_SERVICE_SAID,
  keyServiceError,
  me,
  memberMe,
} from "../test-support/fake-api.ts";
import { appHarness, type Routes } from "../test-support/render-app.tsx";
import { FILE_MAX_BYTES } from "./settings-transfer.tsx";

const { cleanup, fireEvent, renderAt, screen, waitFor, within } =
  await appHarness();

const PAGE = "/settings/workspace/transfer";
const EXPORT = "GET /v1/installation/settings/export";
const COUNTS = `${EXPORT}/counts`;
const IMPORT = "POST /v1/installation/settings/import";
const TODO = "GET /v1/installation/settings/todo";
const CONNECTIONS = "GET /v1/workspace/api-connections";
const digest = (of: string) => `sha256:${of.repeat(64)}`;
const RECEIPT = "019a0000-0000-7000-8000-0000000000f3";
const FX_ID = "019a0000-0000-7000-8000-0000000000c1";

const DOCUMENT = {
  version: 2,
  connections: {
    main: {
      kind: "anthropic",
      endpoint: "https://api.anthropic.com",
      auth: { kind: "api_key", stored: true, last4: "a9f2" },
    },
  },
  repositories: {},
  mcp_servers: {},
  egress: [{ kind: "allow", host: "registry.npmjs.org", port: 443 }],
  settings: { web_search: true },
};

type Add = SettingsPlan["add"][number];
const added = (over: Partial<Add> & Pick<Add, "kind" | "id">): Add => ({
  address: null,
  need: null,
  notes: [],
  ...over,
});
const ADD: Add[] = [
  added({
    kind: "connection",
    id: "gateway",
    address: "https://llm.internal.example",
    need: "key",
    last4: "a9f2",
    notes: ["private_address", "zero_cost"],
  }),
  added({
    kind: "repository",
    id: "helpdesk",
    address: "https://git.example.com/ops/helpdesk",
    api_address: {
      address: "https://ghe.example.net/api/v3",
      network: "private",
    },
    need: "private_key",
    notes: ["private_address"],
  }),
  added({
    kind: "mcp_server",
    id: "wiki",
    address: "https://mcp.example.com/mcp",
    need: "sign_in",
    value: { allowed_tools: [] },
    notes: ["all_tools"],
  }),
  added({
    kind: "mcp_server",
    id: "tracker",
    address: "https://tracker.example.com/mcp",
    need: "address",
    value: { allowed_tools: ["close_issue", "delete_issue"] },
    notes: ["more_tools"],
  }),
  added({
    kind: "api_connection",
    id: "exchange-rate",
    address: "api.fx.example.com:443",
    need: "key",
    value: { methods: ["GET", "DELETE"], path_patterns: ["^/v1/rates"] },
  }),
  added({
    kind: "egress",
    id: "allow registry.npmjs.org:443",
    address: "registry.npmjs.org:443",
    value: {
      kind: "allow",
      methods: ["GET", "HEAD", "OPTIONS"],
      path_patterns: [],
    },
    notes: ["widens_access"],
  }),
  added({
    kind: "setting",
    id: "web_search",
    value: true,
    now: false,
    notes: ["widens_access"],
  }),
];
const API_OF_HELPDESK =
  /GitHub API 주소: https:\/\/ghe\.example\.net\/api\/v3 \(사설 주소\)/;
const LEAVE: SettingsPlan["leave"] = [
  {
    kind: "repository",
    id: "docs",
    address: "https://git.example.com/ops/docs",
    api_address: { address: "https://api.example.org", network: "public" },
    reason: "different",
    fields: ["address", "branch"],
    primary_owner: false,
  },
  {
    kind: "setting",
    id: "audit_retention_days",
    address: null,
    value: 365,
    now: 90,
    reason: "not_allowed",
    fields: [],
    primary_owner: true,
  },
];
const KEEP: SettingsPlan["keep"] = [
  {
    kind: "connection",
    id: "old-gateway",
    address: "https://old.example.com",
    inactive: true,
  },
];
const plan = (over: Partial<SettingsPlan> = {}): SettingsPlan => ({
  digest: digest("a"),
  add: ADD,
  keep: KEEP,
  leave: [],
  ...over,
});

const answered = (of: SettingsPlan, outcome: "dry_run" | "applied") =>
  json(200, {
    outcome,
    added: of.add.map(({ kind, id }) => `${kind}:${id}`),
    unchanged: [],
    inactive: [],
    plan: of,
    needs_value: [],
    receipt_ids: outcome === "applied" ? [RECEIPT] : [],
    ...(of.add.some(({ id }) => id === "gateway")
      ? {
          warning: "paid_model_zeroed",
          zeroed_models: { gateway: ["claude-sonnet-5-5"] },
          unused_model_costs: { gateway: { opus: "claude-opus-5-5" } },
        }
      : {}),
  });

const todoOf = (of: readonly Add[]) => ({
  items: of.flatMap(({ kind, id, address, api_address, need }) =>
    need === null ? [] : [{ kind, id, address, api_address, need }],
  ),
});

/** The import's answers, first the check and then the apply. */
function routes(
  answer: (request: Request) => Response | Promise<Response>,
  over: Routes = {},
): Routes {
  return {
    "GET /v1/auth/me": () => json(200, me()),
    [EXPORT]: () => json(200, { document: DOCUMENT, digest: digest("e") }),
    [COUNTS]: () =>
      json(200, {
        connections: 1,
        repositories: 0,
        mcp_servers: 0,
        egress: 1,
        settings: 1,
      }),
    [TODO]: () => json(200, { items: [] }),
    [IMPORT]: answer,
    ...over,
  };
}
const isCheck = (request: Request) =>
  new URL(request.url).searchParams.get("dry_run") === "true";

const imports = (api: { calls: readonly { path: string; search: string }[] }) =>
  api.calls
    .filter(({ path }) => path.endsWith("/settings/import"))
    .map(({ search }) => new URLSearchParams(search));

const fileOf = (content: unknown, name = "werft-settings-2026-12-15.json") =>
  new File(
    [typeof content === "string" ? content : JSON.stringify(content)],
    name,
    { type: "application/json" },
  );

async function choose(file: File, heading = "가져오기") {
  await screen.findByRole("heading", { name: heading });
  const input = document.querySelector<HTMLInputElement>(
    "input[type=file]",
  ) as HTMLInputElement;
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  fireEvent.change(input);
}

const line = (table: HTMLElement, name: string) =>
  within(table).getByText(name).closest("tr") as HTMLElement;

afterEach(cleanup);

describe("exporting the settings", () => {
  const saved: Blob[] = [];
  const names: string[] = [];
  const { createObjectURL, revokeObjectURL } = URL;
  let click: { mockRestore: () => void };
  beforeEach(() => {
    saved.length = 0;
    names.length = 0;
    URL.createObjectURL = (file: Blob) => {
      saved.push(file);
      return "blob:test";
    };
    URL.revokeObjectURL = () => {};
    // The link is never attached, so the click is caught on the prototype.
    click = spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
      function (this: HTMLAnchorElement) {
        names.push(this.download);
      },
    );
  });
  afterEach(() => {
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;
    click.mockRestore();
  });

  test("the page says how much the file holds, and reads the file itself once, at the button", async () => {
    const { api } = renderAt(
      PAGE,
      routes(() => json(500, {})),
    );
    const reads = () =>
      api.calls.filter(({ path }) => path.endsWith("/settings/export")).length;
    const holds = await screen.findByRole("list", {
      name: "포함 항목",
    });
    await within(holds).findByText("모델 연결 1개");
    within(holds).getByText("저장소 0개");
    // The allowed address and the one changed setting. A list the reader may
    // not see is not in the file, so it is not counted either.
    within(holds).getByText("그 밖의 설정 2개");
    expect(within(holds).queryByText(/^API 연결 \d/)).toBeNull();
    const stays = screen.getByRole("list", { name: "제외 항목" });
    within(stays).getByText("등록한 키, 토큰, 로그인 정보");
    expect(
      within(stays)
        .getByText(
          "가져온 설치에서 다시 넣습니다. 모델 연결의 키는 끝 네 자리가 파일에 적힙니다.",
        )
        .closest("details"),
    ).toBeNull();
    within(stays).getByText("MCP 서버 주소의 쿼리");

    expect(reads()).toBe(0);
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "설정 파일 받기" }));
    await screen.findByText(/^werft-settings-.* 파일을 받았습니다/);
    expect(reads()).toBe(1);
    expect(names).toEqual([
      expect.stringMatching(/^werft-settings-\d{4}-\d\d-\d\d\.json$/),
    ]);
    expect(JSON.parse(await (saved[0] as Blob).text())).toEqual(DOCUMENT);
  });

  test("a refused export saves no file and says why", async () => {
    renderAt(
      PAGE,
      routes(() => json(500, {}), {
        [EXPORT]: () => apiError(503, "BACKEND_UNAVAILABLE", "later"),
      }),
    );
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "설정 파일 받기" }),
    );
    await waitFor(() =>
      expect(screen.getAllByRole("alert").length).toBeGreaterThan(0),
    );
    expect(saved).toHaveLength(0);
  });

  test("an export the key service stopped says so", async () => {
    renderAt(
      PAGE,
      routes(() => json(500, {}), {
        [COUNTS]: () => keyServiceError(),
        [EXPORT]: () => keyServiceError(),
      }),
    );
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "설정 파일 받기" }),
    );
    // On the page and in the live region.
    expect(await screen.findAllByText(KEY_SERVICE_SAID)).toHaveLength(2);
  });
});

describe("[보안] importing a settings file", () => {
  test("a chosen file is only checked: nothing is imported until the button", async () => {
    const { api } = renderAt(
      PAGE,
      routes((request) =>
        answered(plan(), isCheck(request) ? "dry_run" : "applied"),
      ),
    );
    await choose(fileOf(DOCUMENT));
    const said = await screen.findByText("충돌이 없습니다. 7개를 더합니다.");
    // Read first, wherever the keyboard was.
    expect(document.activeElement?.contains(said)).toBe(true);
    expect(imports(api).map((query) => Object.fromEntries(query))).toEqual([
      { skip_conflicts: "true", dry_run: "true" },
    ]);
    expect(
      api.calls.find(({ path }) => path.endsWith("/settings/import"))?.body,
    ).toEqual(DOCUMENT);

    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "7개 가져오기" }));
    await screen.findByText(/^7개를 가져왔습니다/);
    expect(
      imports(api)
        .slice(1)
        .map((query) => Object.fromEntries(query)),
    ).toEqual([{ skip_conflicts: "true", digest: digest("a") }]);
  });

  test("the check says what opens the outside, and what each entry still needs", async () => {
    renderAt(
      PAGE,
      routes(() => answered(plan(), "dry_run")),
    );
    await choose(fileOf(DOCUMENT));
    const entries = await screen.findByRole("table", { name: "추가되는 항목" });
    // Each table's title counts its own rows; the sentence counts them all.
    for (const name of ["추가되는 항목", "그 밖의 설정"]) {
      const rows = within(screen.getByRole("table", { name })).getAllByRole(
        "row",
      );
      expect(
        screen.getByRole("heading", { name }).parentElement?.textContent,
      ).toBe(`${name} ${rows.length - 1}`);
    }
    const gateway = line(entries, "gateway");
    within(gateway).getByText("사설 주소");
    within(gateway).getByText("키 필요");
    within(line(entries, "helpdesk")).getByText("개인 키 필요");
    within(line(entries, "helpdesk")).getByText("사설 주소");
    within(line(entries, "helpdesk")).getByText(API_OF_HELPDESK);
    const tracker = line(entries, "tracker");
    within(tracker).getByText("기본보다 도구를 더 허용");
    within(tracker).getByText(/허용한 도구: close_issue, delete_issue$/);
    within(tracker).getByText("주소의 ? 뒤 필요");
    within(line(entries, "exchange-rate")).getByText(
      "api.fx.example.com:443 · GET, DELETE · ^/v1/rates",
    );
    within(line(entries, "wiki")).getByText("도구 모두 허용");
    within(line(entries, "wiki")).getByText("로그인 필요");
    const settings = screen.getByRole("table", { name: "그 밖의 설정" });
    const allowed = line(settings, "허용 주소");
    within(allowed).getByText("외부 사이트 접속을 넓힘");
    within(allowed).getByText(/^registry\.npmjs\.org:443/);
    const search = line(settings, "웹 검색 사용");
    within(search).getByText("외부 사이트 접속을 넓힘");
    within(search).getByText("켬");
    within(search).getByText("기본값: 끔");
    screen.getByText(/gateway 연결의 claude-sonnet-5-5 사용은 비용이 \$0/);
    screen.getByText(
      "gateway 연결에서 opus 이름으로 정한 비용은 쓰이지 않아 가져오지 않습니다. 비용은 claude-opus-5-5 이름으로 정합니다.",
    );
  });

  for (const [locale, heading, scope, lost, later] of [
    [
      "ko",
      "가져오기",
      /^이 워크스페이스에만 적용됩니다\. /,
      "기간이 지나 삭제된 파일은 되살릴 수 없습니다.",
      "바꾸면 새로 모이는 결과물부터 적용됩니다. 이미 모인 결과물에는 적용되지 않습니다.",
    ],
    [
      "en",
      "Import",
      /^Applies to this workspace only\. /,
      "Files deleted after this period cannot be recovered.",
      "A change applies to output files collected from now on. It does not apply to those already collected.",
    ],
    [
      "ja",
      "取り込み",
      /^このワークスペースにのみ適用されます。/,
      "期間が過ぎて削除されたファイルは復元できません。",
      "変更は、これから集まる成果物に適用されます。すでに集まっている成果物には適用されません。",
    ],
  ] as const)
    test(`a period for output files says what it does before the import, in ${locale}`, async () => {
      for (const days of [7, 30, 90, null]) {
        const { api } = renderAt(
          PAGE,
          routes(() =>
            answered(
              plan({
                add: [
                  added({
                    kind: "setting",
                    id: "output_retention_days",
                    value: days,
                    now: null,
                  }),
                ],
              }),
              "dry_run",
            ),
          ),
          locale,
        );
        await choose(fileOf(DOCUMENT), heading);
        await screen.findAllByRole("table");
        expect(
          [scope, lost, later].map(
            (text) => screen.queryAllByText(text).length,
          ),
        ).toEqual(days === null ? [0, 0, 0] : [1, 1, 1]);
        // Only the check was asked for: nothing is saved yet.
        expect(imports(api).map((query) => query.get("dry_run"))).toEqual([
          "true",
        ]);
        cleanup();
      }
    });

  test("what conflicts is named with its reason and left out of the number", async () => {
    renderAt(
      PAGE,
      routes(() => answered(plan({ leave: LEAVE }), "dry_run")),
    );
    await choose(fileOf(DOCUMENT));
    await screen.findByText("2개를 빼고 7개를 더합니다.");
    const left = screen.getByRole("table", { name: "제거되는 항목" });
    within(line(left, "docs")).getByText(
      "이 설치의 것과 다름: 주소, 기본 브랜치",
    );
    within(line(left, "docs")).getByText(
      /GitHub API 주소: https:\/\/api\.example\.org$/,
    );
    const retention = line(left, "감사 기록 표시 기간");
    within(retention).getByText("프라이머리 오너만 바꿀 수 있음");
    within(retention).getByText("파일: 365일 · 지금: 90일");
    screen.getByRole("button", { name: "7개만 가져오기" });
    // What is here already is apart from both.
    const kept = screen.getByText("유지되는 항목 1개");
    expect(kept.closest("details")?.open).toBe(false);
    within(kept.closest("details") as HTMLElement).getByText("꺼져 있음");
    expect(within(left).queryByText("old-gateway")).toBeNull();
  });

  test.each([
    [
      "audit_export_enabled",
      true,
      "object_store_disabled",
      "이 설치에 파일 저장소가 없어 가져오지 않았습니다. 서버 운영자가 저장소를 연결한 뒤 설정에서 켜세요.",
    ],
    [
      "budget_time_zone",
      "Asia/Seoul",
      "unknown_time_zone",
      "이 설치가 그 시간대를 몰라 가져오지 않았습니다. 설정에서 시간대를 골라 주세요.",
    ],
  ] as const)(
    "%s left out says why and what to do",
    async (id, value, reason, says) => {
      renderAt(
        PAGE,
        routes(() =>
          answered(
            plan({
              leave: [
                {
                  kind: "setting",
                  id,
                  address: null,
                  value,
                  reason,
                  fields: [],
                  primary_owner: false,
                },
              ],
            }),
            "dry_run",
          ),
        ),
      );
      await choose(fileOf(DOCUMENT));
      const left = await screen.findByRole("table", { name: "제거되는 항목" });
      within(left).getByText(says);
    },
  );

  test("with nothing to add the button stays off", async () => {
    const { api } = renderAt(
      PAGE,
      routes(() => answered(plan({ add: [], leave: LEAVE }), "dry_run")),
    );
    await choose(fileOf(DOCUMENT));
    await screen.findByText(/^더할 것이 없습니다\. 2개를 뺐고/);
    const button = screen.getByRole<HTMLButtonElement>("button", {
      name: "0개만 가져오기",
    });
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(imports(api)).toHaveLength(1);
  });

  test("a file that is all here already opens what it kept", async () => {
    renderAt(
      PAGE,
      routes(() => answered(plan({ add: [] }), "dry_run")),
    );
    await choose(fileOf(DOCUMENT));
    await screen.findByText(/모두 이 설치에 이미 있습니다/);
    expect(screen.getByText("유지되는 항목 1개").closest("details")?.open).toBe(
      true,
    );
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "0개 가져오기" })
        .disabled,
    ).toBe(true);
  });

  test("settings changed since the check: nothing is imported, the new result shows", async () => {
    const next = plan({ digest: digest("b"), add: ADD.slice(0, 2) });
    let applies = 0;
    const { api } = renderAt(
      PAGE,
      routes((request) => {
        if (isCheck(request)) return answered(plan(), "dry_run");
        applies += 1;
        return applies === 1
          ? apiError(409, "REVISION_CONFLICT", "changed", false, {
              reason_code: "settings_changed",
              plan: next,
            })
          : answered(next, "applied");
      }),
    );
    await choose(fileOf(DOCUMENT));
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "7개 가져오기" }),
    );
    await screen.findByText(/바뀌어 아무것도 가져오지 않았습니다/);
    await user.click(screen.getByRole("button", { name: "2개 가져오기" }));
    await screen.findByText(/^2개를 가져왔습니다/);
    expect(imports(api).map((query) => query.get("digest"))).toEqual([
      null,
      digest("a"),
      digest("b"),
    ]);
  });

  test("cancel during the check leaves the page as it was", async () => {
    let answer: (response: Response) => void = () => {};
    renderAt(
      PAGE,
      routes(
        () =>
          new Promise<Response>((resolve) => {
            answer = resolve;
          }),
      ),
    );
    await choose(fileOf(DOCUMENT));
    await screen.findByText(/^파일을 살펴보는 중입니다/);
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "취소" }));
    await screen.findByRole("button", { name: "파일 선택" });
    answer(answered(plan(), "dry_run"));
    await Bun.sleep(20);
    expect(screen.queryByText(/충돌이 없습니다/)).toBeNull();
  });

  const refused = (
    status: number,
    code: Parameters<typeof apiError>[1],
    details: Record<string, unknown>,
  ) => apiError(status, code, "refused", false, details);
  for (const [name, answer, title, field] of [
    [
      "a damaged entry",
      refused(400, "BAD_REQUEST", {
        reason_code: "invalid_document",
        field: "connections.main.endpoint",
      }),
      "파일의 한 곳이 잘못되어 있습니다.",
      "connections.main.endpoint",
    ],
    [
      "a newer version",
      refused(400, "BAD_REQUEST", {
        reason_code: "invalid_document",
        problem: "newer_version",
      }),
      "더 새 버전에서 만든 파일이라 가져올 수 없습니다.",
      null,
    ],
    [
      "a retired form",
      refused(400, "BAD_REQUEST", {
        reason_code: "invalid_document",
        problem: "retired_mcp",
      }),
      "예전 버전의 파일이라 가져올 수 없습니다.",
      null,
    ],
    [
      "a repository address never reached",
      refused(400, "BAD_REQUEST", {
        reason_code: "address_not_allowed",
        field: "repositories.helpdesk.url",
      }),
      "쓸 수 없는 저장소 주소가 있습니다.",
      "repositories.helpdesk.url",
    ],
  ] as const) {
    test(`${name} is said in words, and nothing changed`, async () => {
      renderAt(
        PAGE,
        routes(() => answer),
      );
      await choose(fileOf(DOCUMENT));
      const alert = await screen.findByRole("alert");
      within(alert).getByText(title);
      within(alert).getByText(/바뀐 것은 없습니다/);
      if (field !== null) within(alert).getByText(field);
      screen.getByRole("button", { name: "다른 파일 선택" });
      expect(screen.queryByRole("button", { name: "다시 확인" })).toBeNull();
    });
  }

  test("a repository host not found can be checked again", async () => {
    let checks = 0;
    renderAt(
      PAGE,
      routes(() => {
        checks += 1;
        return checks === 1
          ? refused(503, "BACKEND_UNAVAILABLE", {
              reason_code: "endpoint_unreachable",
              field: "repositories.helpdesk.url",
            })
          : answered(plan(), "dry_run");
      }),
    );
    await choose(fileOf(DOCUMENT));
    await screen.findByText("저장소 서버를 찾지 못했습니다.");
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "다시 확인" }));
    await screen.findByText("충돌이 없습니다. 7개를 더합니다.");
  });

  test("a file that is no settings file, or too large, is never sent", async () => {
    const { api } = renderAt(
      PAGE,
      routes(() => answered(plan(), "dry_run")),
    );
    await choose(fileOf("a,b\n1,2", "report.csv"));
    await screen.findByText("설정 파일이 아닙니다.");
    await choose(fileOf(" ".repeat(FILE_MAX_BYTES + 1), "backup.json"));
    await screen.findByText("파일이 너무 큽니다.");
    expect(imports(api)).toHaveLength(0);
    expect(FILE_MAX_BYTES).toBe(SETTINGS_IMPORT_BODY_MAX_BYTES);
  });
});

describe("after an import", () => {
  async function imported(over: Routes = {}, of = plan({ leave: LEAVE })) {
    let left = todoOf([]);
    const rendered = renderAt(
      PAGE,
      routes(
        (request) => {
          if (isCheck(request)) return answered(of, "dry_run");
          left = todoOf(of.add);
          return answered(of, "applied");
        },
        { [TODO]: () => json(200, left), ...over },
      ),
    );
    await choose(fileOf(DOCUMENT));
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: /개만 가져오기$/ }),
    );
    await screen.findByText(/^7개를 가져왔습니다/);
    return {
      ...rendered,
      user,
      finish: (id: string) => {
        left = { items: left.items.filter((item) => item.id !== id) };
      },
    };
  }

  test("each entry without its key is listed with the way to enter it", async () => {
    await imported();
    const todo = (
      await screen.findByRole("heading", { name: "추가 설정 필요" })
    ).closest("section") as HTMLElement;
    expect(
      within(todo)
        .getByRole("link", { name: "gateway 키 넣으러 가기" })
        .getAttribute("href"),
    ).toBe("/settings/workspace/model-connections");
    expect(
      within(todo)
        .getByRole("link", { name: "wiki 연결하러 가기" })
        .getAttribute("href"),
    ).toBe("/settings/workspace/mcp-servers");
    within(todo).getByRole("button", { name: "helpdesk 개인 키 넣기" });
    within(todo).getByRole("button", { name: "exchange-rate 키 넣기" });
    within(todo).getByText(/원래 설치의 키 ••••a9f2/);
    within(todo).getByText(API_OF_HELPDESK);
    // A private key file ends the same in every installation.
    expect(within(todo).queryByText(/••••----/)).toBeNull();
    const ready = screen.getByRole("table", { name: "바로 사용 가능" });
    within(ready).getByText("웹 검색 사용");
    // What was here before the import is not here now.
    within(ready).getByText("켬");
    expect(within(ready).queryByText("gateway")).toBeNull();
    within(screen.getByRole("table", { name: "가져오지 않은 항목" })).getByText(
      "docs",
    );
    // Three sections are too few for a list of them.
    expect(screen.queryByRole("navigation", { name: "목차" }) === null).toBe(
      true,
    );
  });

  test("a repository's private key goes in from its file, and the row goes", async () => {
    const pem = `-----BEGIN ${crypto.randomUUID()}-----`;
    const page = await imported({
      "POST /v1/installation/settings/repositories/helpdesk/credential": () => {
        page.finish("helpdesk");
        return json(200, { id: "helpdesk", receipt_id: RECEIPT });
      },
    });
    await page.user.click(
      await screen.findByRole("button", { name: "helpdesk 개인 키 넣기" }),
    );
    const dialog = await screen.findByRole("dialog");
    // Said where the key is entered, not only on the row behind it.
    within(dialog).getByText(API_OF_HELPDESK);
    const input =
      within(dialog).getByLabelText<HTMLInputElement>(
        /GitHub App 개인 키 파일/,
      );
    await page.user.upload(input, new File([pem], "app.pem"));
    await page.user.click(within(dialog).getByRole("button", { name: "저장" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "helpdesk 개인 키 넣기" }),
      ).toBeNull(),
    );
    expect(
      page.api.calls.find(({ path }) => path.endsWith("/helpdesk/credential"))
        ?.body,
    ).toEqual({ value: pem });
    // The keyboard is not left on a button that went.
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe("추가 설정 필요"),
    );
  });

  test("an API connection's key goes in field by field", async () => {
    const [first, second] = [crypto.randomUUID(), crypto.randomUUID()];
    const field = (field_no: number, env_name: string) => ({
      field_no,
      env_name,
      env_name_usable: true,
      placement: "bearer",
      param_name: null,
    });
    const page = await imported({
      [CONNECTIONS]: () =>
        json(200, {
          connections: [
            {
              id: FX_ID,
              name: "exchange-rate",
              hosts: [
                {
                  host: "api.fx.example.com",
                  port: 443,
                  closes_on_delete: true,
                },
              ],
              fields: [field(1, "FX_KEY"), field(4, "FX_ACCOUNT")],
              opens_hosts: true,
              methods: ["GET"],
              path_patterns: [],
              follows_allowed: false,
              has_key: true,
              updated_at: "2026-12-25T00:00:00.000Z",
              updated_by: null,
              updated_by_name: null,
              last_used_on: null,
              used_by: [],
              replaced_by: [],
            },
          ],
        }),
      [`PUT /v1/workspace/api-connections/${FX_ID}/key`]: () => {
        page.finish("exchange-rate");
        return json(200, { version: 1 });
      },
    });
    await page.user.click(
      await screen.findByRole("button", { name: "exchange-rate 키 넣기" }),
    );
    const dialog = await screen.findByRole("dialog");
    await page.user.type(await within(dialog).findByLabelText("FX_KEY"), first);
    await page.user.type(within(dialog).getByLabelText("FX_ACCOUNT"), second);
    await page.user.click(within(dialog).getByRole("button", { name: "저장" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "exchange-rate 키 넣기" }),
      ).toBeNull(),
    );
    expect(
      page.api.calls.find(({ path }) => path.endsWith(`${FX_ID}/key`))?.body,
    ).toEqual({
      fields: [
        { field_no: 1, value: first },
        { field_no: 4, value: second },
      ],
    });
  });

  test("whoever comes back later finds what still waits, without the last four", async () => {
    renderAt(
      PAGE,
      routes(() => json(500, {}), {
        [TODO]: () => json(200, todoOf(ADD)),
      }),
    );
    await screen.findByRole("heading", { name: "추가 설정 필요" });
    screen.getByRole("link", { name: "gateway 키 넣으러 가기" });
    expect(screen.queryByText(/••••/)).toBeNull();
    screen.getByRole("button", { name: "설정 파일 받기" });
  });
});

describe("the page's own guards", () => {
  test("[보안] a person without the permission has no menu row and reads nothing", async () => {
    const { api } = renderAt(
      PAGE,
      routes(() => json(500, {}), {
        "GET /v1/auth/me": () => json(200, memberMe()),
      }),
    );
    await waitFor(() =>
      expect(document.querySelector('[data-status="forbidden"]') !== null).toBe(
        true,
      ),
    );
    expect(
      screen.queryByRole("link", { name: "설정 내보내기·가져오기" }),
    ).toBeNull();
    expect(
      api.calls.filter(({ path }) => path.includes("/installation/settings/")),
    ).toEqual([]);
  });

  for (const [locale, says, more, places] of [
    [
      "ko",
      /그 안에 키가 있으면 파일에도 들어갑니다/,
      "확인할 곳",
      /가짜 키의 앞부분/,
    ],
    [
      "en",
      /A key written in one goes into the file too/,
      "What to check",
      /fake key prefix/,
    ],
    [
      "ja",
      /その中にキーがあれば、ファイルにも入ります/,
      "確認する所",
      /偽のキーの先頭部分/,
    ],
  ] as const) {
    test(`it says what goes into the file as written, in ${locale}`, async () => {
      renderAt(
        PAGE,
        routes(() => json(500, {})),
        locale,
      );
      const said = await screen.findByText(says);
      // Which places to look at opens under it; that a key can be in the file
      // is never behind the fold.
      expect(said.closest("details") === null).toBe(true);
      const where = screen.getByText(places).closest("details");
      expect(where?.open).toBe(false);
      expect(where?.querySelector("summary")?.textContent).toBe(more);
    });
  }

  for (const [locale, says] of [
    ["ko", /가져온 설치에서 다시 넣습니다/],
    ["en", /Enter them again on the installation that imports the file/],
    ["ja", /取り込んだインストール環境で入力し直します/],
  ] as const) {
    test(`it says the keys are entered again, in ${locale}`, async () => {
      renderAt(
        PAGE,
        routes(() => json(500, {})),
        locale,
      );
      await screen.findByText(says);
    });
  }

  test("every setting a file carries has a name here", () => {
    const moved = Object.values(contracts)
      .filter(
        (group): group is Record<string, SettingDefinition> =>
          typeof group === "object" &&
          group !== null &&
          Object.values(group).some(
            (one) =>
              (one as { kind?: unknown } | null)?.kind === "value" &&
              "move" in (one as object),
          ),
      )
      .flatMap((group) => Object.values(group))
      .filter(({ move }) => move.file)
      .map(({ id }) => id);
    // The groups the search must have met, so an empty one cannot pass.
    for (const group of [WORKSPACE_SETTINGS, SIGN_IN_SETTINGS, MEMORY_SETTINGS])
      expect(moved).toEqual(
        expect.arrayContaining(
          Object.values(group)
            .filter(({ move }) => move.file)
            .map(({ id }) => id),
        ),
      );
    expect(
      [...new Set(moved)].filter((id) => !isMessageKey(`setting.${id}.name`)),
    ).toEqual([]);
  });
});
