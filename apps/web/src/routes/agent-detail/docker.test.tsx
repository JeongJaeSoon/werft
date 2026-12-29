import { expect, test } from "bun:test";
import type { RepositoryConfigStatus } from "@werft-ai/contracts";
import { DOCKER_ON_NOT_YET } from "@werft-ai/react/components";
import { refusalNote, setupUser } from "@werft-ai/ui/test-support/dom";
import { AGENT_ID, agentServer } from "../../test-support/fake-agents.ts";
import { apiError, json, me, memberMe } from "../../test-support/fake-api.ts";
import { appHarness } from "../../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();
const path = `/v1/agents/${AGENT_ID}`;
const page = `/agents/${AGENT_ID}?tab=settings`;
const ok = {
  outcome: "ok",
  checked_at: "2026-12-21T12:00:00Z",
  commit: "rev1234",
  line: null,
  wrong_name: false,
  docker: true,
} as const;

function routes({
  member = false,
  fail = false,
  legacy = false,
  configs = [{ repository: "acme/web", read: ok }],
}: {
  member?: boolean;
  fail?: boolean;
  legacy?: boolean;
  configs?: RepositoryConfigStatus[];
} = {}) {
  const server = agentServer(member ? { actions: [] } : {});
  const patches: unknown[] = [];
  let policy = legacy ? undefined : "repository";
  return {
    patches,
    api: {
      ...server.routes,
      "GET /v1/auth/me": () => json(200, member ? memberMe() : me()),
      "GET /v1/my-teams": () => json(200, { items: [], next_cursor: null }),
      [`GET ${path}`]: () => {
        const detail = server.detail();
        return json(200, {
          ...detail,
          agent: { ...detail.agent, docker_policy: policy },
          ...(legacy
            ? {}
            : { docker_available: !fail, repository_configs: configs }),
        });
      },
      [`PATCH ${path}`]: async (request: Request) => {
        const body = await request.clone().json();
        patches.push(body);
        if (fail) return apiError(403, "FORBIDDEN", "denied");
        policy = body.docker_policy;
        return server.routes[`PATCH ${path}`]?.(request) ?? json(500, {});
      },
    },
  };
}

const group = async () =>
  within(await screen.findByRole("group", { name: "Docker" }));

test("keyboard selection confirms blocking, cancels safely and saves only the two Docker policies", async () => {
  const { api, patches } = routes();
  renderAt(page, api);
  const choices = await group();
  expect(screen.getByText("켜짐 (acme/web 저장소의 설정 파일)")).toBeTruthy();
  const credentials = () =>
    screen.getByText(/그 세션의 도구는 세션 자격을 읽을 수 있습니다/);
  expect(credentials().closest("details")?.open).toBe(false);
  const follow = choices.getByRole("button", { name: "저장소 설정을 따름" });
  const block = choices.getByRole("button", { name: "막음" });
  const user = await setupUser();
  // The choice in use asks nothing and saves nothing.
  await user.click(follow);
  await user.tab();
  await user.keyboard("{Enter}");
  const dialog = await screen.findByRole("alertdialog");
  expect(dialog.textContent).toContain(
    "실행 중인 세션은 다음에 다시 열 때부터 Docker 없이 시작합니다.",
  );
  await user.click(within(dialog).getByRole("button", { name: "취소" }));
  expect(patches).toEqual([]);
  expect(follow.getAttribute("aria-pressed")).toBe("true");
  await user.click(block);
  await user.click(
    within(await screen.findByRole("alertdialog")).getByRole("button", {
      name: "막기",
    }),
  );
  await screen.findByText("꺼짐 (에이전트 관리자나 오너가 막음)");
  expect(credentials().closest("details")).toBeNull();
  expect(block.getAttribute("aria-pressed")).toBe("true");
  await waitFor(() => expect(follow.hasAttribute("disabled")).toBe(false));
  await user.click(follow);
  await screen.findByText("켜짐 (acme/web 저장소의 설정 파일)");
  expect(patches).toEqual([
    { docker_policy: "blocked" },
    { docker_policy: "repository" },
  ]);
});

test("a repository names the env lines no session can take", async () => {
  const { api } = routes({
    configs: [
      {
        repository: "acme/web",
        read: { ...ok, unusable_names: ["XDG_CONFIG_HOME", "PAGER"] },
      },
    ],
  });
  renderAt(page, api);
  await screen.findAllByText("이 이름은 쓸 수 없음: XDG_CONFIG_HOME, PAGER");
});

for (const [locale, said, off] of [
  ["ko", "그 세션의 도구는 세션 자격을 읽을 수 있습니다.", "꺼짐"],
  ["en", "its tools can read its session credentials.", "Off"],
  ["ja", "そのセッションのツールはセッションの認証情報を読めます。", "オフ"],
] as const) {
  test(`the choice says what a session with Docker can read, and right under its state that none starts yet, in ${locale}`, async () => {
    renderAt(page, routes({ fail: true }).api, locale);
    await group();
    // Before Docker is on, this is read without opening anything.
    expect(
      screen
        .getByText((text) => text.includes(said), { selector: "p" })
        .closest("details"),
    ).toBeNull();
    expect(document.body.textContent).toContain(
      `${off}${DOCKER_ON_NOT_YET[locale]}`,
    );
  });
}

test("a refused save keeps the old choice even when Docker is unavailable", async () => {
  const { api, patches } = routes({ fail: true });
  renderAt(page, api);
  const choices = await group();
  const user = await setupUser();
  const section = screen.getByText(DOCKER_ON_NOT_YET.ko).closest("section");
  if (!section) throw new Error("missing Docker section");
  await user.click(choices.getByRole("button", { name: "막음" }));
  await user.click(
    within(await screen.findByRole("alertdialog")).getByRole("button", {
      name: "막기",
    }),
  );
  await refusalNote();
  expect(patches).toEqual([{ docker_policy: "blocked" }]);
  // Behind the window, which stays up with the reason beside its button.
  expect(
    choices
      .getByRole("button", { name: "저장소 설정을 따름", hidden: true })
      .getAttribute("aria-pressed"),
  ).toBe("true");
});

test("a reader sees both choices locked and cannot patch the agent", async () => {
  const { api, patches } = routes({ member: true });
  renderAt(page, api);
  const choices = await group();
  await screen.findByText(/보기만 할 수 있습니다/);
  expect(
    choices.getAllByRole("button").map((el) => el.hasAttribute("disabled")),
  ).toEqual([true, true]);
  const user = await setupUser();
  await user.click(choices.getByRole("button", { name: "막음" }));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(patches).toEqual([]);
});

test("older agent responses default to following repositories without claiming a read", async () => {
  renderAt(page, routes({ legacy: true }).api);
  expect(
    (await group())
      .getByRole("button", { name: "저장소 설정을 따름" })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  expect(screen.getByText("저장소 설정을 확인할 수 없음")).toBeTruthy();
});

const reads: RepositoryConfigStatus["read"][] = [
  null,
  { ...ok, outcome: "absent", docker: null },
  ok,
  { ...ok, outcome: "invalid", line: 12, docker: false },
  { ...ok, outcome: "invalid", line: 12, docker: null },
  { ...ok, outcome: "unreachable" },
  { ...ok, outcome: "unreachable", docker: null },
  { ...ok, outcome: "unknown_version" },
  { ...ok, outcome: "absent", docker: null, wrong_name: true },
];
for (const [locale, list, labels] of [
  [
    "ko",
    "저장소별 설정",
    [
      "아직 읽지 않음",
      "설정 파일 없음",
      "설정 사용 중 · rev1234 · ",
      "설정 파일이 잘못됨(12행). 앞 설정을 쓰는 중",
      "설정 파일이 잘못됨(12행). 기본 환경을 쓰는 중",
      "설정을 읽지 못함. 앞 설정을 쓰는 중",
      "설정을 읽지 못함. 기본 환경을 쓰는 중",
      "이 Werft가 모르는 버전입니다",
      "파일 이름을 config.yaml로 바꿔 주세요",
    ],
  ],
  [
    "en",
    "Repository settings",
    [
      "Not read yet",
      "No configuration file",
      "Using configuration · rev1234 · ",
      "Invalid configuration file (line 12). Using the previous configuration",
      "Invalid configuration file (line 12). Using the default environment",
      "Could not read the configuration. Using the previous configuration",
      "Could not read the configuration. Using the default environment",
      "This version of Werft does not recognize the file version",
      "Rename the file to config.yaml",
    ],
  ],
  [
    "ja",
    "リポジトリごとの設定",
    [
      "まだ読み込んでいません",
      "設定ファイルなし",
      "設定を使用中 · rev1234 · ",
      "設定ファイルに誤りがあります（12 行目）。前の設定を使用中",
      "設定ファイルに誤りがあります（12 行目）。既定の環境を使用中",
      "設定を読み込めませんでした。前の設定を使用中",
      "設定を読み込めませんでした。既定の環境を使用中",
      "この Werft では認識できないバージョンです",
      "ファイル名を config.yaml に変更してください",
    ],
  ],
] as const) {
  test(`repository status and fallback for every read outcome in ${locale}`, async () => {
    const configs = reads.map((read, i) => ({
      repository: `acme/repo-${i}`,
      read,
    }));
    renderAt(page, routes({ configs }).api, locale);
    const rows = within(await screen.findByRole("table", { name: list }))
      .getAllByRole("row")
      .slice(1);
    expect(rows).toHaveLength(labels.length);
    for (const [i, label] of labels.entries()) {
      expect(
        rows[i]?.querySelector('[data-slot="status-text"]')?.textContent,
      ).toContain(label);
    }
    if (locale === "ko") {
      expect(rows[2]?.textContent).toContain("Docker 켜짐");
      expect(rows[3]?.textContent).toContain("Docker 꺼짐");
    }
  });
}
