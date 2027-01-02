import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type AgentWorkspaceMcpServer,
  GOOGLE_DRIVE_MCP,
  type McpFolder,
  SERVICE_ACCOUNT_KEY_FILE_MAX,
  type WorkspaceMcpServerList,
} from "@werft-ai/contracts";
import { refusalNote, setupUser } from "@werft-ai/ui/test-support/dom";
import { AGENT_ID, agentServer } from "../test-support/fake-agents.ts";
import {
  apiError,
  json,
  me,
  memberMe,
  USER_ID,
} from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { cleanup, renderAt, screen, waitFor, within } = await appHarness();

type Server = WorkspaceMcpServerList["items"][number];
type Connection = Partial<Server["connection"]>;

const PAGE = "/settings/workspace/mcp-servers";
const LIST = "/v1/workspace/mcp-servers";
const DRIVE = randomUUID();
const AT = "2026-12-20T01:00:00.000Z";
const OWNER = { user_id: USER_ID, display_name: "정서윤" };
const EMAIL = "werft@project.example.com";
const AUTHORIZE = "https://auth.example.com/authorize?state=s1";

const drive = (
  over: Partial<Server> = {},
  connection: Connection = {},
): Server => ({
  id: DRIVE,
  name: GOOGLE_DRIVE_MCP.name,
  url: GOOGLE_DRIVE_MCP.url,
  icon: { kind: "brand", brand: "google_drive" },
  auth_kind: "oauth",
  accepted_auth_kinds: ["oauth"],
  redirect_uri: `https://console.test${PAGE}/${DRIVE}/callback`,
  oauth: {
    issuer: "https://accounts.google.com",
    scope: GOOGLE_DRIVE_MCP.scope,
    client_registration: "manual",
    client_id: null,
    has_client_secret: false,
    dcr_supported: false,
  },
  bearer: null,
  connection: {
    state: "none",
    reauth_reason: null,
    connected_by: null,
    connected_at: null,
    granted_scope: null,
    access_expires_at: null,
    ...connection,
  },
  tool_default: "allow_all",
  tools: [],
  tools_skipped: 0,
  tools_read_at: null,
  default_install: true,
  created_by: OWNER,
  created_at: AT,
  agents: [],
  connection_layers: ["workspace", "agent", "user"],
  ...over,
});
/** A server as a write answers it: only the list says which agents use it. */
const alone = ({ agents: _, ...server }: Server) => server;
const ready = (connection: Connection = {}) => {
  const server = drive({}, connection);
  return {
    ...server,
    oauth: server.oauth && {
      ...server.oauth,
      client_id: "client-1",
      has_client_secret: true,
    },
  };
};
const withKey: Connection = {
  state: "active",
  connected_by: OWNER,
  connected_at: AT,
  account: { email: EMAIL, service_account: true },
};
const workspace = (items: () => readonly Server[]) => ({
  "GET /v1/auth/me": () => json(200, me()),
  [`GET ${LIST}`]: () => json(200, { items: items() }),
});
const writes = <C extends { readonly method: string }>(calls: readonly C[]) =>
  calls.filter((call) => call.method !== "GET");
const press = async (within_: HTMLElement, name: string | RegExp) =>
  (await setupUser()).click(within(within_).getByRole("button", { name }));
const dialog = (name: string) => screen.findByRole("dialog", { name });
const page = async (name = "Google Drive") => {
  await screen.findByRole("heading", { level: 1, name });
  return screen.getByRole("main");
};
/** A key file as the console sees one: its text goes out unread. */
const keyFile = (text: string) =>
  new File([text], "key.json", { type: "application/json" });

describe("Google Drive 등록", () => {
  test("picking it registers the one line, allows its tools and opens its page", async () => {
    let items: Server[] = [];
    const { api, history } = renderAt(PAGE, {
      ...workspace(() => items),
      [`POST ${LIST}`]: () => {
        items = [drive({ tool_default: "read_only" })];
        return json(201, alone(items[0] as Server));
      },
      [`PUT ${LIST}/${DRIVE}/tools`]: () => {
        items = [drive()];
        return json(200, { server: alone(drive()), receipt_id: randomUUID() });
      },
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "서버 등록" }));
    await press(await dialog("MCP 서버 등록"), "Google Drive");
    await page();
    expect(history.location.pathname).toBe(`${PAGE}/${DRIVE}`);
    const { name, url, scope } = GOOGLE_DRIVE_MCP;
    expect(writes(api.calls).map(({ path, body }) => [path, body])).toEqual([
      [LIST, { name, url, scope, auth_kind: "oauth" }],
      [
        `${LIST}/${DRIVE}/tools`,
        {
          tool_default: "allow_all",
          tool_choices: {},
          expected_tool_default: "read_only",
          expected_tool_choices: {},
        },
      ],
    ]);
  });

  test("registered once, it cannot be picked again under any name", async () => {
    const { api } = renderAt(
      PAGE,
      workspace(() => [drive({ name: "files" })]),
    );
    const user = await setupUser();
    await screen.findByRole("link", { name: "files" });
    await user.click(screen.getByRole("button", { name: "서버 등록" }));
    const pick = await dialog("MCP 서버 등록");
    const row = within(pick).getByRole("button", { name: "Google Drive" });
    expect(row.closest("li")?.textContent).toContain("이미 등록했습니다.");
    await user.click(row);
    expect(writes(api.calls)).toEqual([]);
  });

  test("a refused registration says why in the window", async () => {
    renderAt(PAGE, {
      ...workspace(() => []),
      [`POST ${LIST}`]: () =>
        apiError(400, "BAD_REQUEST", "refused", false, {
          reason_code: "console_origin_unset",
        }),
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "서버 등록" }));
    const pick = await dialog("MCP 서버 등록");
    await press(pick, "Google Drive");
    expect((await refusalNote()).textContent).toMatch(
      /콘솔 주소\(CONSOLE_ORIGIN\)/,
    );
  });

  test("a server only named like it gets letters, and a page like any other's", async () => {
    renderAt(
      PAGE,
      workspace(() => [
        drive({ url: "https://drive.example.com/mcp", icon: undefined }),
      ]),
    );
    const link = await screen.findByRole("link", { name: "google-drive" });
    const mark = link.closest("tr")?.querySelector("[data-slot=service-mark]");
    expect(mark?.getAttribute("data-kind")).toBe("letters");
    await (await setupUser()).click(link);
    const main = await page("google-drive");
    expect(within(main).queryByText("Google 로그인")).toBeNull();
  });
});

describe("Google 로그인 준비", () => {
  test("it shows what to copy, sends the client once and never shows its secret again", async () => {
    let server = drive();
    const { api, history, services } = renderAt(`${PAGE}/${DRIVE}`, {
      ...workspace(() => [server]),
      [`PUT ${LIST}/${DRIVE}/oauth-client`]: () => {
        server = ready();
        return json(200, alone(server));
      },
    });
    const user = await setupUser();
    await press(await page(), "Google 로그인: 준비하기");
    const setup = await page("Google 로그인 준비");
    expect(setup.textContent).toContain(server.redirect_uri as string);
    expect(setup.textContent).toContain(GOOGLE_DRIVE_MCP.scope);
    for (const description of [
      "추가할 범위",
      "승인된 리디렉션 URI에 넣을 주소",
    ])
      expect(
        within(setup).getByRole("button", { name: "복사", description }),
      ).toBeTruthy();
    const password = randomUUID();
    const id = within(setup).getByLabelText("클라이언트 ID");
    await user.type(id, "client-1");
    const typed = setup.querySelector<HTMLInputElement>(
      'input[name="client_secret"]',
    );
    expect(typed?.type).toBe("password");
    await user.type(typed as HTMLElement, password);
    await press(setup, "저장");
    expect(
      await screen.findByText(/Google 로그인을 준비했습니다/),
    ).toBeTruthy();
    expect(history.location.pathname).toBe(`${PAGE}/${DRIVE}`);
    expect(writes(api.calls).map(({ body }) => body)).toEqual([
      { client_id: "client-1", client_secret: password },
    ]);
    expect(services.queryClient.getMutationCache().getAll()).toEqual([]);
    await press(await page(), "Google 로그인: 변경");
    const again = await page("Google 로그인 준비");
    expect(
      within(again).getByText(/지금 Google 로그인으로 연결한/),
    ).toBeTruthy();
    expect(
      again.querySelector<HTMLInputElement>('input[name="client_secret"]')
        ?.value,
    ).toBe("");
  });

  test("another server has no such page", async () => {
    renderAt(
      `${PAGE}/${DRIVE}/sign-in`,
      workspace(() => [drive({ name: "wiki", icon: undefined })]),
    );
    await screen.findByRole("heading", { name: /찾을 수 없/ });
    expect(screen.queryByLabelText("클라이언트 ID")).toBeNull();
  });
});

describe("Google Drive의 워크스페이스 계정", () => {
  test("signing in goes to the setup until it is done, then to Google", async () => {
    let server = drive();
    const { history, left } = renderAt(`${PAGE}/${DRIVE}`, {
      ...workspace(() => [server]),
      [`POST ${LIST}/${DRIVE}/oauth/start`]: () =>
        json(200, { authorization_url: AUTHORIZE, expires_at: AT }),
    });
    await press(await page(), "워크스페이스: 계정 연결");
    const first = await dialog("워크스페이스 계정 연결");
    expect(first.textContent).toContain("먼저 준비가 필요합니다.");
    await press(first, "Google로 로그인");
    await page("Google 로그인 준비");
    expect(left).toEqual([]);
    server = ready();
    await press(screen.getByRole("main"), "취소");
    await waitFor(() =>
      expect(history.location.pathname).toBe(`${PAGE}/${DRIVE}`),
    );
    await screen.findByText("client-1");
    await press(await page(), "워크스페이스: 계정 연결");
    await press(await dialog("워크스페이스 계정 연결"), "Google로 로그인");
    await waitFor(() => expect(left).toEqual([AUTHORIZE]));
  });

  test("a key connects, then the folders are looked at until they show", async () => {
    let server = drive();
    let folders: string[] = [];
    const { api, services } = renderAt(`${PAGE}/${DRIVE}`, {
      ...workspace(() => [server]),
      [`PUT ${LIST}/${DRIVE}/service-account`]: () => {
        server = drive({}, withKey);
        return json(200, alone(server));
      },
      [`GET ${LIST}/${DRIVE}/folders`]: () =>
        json(200, { folders, more: false }),
    });
    const user = await setupUser();
    await press(await page(), "워크스페이스: 계정 연결");
    await press(await dialog("워크스페이스 계정 연결"), "서비스 계정");
    const form = await dialog("서비스 계정 연결");
    const next = within(form).getByRole("button", { name: "다음" });
    // Nothing goes out before a file is there.
    await user.click(next);
    expect(writes(api.calls)).toEqual([]);
    const text = JSON.stringify({ any: randomUUID() });
    await user.upload(
      form.querySelector('input[type="file"]') as HTMLInputElement,
      keyFile(text),
    );
    expect(await within(form).findByText("고른 파일: key.json")).toBeTruthy();
    await user.click(next);
    const share = await dialog("폴더 공유");
    expect(await within(share).findByText(EMAIL)).toBeTruthy();
    expect(
      await within(share).findByText(/아직 보이는 폴더가 없습니다/),
    ).toBeTruthy();
    // Seeing none is not a failure.
    expect(within(share).queryByRole("alert")).toBeNull();
    folders = ["회의록", "회의록", "분기 보고"];
    await press(share, "다시 확인");
    const seen = await within(share).findByRole("list", {
      name: "보이는 폴더",
    });
    expect(
      within(seen)
        .getAllByRole("listitem")
        .map((row) => row.textContent),
    ).toEqual(folders);
    await press(share, "완료");
    expect(
      await screen.findByText(`${EMAIL} 계정을 연결했습니다.`),
    ).toBeTruthy();
    expect(writes(api.calls).map(({ body }) => body)).toEqual([{ key: text }]);
    expect(services.queryClient.getMutationCache().getAll()).toEqual([]);
  });

  test("a file too big for a key is not sent, and a refused key keeps the window", async () => {
    const { api } = renderAt(`${PAGE}/${DRIVE}`, {
      ...workspace(() => [drive()]),
      [`PUT ${LIST}/${DRIVE}/service-account`]: () =>
        apiError(400, "BAD_REQUEST", "refused", false, {
          reason_code: "service_account_key_invalid",
        }),
    });
    const user = await setupUser();
    await press(await page(), "워크스페이스: 계정 연결");
    await press(await dialog("워크스페이스 계정 연결"), "서비스 계정");
    const form = await dialog("서비스 계정 연결");
    const input = form.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(
      input,
      keyFile("0".repeat(SERVICE_ACCOUNT_KEY_FILE_MAX + 1)),
    );
    expect(await screen.findByText(/너무 큽니다/)).toBeTruthy();
    await press(form, "다음");
    expect(writes(api.calls)).toEqual([]);
    await user.upload(input, keyFile("{}"));
    await press(form, "다음");
    await waitFor(() => expect(writes(api.calls)).toHaveLength(1));
    expect((await refusalNote()).textContent).not.toBe("");
    expect(form.isConnected).toBe(true);
  });

  test("its row opens the account, and disconnecting counts what stands on it", async () => {
    let server = drive({}, withKey);
    const { api } = renderAt(`${PAGE}/${DRIVE}`, {
      ...workspace(() => [server]),
      [`GET ${LIST}/${DRIVE}/impact`]: () =>
        json(200, { agents: 3, channels: 7, routines: 2 }),
      [`POST ${LIST}/${DRIVE}/disconnect`]: () => {
        server = drive();
        return json(200, { server: alone(server), revoked: null });
      },
    });
    const main = await page();
    expect(main.textContent).toContain(EMAIL);
    // What the list leaves out on a phone.
    expect(main.textContent).toContain(GOOGLE_DRIVE_MCP.url);
    expect(main.textContent).toContain("워크스페이스 · 에이전트 · 개인");
    await press(main, "워크스페이스");
    const account = await dialog("워크스페이스");
    expect(account.textContent).toContain("서비스 계정");
    expect(account.textContent).toContain("정서윤");
    await press(account, "연결 해제");
    const confirm = await screen.findByRole("dialog");
    expect(
      await within(confirm).findByText(
        "영향받는 곳: 에이전트 3개, 채널 7개, 루틴 2개",
      ),
    ).toBeTruthy();
    expect(writes(api.calls)).toEqual([]);
    const buttons = within(confirm).getAllByRole("button");
    await (await setupUser()).click(buttons.at(-1) as HTMLElement);
    await waitFor(() =>
      expect(writes(api.calls).map(({ path }) => path)).toEqual([
        `${LIST}/${DRIVE}/disconnect`,
      ]),
    );
    expect(
      await screen.findByRole("button", { name: "워크스페이스: 계정 연결" }),
    ).toBeTruthy();
  });

  test("without slides tools it says which two APIs to turn on, and with them nothing", async () => {
    const tool = (name: string): Server["tools"][number] => ({
      name,
      description: null,
      read_only: true,
      choice: null,
      allowed: true,
    });
    for (const [names, says] of [
      [["search_files"], true],
      [["search_files", "read_presentation"], false],
    ] as const) {
      const { api } = renderAt(`${PAGE}/${DRIVE}`, {
        ...workspace(() => [drive({ tools: names.map(tool) }, withKey)]),
        [`GET ${LIST}/${DRIVE}/default-folder`]: () =>
          json(200, { folder: null }),
        [`POST ${LIST}/${DRIVE}/tools/refresh`]: () =>
          json(200, alone(drive({}, withKey))),
      });
      const main = await page();
      const line = within(main).queryByText("발표 자료를 쓰려면");
      expect(line !== null).toBe(says);
      if (says) {
        const link = within(main).getByRole("link", { name: /API 켜기/ });
        expect(new URL(link.getAttribute("href") ?? "").search).toBe(
          "?apiid=slidesmcp.googleapis.com,slides.googleapis.com",
        );
        await press(main, /도구 다시 읽기/);
        await waitFor(() =>
          expect(writes(api.calls).map(({ path }) => path)).toEqual([
            `${LIST}/${DRIVE}/tools/refresh`,
          ]),
        );
      }
      cleanup();
    }
  });

  test("a stopped account says who can bring it back, and no other takes its place", async () => {
    renderAt(
      `${PAGE}/${DRIVE}`,
      workspace(() => [
        drive(
          {},
          { ...withKey, state: "needs_reauth", reauth_reason: "invalid_grant" },
        ),
      ]),
    );
    expect((await page()).textContent).toContain(
      "오너가 다시 연결할 때까지 이 계정을 쓰던 채널에서 Drive를 쓰지 못합니다.",
    );
  });
});

const folderOf = (name: string, over: Partial<McpFolder> = {}): McpFolder => ({
  id: `folder-${name}`,
  name,
  shared_drive: true,
  writable: true,
  readers: { anyone: false, domains: [], groups: [], people: 24 },
  ...over,
});

describe("기본 저장 폴더", () => {
  const FOLDER = `${LIST}/${DRIVE}/default-folder`;
  const CHOICES = `${LIST}/${DRIVE}/folder-choices`;
  const SALES = folderOf("영업");
  const ALL = folderOf("전사", {
    readers: {
      anyone: true,
      domains: ["example.com"],
      groups: ["기획"],
      people: 0,
    },
  });
  const UNREAD = folderOf("모름", { shared_drive: false, readers: null });
  const served = (
    folder: () => McpFolder | null,
    over: Record<string, () => Response> = {},
  ) => ({
    ...workspace(() => [drive({}, withKey)]),
    [`GET ${FOLDER}`]: () => json(200, { folder: folder() }),
    [`GET ${CHOICES}`]: () =>
      json(200, { folders: [SALES, ALL, UNREAD], more: true }),
    ...over,
  });
  const opened = async (button: RegExp) => {
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: button }).hasAttribute("disabled"),
      ).toBe(false),
    );
    await press(screen.getByRole("main"), button);
    return dialog("기본 저장 폴더");
  };

  test("each choice says who can see it, and picking one saves it over none", async () => {
    let folder: McpFolder | null = null;
    const { api } = renderAt(
      `${PAGE}/${DRIVE}`,
      served(() => folder, {
        [`PUT ${FOLDER}`]: () => {
          folder = SALES;
          return json(200, { folder, receipt_id: randomUUID() });
        },
      }),
    );
    const main = await page();
    expect(
      await within(main).findByText(
        "정하지 않았습니다. 표나 발표 자료를 부탁하면 파일로 줍니다.",
      ),
    ).toBeTruthy();
    const pick = await opened(/폴더 고르기/);
    const sales = await within(pick).findByRole("radio", { name: "영업" });
    for (const says of [
      "공유 드라이브 · 볼 수 있는 사람: 따로 추가한 24명(이 계정 포함)",
      "볼 수 있는 사람: 링크가 있는 누구나, example.com 모두, 기획 그룹",
      "누가 볼 수 있는지 읽지 못했습니다.",
      "폴더가 더 있습니다. 이름으로 찾으세요.",
    ])
      expect(pick.textContent).toContain(says);
    await (await setupUser()).click(sales);
    await press(pick, "저장");
    expect(
      await screen.findByText("영업 폴더를 기본 저장 폴더로 정했습니다."),
    ).toBeTruthy();
    expect(main.textContent).toContain(
      "영업. 공개 채널에서 부탁한 표, 문서, 발표 자료를 여기에 만듭니다.",
    );
    expect(main.textContent).toContain("따로 추가한 24명");
    expect(writes(api.calls).map(({ body }) => body)).toEqual([
      { folder_id: SALES.id, expected_folder_id: null },
    ]);
  });

  test("a search asks Google by name and keeps the one chosen in sight", async () => {
    const { api } = renderAt(
      `${PAGE}/${DRIVE}`,
      served(() => SALES, {
        [`GET ${CHOICES}`]: () => json(200, { folders: [], more: false }),
      }),
    );
    await page();
    const pick = await opened(/기본 저장 폴더: 변경/);
    await (await setupUser()).type(within(pick).getByRole("searchbox"), "회의");
    expect(
      await within(pick).findByText(/이 이름으로 새 파일을 만들 수 있는/),
    ).toBeTruthy();
    await waitFor(() =>
      expect(
        api.calls
          .filter(({ path }) => path === CHOICES)
          .map(({ search }) => new URLSearchParams(search).get("name")),
      ).toEqual([null, "회의"]),
    );
    expect(within(pick).getByRole("radio", { name: "영업" })).toBeTruthy();
  });

  test("changed by someone else since, it saves nothing and shows theirs", async () => {
    let folder: McpFolder | null = SALES;
    const { api } = renderAt(
      `${PAGE}/${DRIVE}`,
      served(() => folder, {
        [`PUT ${FOLDER}`]: () => {
          folder = ALL;
          return apiError(412, "VERSION_MISMATCH", "changed since");
        },
      }),
    );
    await page();
    const pick = await opened(/기본 저장 폴더: 변경/);
    const user = await setupUser();
    await user.click(within(pick).getByRole("radio", { name: "정하지 않음" }));
    await press(pick, "저장");
    expect((await refusalNote()).textContent).toContain("다른 사람이");
    await waitFor(() =>
      expect(
        within(pick)
          .getByRole("radio", { name: "전사" })
          .getAttribute("aria-checked"),
      ).toBe("true"),
    );
    expect(writes(api.calls).map(({ body }) => body)).toEqual([
      { folder_id: null, expected_folder_id: SALES.id },
    ]);
  });

  test("a folder the account lost, and one Google says nothing of, are told as that", async () => {
    for (const [folder, says] of [
      [
        folderOf("영업", { writable: false }),
        "이 계정으로는 이 폴더에 만들 수 없어 파일로 줍니다.",
      ],
      [
        folderOf("영업", { writable: null, readers: null }),
        "누가 볼 수 있는지 읽지 못했습니다.",
      ],
    ] as const) {
      renderAt(
        `${PAGE}/${DRIVE}`,
        served(() => folder),
      );
      const main = await page();
      await waitFor(() => expect(main.textContent).toContain(says));
      cleanup();
    }
  });
});

describe("에이전트의 Google Drive 계정", () => {
  const SERVERS = `/v1/agents/${AGENT_ID}/mcp/workspace-servers`;
  const TAB = `/agents/${AGENT_ID}?tab=mcp`;
  type Own = NonNullable<AgentWorkspaceMcpServer["agent_connection"]>;
  const line = (
    own: Partial<Own> = {},
    over: Partial<AgentWorkspaceMcpServer> = {},
  ): AgentWorkspaceMcpServer => ({
    server_id: DRIVE,
    name: GOOGLE_DRIVE_MCP.name,
    icon: { kind: "brand", brand: "google_drive" },
    on: true,
    state: "active",
    connected_by: OWNER,
    tool_count: 0,
    tool_default: "allow_all",
    tools: [],
    agent_connection: {
      allowed: true,
      accepted_auth_kinds: ["oauth"],
      state: "none",
      auth_kind: null,
      reauth_reason: null,
      bearer_last4: null,
      connected_by: null,
      connected_at: null,
      tool_count: null,
      ...own,
    },
    ...over,
  });
  const opened = async () => {
    const section = (
      await screen.findByRole("heading", { level: 2, name: "서버" })
    ).closest("section") as HTMLElement;
    // A stopped account's row comes open.
    const row = await within(section).findByRole("button", {
      name: /Google Drive/,
    });
    if (row.getAttribute("aria-expanded") === "false")
      await (await setupUser()).click(row);
    return section;
  };
  const agent = (items: () => readonly AgentWorkspaceMcpServer[]) => ({
    ...agentServer().routes,
    "GET /v1/auth/me": () => json(200, me()),
    [`GET ${SERVERS}`]: () => json(200, { items: items() }),
  });

  test("each state names the account in use, or who can connect one", async () => {
    for (const [item, ...says] of [
      [line(), "워크스페이스 계정을 쓰는 중"],
      [line({}, { state: "none" }), "연결한 계정이 없습니다"],
      [
        line({
          state: "active",
          account: { email: EMAIL, service_account: true },
        }),
        EMAIL,
        "공유받은 폴더만 봅니다",
      ],
      [
        // The workspace's own works, and is not used in its place.
        line({
          state: "needs_reauth",
          reauth_reason: "invalid_grant",
          account: { email: EMAIL, service_account: false },
        }),
        "다시 연결 필요",
        EMAIL,
        "Google 계정의 연결이 끊겼습니다",
        "에이전트 관리자나 오너가 다시 연결할 때까지",
      ],
    ] as const) {
      renderAt(
        TAB,
        agent(() => [item]),
      );
      const section = await opened();
      for (const text of says) expect(section.textContent).toContain(text);
      cleanup();
    }
  });

  test("who does not manage the agent is told it has an account, and not that Google kept which", async () => {
    renderAt(TAB, {
      ...agentServer({ actions: [] }).routes,
      [`GET ${SERVERS}`]: () =>
        json(200, { items: [line({ state: "active", auth_kind: "oauth" })] }),
      "GET /v1/auth/me": () => json(200, memberMe()),
      // In no team of the agent's, so not one of its managers.
      "GET /v1/my-teams": () => json(200, { items: [], next_cursor: null }),
    });
    const said = (await opened()).textContent;
    expect(said).toContain("에이전트 계정으로 연결됨");
    expect(said).not.toContain("알려 주지 않음");
    expect(said).not.toContain("Google 로그인");
  });

  test("its manager picks the agent account's own folder, and nobody else is shown one", async () => {
    const own = line({
      state: "active",
      auth_kind: "oauth",
      connected_at: AT,
      account: { email: EMAIL, service_account: true },
    });
    const folder = folderOf("배포");
    const base = `${SERVERS}/${DRIVE}`;
    const { api } = renderAt(TAB, {
      ...agent(() => [own]),
      [`GET ${base}/default-folder`]: () => json(200, { folder: null }),
      [`GET ${base}/folder-choices`]: () =>
        json(200, { folders: [folder], more: false }),
      [`PUT ${base}/default-folder`]: () =>
        json(200, { folder, receipt_id: randomUUID() }),
    });
    const section = await opened();
    await within(section).findByText(/^정하지 않았습니다/);
    await press(section, /폴더 고르기/);
    const pick = await dialog("기본 저장 폴더");
    await (await setupUser()).click(
      await within(pick).findByRole("radio", { name: "배포" }),
    );
    await press(pick, "저장");
    await waitFor(() =>
      expect(writes(api.calls).map(({ path }) => path)).toEqual([
        `${base}/default-folder`,
      ]),
    );
    cleanup();

    const { api: others } = renderAt(TAB, {
      ...agentServer({ actions: [] }).routes,
      [`GET ${SERVERS}`]: () => json(200, { items: [own] }),
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/my-teams": () => json(200, { items: [], next_cursor: null }),
    });
    expect((await opened()).textContent).not.toContain("기본 저장 폴더");
    expect(
      others.calls.filter(({ path }) => path.endsWith("/default-folder")),
    ).toEqual([]);
  });

  test("a key connects the agent's own, apart from the workspace's", async () => {
    let item = line();
    const { api } = renderAt(TAB, {
      ...agent(() => [item]),
      [`PUT ${SERVERS}/${DRIVE}/service-account`]: () => {
        item = line({
          state: "active",
          auth_kind: "oauth",
          account: { email: EMAIL, service_account: true },
        });
        return json(200, { servers: { items: [item] } });
      },
      [`GET ${SERVERS}/${DRIVE}/folders`]: () =>
        json(200, { folders: ["배포"], more: true }),
    });
    const user = await setupUser();
    await press(await opened(), "에이전트 계정 연결");
    await press(await dialog("에이전트 계정 연결"), "서비스 계정");
    const form = await dialog("서비스 계정 연결");
    await user.upload(
      form.querySelector('input[type="file"]') as HTMLInputElement,
      keyFile("{}"),
    );
    await press(form, "다음");
    const share = await dialog("폴더 공유");
    expect(await within(share).findByText("배포")).toBeTruthy();
    expect(within(share).getByText("이 밖에 더 있습니다.")).toBeTruthy();
    expect(within(share).getByText(EMAIL)).toBeTruthy();
    expect(writes(api.calls).map(({ path }) => path)).toEqual([
      `${SERVERS}/${DRIVE}/service-account`,
    ]);
  });

  test("a sign-in nobody has set up says who does, and does not start", async () => {
    const { api, left } = renderAt(
      TAB,
      agent(() => [line({ sign_in_ready: false })]),
    );
    await press(await opened(), "에이전트 계정 연결");
    const how = await dialog("에이전트 계정 연결");
    const google = within(how).getByRole("button", { name: "Google로 로그인" });
    expect(google.closest("li")?.textContent).toContain("오너가");
    await (await setupUser()).click(google);
    expect(screen.getByRole("dialog")).toBe(how);
    expect([writes(api.calls), left]).toEqual([[], []]);
  });

  test("a sign-in the agent will act as is confirmed before it leaves", async () => {
    const { left } = renderAt(TAB, {
      ...agent(() => [line({ sign_in_ready: true })]),
      [`POST ${SERVERS}/${DRIVE}/oauth/start`]: () =>
        json(200, { authorization_url: AUTHORIZE, expires_at: AT }),
    });
    await press(await opened(), "에이전트 계정 연결");
    await press(await dialog("에이전트 계정 연결"), "Google로 로그인");
    const confirm = await screen.findByRole("dialog", {
      name: /Google Drive/,
    });
    expect(left).toEqual([]);
    const buttons = within(confirm).getAllByRole("button");
    await (await setupUser()).click(buttons.at(-1) as HTMLElement);
    await waitFor(() => expect(left).toEqual([AUTHORIZE]));
  });
});
