import { describe, expect, test } from "bun:test";
import type { EgressDestination } from "@werft-ai/contracts";
import {
  refusalNote,
  refusedFrom,
  setupUser,
} from "@werft-ai/ui/test-support/dom";
import { agentServer } from "../test-support/fake-agents.ts";
import {
  apiError,
  json,
  me,
  memberMe,
  USER_ID,
} from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";
import { presetRows, savedTwin } from "./network-access-presets.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const PAGE = "/settings/workspace/network-access";
const LIST = "/v1/workspace/egress-destinations";
const AGENT = crypto.randomUUID();
const READ_ONLY = ["GET", "HEAD", "OPTIONS"];

function destination(over: Partial<EgressDestination>): EgressDestination {
  return {
    id: crypto.randomUUID(),
    agent_id: null,
    host: "api.example.com",
    port: 443,
    network: "public",
    methods: READ_ONLY as EgressDestination["methods"],
    path_patterns: [],
    created_by: { user_id: USER_ID, display_name: "Owner" },
    created_at: "2026-12-01T09:00:00.000Z",
    ...over,
  };
}

type Call = {
  readonly method: string;
  readonly path: string;
  readonly body?: unknown;
};

const routes = (
  items: readonly EgressDestination[],
  signedIn = me(),
): Record<string, (request: Request) => Response | Promise<Response>> => ({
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
  // Echoes the row back as saved.
  [`POST ${LIST}`]: async (request) => {
    const body = (await request.clone().json()) as {
      host: string;
      port: number;
      agent_id?: string;
      methods?: EgressDestination["methods"];
    };
    return json(
      201,
      destination({
        host: body.host,
        port: body.port,
        agent_id: body.agent_id ?? null,
        methods: body.methods ?? null,
      }),
    );
  },
});

const posts = (calls: readonly Call[]) =>
  calls
    .filter((call) => call.method === "POST" && call.path === LIST)
    .map((call) => call.body);

const pendingList = () => screen.findByRole("list", { name: "저장 전 항목" });

async function importSets(names: readonly string[], scope?: string) {
  const user = await setupUser();
  await user.click(
    await screen.findByRole("button", { name: "개발 패키지 묶음 가져오기" }),
  );
  const dialog = await screen.findByRole("dialog", {
    name: "개발 패키지 묶음 가져오기",
  });
  for (const name of names) {
    await user.click(within(dialog).getByRole("checkbox", { name }));
  }
  if (scope !== undefined) {
    const select = within(dialog).getByLabelText("적용 대상");
    await within(select).findByRole("option", { name: "backend-fixer" });
    await user.selectOptions(select, scope);
  }
  await user.click(within(dialog).getByRole("button", { name: "표에 넣기" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBe(null));
  return user;
}

describe("허용 주소 [개발 패키지 묶음 가져오기]", () => {
  test("패키지 레지스트리 묶음은 없고, 남은 묶음에는 새 버전을 기다리는 기간이 적용되지 않는다는 말이 붙는다", async () => {
    renderAt(PAGE, routes([]));
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "개발 패키지 묶음 가져오기" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "개발 패키지 묶음 가져오기",
    });
    expect(within(dialog).getAllByRole("checkbox")).toHaveLength(1);
    within(dialog).getByRole("checkbox", { name: "GitHub downloads" });
    within(dialog).getByText(/새 버전을 기다리는 기간이 적용되지 않습니다/);
  });

  test("다른 탭에서 가져와도 허용 주소 탭으로 옮겨 저장 전 줄을 보인다", async () => {
    renderAt(`${PAGE}?tab=web`, routes([]));
    await importSets(["GitHub downloads"]);
    expect(within(await pendingList()).getAllByRole("listitem")).toHaveLength(
      2,
    );
    expect(
      screen
        .getByRole("tab", { name: "허용 주소" })
        .getAttribute("aria-selected"),
    ).toBe("true");
  });

  test("[보안] 고른 묶음의 주소가 '저장 전' 줄로 들어오고, 이때 서버에는 아무것도 보내지 않는다", async () => {
    const { api } = renderAt(PAGE, routes([]));
    await screen.findByText("허용한 주소가 없습니다.");
    await importSets(["GitHub downloads"]);
    const rows = within(await pendingList()).getAllByRole("listitem");
    expect(rows.map((row) => row.querySelector("code")?.textContent)).toEqual([
      "codeload.github.com:443",
      "*.githubusercontent.com:443",
    ]);
    expect(rows[0]?.textContent).toContain("저장 전");
    expect(rows[0]?.textContent).toContain("묶음: GitHub downloads");
    expect(rows[0]?.textContent).toContain("워크스페이스 전체");
    expect(posts(api.calls)).toEqual([]);
    // The saved table is still empty: nothing is open.
    expect(screen.getByText("허용한 주소가 없습니다.")).toBeDefined();
  });

  test("뺀 줄은 보내지 않고, 고친 줄은 고친 값으로, 남은 줄만 묶음 이름과 함께 저장한다", async () => {
    const { api } = renderAt(PAGE, routes([]));
    const user = await importSets(["GitHub downloads"], AGENT);
    await user.click(
      await screen.findByRole("button", {
        name: "*.githubusercontent.com:443 빼기",
      }),
    );
    await user.click(
      screen.getByRole("button", { name: "codeload.github.com:443 고치기" }),
    );
    const edit = await screen.findByRole("dialog", {
      name: "저장 전 항목 수정",
    });
    const port = within(edit).getByLabelText("포트");
    await user.clear(port);
    await user.type(port, "8443");
    await user.click(within(edit).getByRole("button", { name: "고치기" }));
    expect(posts(api.calls)).toEqual([]);
    await user.click(screen.getByRole("button", { name: "저장 (1줄)" }));
    expect(
      await screen.findByText(
        "1줄을 저장했습니다. 길게는 5초 뒤 새 연결부터 열립니다.",
      ),
    ).toBeDefined();
    expect(posts(api.calls)).toEqual([
      {
        host: "codeload.github.com",
        port: 8443,
        agent_id: AGENT,
        methods: READ_ONLY,
        preset: "github_content",
      },
    ]);
    expect(screen.queryByRole("list", { name: "저장 전 항목" })).toBe(null);
  });

  test("[보안] 저장할 수 없는 줄은 까닭과 함께 남고, 나머지 줄의 저장은 막지 않는다", async () => {
    const base = routes([]);
    const { api } = renderAt(PAGE, {
      ...base,
      [`POST ${LIST}`]: async (request: Request) => {
        const body = (await request.clone().json()) as { host: string };
        return body.host === "codeload.github.com"
          ? apiError(400, "BAD_REQUEST", "refused", false, {
              reason_code: "credential_route_host",
            })
          : (base[`POST ${LIST}`] as (r: Request) => Promise<Response>)(
              request,
            );
      },
    } as never);
    const user = await importSets(["GitHub downloads"]);
    await user.click(await screen.findByRole("button", { name: "저장 (2줄)" }));
    expect(
      await screen.findByText(
        "1줄을 저장했고 1줄은 저장하지 못했습니다. 줄마다 까닭을 확인하세요.",
      ),
    ).toBeDefined();
    expect(posts(api.calls)).toEqual([
      {
        host: "codeload.github.com",
        port: 443,
        methods: READ_ONLY,
        preset: "github_content",
      },
      {
        host: "*.githubusercontent.com",
        port: 443,
        methods: READ_ONLY,
        preset: "github_content",
      },
    ]);
    const rows = within(await pendingList()).getAllByRole("listitem");
    expect(rows.length).toBe(1);
    expect(rows[0]?.textContent).toContain("codeload.github.com:443");
    expect(rows[0]?.textContent).toContain(
      "에이전트는 그 길로만 닿으므로 허용 주소에 넣을 수 없습니다.",
    );
  });

  test("저장하는 동안 다른 것을 눌러도, 저장하지 못했다는 말은 [저장]에서 온 것으로 뜬다", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((open) => {
      release = open;
    });
    renderAt(PAGE, {
      ...routes([]),
      [`POST ${LIST}`]: async () => {
        await gate;
        return apiError(500, "INTERNAL", "x");
      },
    });
    const user = await importSets(["GitHub downloads"]);
    const save = await screen.findByRole("button", { name: "저장 (2줄)" });
    await user.click(save);
    await user.click(screen.getAllByRole("tab").at(0) ?? expect.unreachable());
    release();
    await refusalNote();
    expect(refusedFrom() === save).toBe(true);
  });

  test("Werft가 이미 연다는 안내가 붙은 201도 저장으로 세고, 그 줄을 저장 전 목록에서 뺀다", async () => {
    const saved: EgressDestination[] = [];
    renderAt(PAGE, {
      ...routes([]),
      [`GET ${LIST}`]: () => json(200, { items: saved }),
      [`POST ${LIST}`]: async (request: Request) => {
        const body = (await request.clone().json()) as { host: string };
        const row = destination({
          host: body.host,
          notice: "credential_route",
        });
        saved.push(row);
        return json(201, row);
      },
    } as never);
    const user = await importSets(["GitHub downloads"]);
    await user.click(await screen.findByRole("button", { name: "저장 (2줄)" }));
    await screen.findByText(
      "2줄을 저장했습니다. 길게는 5초 뒤 새 연결부터 열립니다.",
    );
    expect(screen.queryByRole("list", { name: "저장 전 항목" })).toBe(null);
    expect(screen.queryByText(/저장하지 못했습니다/)).toBe(null);
  });

  test("표에 이미 있는 같은 줄은 '이미 있음'으로 보이고 저장하지 않는다", async () => {
    const { api } = renderAt(
      PAGE,
      routes([destination({ host: "codeload.github.com" })]),
    );
    const user = await importSets(["GitHub downloads"]);
    const rows = within(await pendingList()).getAllByRole("listitem");
    const status = (row: HTMLElement | undefined) => {
      const text = row?.querySelector("[data-slot=status-text]");
      return [text?.textContent, text?.getAttribute("data-status")];
    };
    expect(status(rows[0])).toEqual(["이미 있음", "done"]);
    expect(status(rows[1])).toEqual(["저장 전", "wait"]);
    await user.click(screen.getByRole("button", { name: "저장 (1줄)" }));
    await screen.findByText(
      "1줄을 저장했습니다. 길게는 5초 뒤 새 연결부터 열립니다.",
    );
    expect(posts(api.calls)).toEqual([
      {
        host: "*.githubusercontent.com",
        port: 443,
        methods: READ_ONLY,
        preset: "github_content",
      },
    ]);
  });

  test("모두 버리기는 아무것도 보내지 않고 저장 전 줄을 없앤다", async () => {
    const { api } = renderAt(PAGE, routes([]));
    const user = await importSets(["GitHub downloads"]);
    await pendingList();
    await user.click(screen.getByRole("button", { name: "모두 버리기" }));
    expect(screen.queryByRole("list", { name: "저장 전 항목" })).toBe(null);
    expect(posts(api.calls)).toEqual([]);
  });

  test("[보안] workspace.manage가 없는 member(에이전트 관리자 포함)에게는 개발 패키지 묶음 가져오기가 없다", async () => {
    renderAt(PAGE, routes([], memberMe()));
    expect(
      await screen.findByText("이 화면을 볼 권한이 없습니다"),
    ).toBeDefined();
    expect(
      screen.queryByRole("button", { name: "개발 패키지 묶음 가져오기" }),
    ).toBe(null);
  });
});

describe("저장 전 줄의 '이미 있음'은 범위·주소·규칙이 모두 같은 저장된 줄만", () => {
  const codeload = (agentId: string | null) => {
    const row = presetRows(["github_content"], agentId)[0];
    if (row === undefined) throw new Error("the GitHub set has no rows");
    return row;
  };
  const saved = destination({ host: "codeload.github.com" });

  test("같은 범위·주소·메서드·경로면 이미 있음이고, 고친 host의 대소문자·공백은 따지지 않는다", () => {
    expect(savedTwin(codeload(null), [saved])).toBe(saved);
    expect(
      savedTwin({ ...codeload(null), host: " CodeLoad.GitHub.COM " }, [saved]),
    ).toBe(saved);
  });

  test("일곱 메서드 전부로 고친 줄은 메서드를 걸지 않은 저장 줄과 같다", () => {
    const open = destination({ host: "codeload.github.com", methods: null });
    const all = {
      ...codeload(null),
      rules: { choice: "all", custom: [], patterns: "" },
    } as const;
    expect(savedTwin(all, [open])).toBe(open);
    expect(savedTwin(all, [saved])).toBe(undefined);
  });

  test("[보안] 워크스페이스 줄이 있어도 에이전트 범위로 가져온 같은 주소는 이미 있음이 아니다", () => {
    expect(savedTwin(codeload(AGENT), [saved])).toBe(undefined);
  });

  test("[보안] 메서드·포트·경로가 하나라도 다르면 이미 있음이 아니다", () => {
    for (const other of [
      destination({ host: "codeload.github.com", methods: ["GET"] }),
      destination({ host: "codeload.github.com", methods: null }),
      destination({ host: "codeload.github.com", port: 8443 }),
      destination({
        host: "codeload.github.com",
        path_patterns: ["/simple/**"],
      }),
    ]) {
      expect(savedTwin(codeload(null), [other])).toBe(undefined);
    }
  });
});
