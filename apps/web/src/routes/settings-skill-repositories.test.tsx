import {
  afterEach,
  beforeEach,
  describe,
  expect,
  jest,
  test,
  vi,
} from "bun:test";
import { environmentManager, onlineManager } from "@tanstack/react-query";
import type {
  Skill,
  SkillRepositoryDetail,
  SkillRepositorySkillCheckView,
  SkillRepositorySkillView,
  SkillRepositoryView,
} from "@werft-ai/contracts";
import { skillRepositoryGenerationSchema } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import {
  AUTHOR_CONNECTION,
  apiError,
  json,
  me,
  memberMe,
  RECEIPT_ID,
  type Recorded,
  USER_ID,
} from "../test-support/fake-api.ts";
import {
  appHarness,
  REPOSITORY_WAIT_IN_TESTS,
} from "../test-support/render-app.tsx";

const {
  act,
  fireEvent,
  renderAt: renderWith,
  screen,
  waitFor,
  within,
} = await appHarness();
// After the harness: the module pulls in the client, as the screens do.
const { repositoryUrlOf } = await import("./skill-repositories-data.ts");

const ME = "GET /v1/auth/me";
const LIST = "/v1/workspace/skill-repositories";
const REPOSITORY_ID = "5e6f7a8b-0000-4000-8000-000000000001";
const ONE = `${LIST}/${REPOSITORY_ID}`;
const TAB = "/settings/workspace/skills?tab=repositories";
const PAGE = `/settings/workspace/skills/repositories/${REPOSITORY_ID}`;
const VERSION_ID = "9a8b7c6d-0000-4000-8000-000000000001";
const AT = "2026-11-28T09:00:00.000Z";
const sha = (char: string) => char.repeat(40);
const GENERATION = skillRepositoryGenerationSchema.parse(3);
const skillId = (n: number) => `7c8d9e0f-0000-4000-8000-00000000000${n}`;

function repository(
  over: Partial<SkillRepositoryView> = {},
): SkillRepositoryView {
  return {
    id: REPOSITORY_ID,
    repository_id: 778899,
    repository: "anthropics/skills",
    ref: "main",
    generation: GENERATION,
    access: "public",
    connection_id: AUTHOR_CONNECTION,
    installation_id: 42,
    owner_id: 76263028,
    license: "Apache-2.0",
    state: "active",
    last_commit: sha("e"),
    last_sync: {
      at: AT,
      trigger: { kind: "register", user_id: USER_ID },
      commit: sha("e"),
      result: "listed",
      issues: [],
    },
    discovery: "folders",
    plugins: [],
    skill_count: 5,
    attention_count: 0,
    created_by: USER_ID,
    created_at: AT,
    removed_by: null,
    removed_at: null,
    ...over,
  };
}

function skill(
  n: number,
  name: string,
  over: Partial<SkillRepositorySkillView> = {},
): SkillRepositorySkillView {
  return {
    id: skillId(n),
    path: `skills/${name}`,
    name,
    description: `What ${name} is for.`,
    license: "Complete terms in LICENSE.txt",
    status: "off",
    issues: [],
    name_owner: null,
    name_shared: false,
    present: true,
    enabled: false,
    current_version_id: null,
    notice: null,
    last_check: null,
    tree_sha: sha(String(n)),
    file_count: 12,
    size_bytes: 61440,
    has_scripts: true,
    ...over,
  };
}

function check(
  over: Partial<SkillRepositorySkillCheckView> = {},
): SkillRepositorySkillCheckView {
  return {
    at: AT,
    trigger: { kind: "enable", user_id: USER_ID },
    commit: sha("e"),
    result: "passed",
    version_id: VERSION_ID,
    issues: [],
    blocks: [],
    warnings: [],
    notices: [],
    ...over,
  };
}

const on = (n: number, name: string) =>
  skill(n, name, {
    status: "on",
    enabled: true,
    name_owner: "github",
    current_version_id: VERSION_ID,
    last_check: check(),
  });

// The four of anthropics/skills that stay out, each for its own reason: two
// the listing refuses, one the checker refuses and one the gate blocks.
const CLAUDE_API = skill(2, "claude-api", {
  status: "unavailable",
  issues: [
    {
      path: "SKILL.md",
      code: "bad_frontmatter",
      message: '"description" is at most 1024 characters.',
    },
    {
      path: "SKILL.md",
      code: "bad_frontmatter",
      message: '"compatibility" is at most 500 characters.',
    },
  ],
});
const SKILL_CREATOR = skill(3, "skill-creator", {
  status: "unavailable",
  issues: [
    {
      path: "agents/grader.md",
      code: "denied_path",
      message:
        "agents can run code or widen permissions and is never accepted.",
    },
  ],
});
const XLSX = skill(4, "xlsx", {
  status: "failed",
  enabled: true,
  last_check: check({
    result: "rejected",
    version_id: null,
    issues: [
      {
        path: "SKILL.md",
        code: "dynamic_context",
        message: "Dynamic context is not accepted.",
      },
    ],
  }),
});
const WEB_ARTIFACTS = skill(5, "web-artifacts-builder", {
  status: "failed",
  enabled: true,
  last_check: check({
    result: "blocked",
    version_id: null,
    blocks: [
      {
        rule: "file_type",
        paths: ["scripts/shadcn-components.tar.gz"],
        samples: ["gzip"],
      },
    ],
  }),
});
const ANTHROPIC = [
  skill(1, "pdf"),
  CLAUDE_API,
  SKILL_CREATOR,
  XLSX,
  WEB_ARTIFACTS,
];

const detail = (
  skills: SkillRepositorySkillView[] = ANTHROPIC,
  over: Partial<SkillRepositoryView> = {},
): SkillRepositoryDetail => ({ repository: repository(over), skills });

const asOwner = { [ME]: () => json(200, me()) };
const writes = (calls: readonly Recorded[]) =>
  calls
    .filter((call) => call.method !== "GET")
    .map((call) => [call.method, call.path, call.body] as const);
/** The `If-Match` each write sent; null for none. */
const sentGenerations = (calls: readonly Recorded[]) =>
  calls
    .filter((call) => call.method !== "GET")
    .map((call) => call.headers.get("If-Match"));

// No agent uses a skill unless a test says so: switching one on asks first
// when agents are attached, and when the page cannot say.
const nobody = () =>
  json(200, {
    agents: 0,
    sessions: 0,
    skills: Array.from({ length: 9 }, (_, i) => ({
      skill_id: skillId(i + 1),
      agents: 0,
      sessions: 0,
    })),
  });
// The library reads, empty, unless a test says otherwise: unread, it would
// name every skill with a version by its directory.
const renderAt: typeof renderWith = (path, routes, ...rest) =>
  renderWith(
    path,
    {
      [`GET ${ONE}/usage`]: nobody,
      "GET /v1/workspace/skills": () => json(200, { items: [] }),
      ...routes,
    },
    ...rest,
  );

/** The library's entry of a version, under the name it was registered by. */
const librarySkill = (name: string, versionId = VERSION_ID): Skill => ({
  name,
  source: "github",
  git: null,
  pending_count: 0,
  versions: [
    {
      id: versionId,
      name,
      version: 1,
      digest: "f".repeat(64),
      source: "github",
      git: null,
      size_bytes: 512,
      has_scripts: false,
      review: "approved",
      registered_by: USER_ID,
      registered_at: AT,
      reviewed_by: null,
      reviewed_at: AT,
      archived_at: null,
      current: true,
    },
  ],
  workspace_attachment: null,
});

const toggle = (name: string) => screen.findByRole("switch", { name });
const rowOf = async (name: string) =>
  (await toggle(name)).closest("[role=row]") as HTMLElement;

describe("저장소 주소", () => {
  test("owner/name과 github.com 주소를 API가 받는 주소로 바꾸고, 다른 꼴은 받지 않는다", () => {
    const url = "https://github.com/anthropics/skills";
    expect(repositoryUrlOf(" anthropics/skills ")).toBe(url);
    expect(repositoryUrlOf(url)).toBe(url);
    expect(repositoryUrlOf(`${url}.git`)).toBe(`${url}.git`);
    expect(repositoryUrlOf(`${url}/`)).toBe(`${url}/`);
    for (const bad of [
      "",
      "skills",
      "anthropics/..",
      "anthropics/skills/tree/main",
      "http://github.com/anthropics/skills",
      "https://gitlab.com/anthropics/skills",
      "https://github.com/anthropics/skills?tab=readme",
    ]) {
      expect([bad, repositoryUrlOf(bad)]).toEqual([bad, null]);
    }
  });
});

describe("스킬 저장소 목록", () => {
  test("관리자에게는 라이브러리와 저장소 탭이 보이고, 저장소 탭이 따라가는 저장소와 제거된 저장소를 나열한다", async () => {
    const removed = repository({
      id: "5e6f7a8b-0000-4000-8000-000000000002",
      repository: "acme/old-skills",
      ref: "v1",
      state: "removed",
      skill_count: 2,
      removed_by: USER_ID,
      removed_at: AT,
    });
    renderAt(TAB, {
      ...asOwner,
      [`GET ${LIST}`]: () => json(200, { items: [repository(), removed] }),
    });
    const table = await screen.findByRole("table", { name: "스킬 저장소" });
    const tabs = screen.getByRole("navigation", { name: "스킬 화면" });
    expect(
      within(tabs)
        .getAllByRole("link")
        .map((link) => [link.textContent, link.getAttribute("aria-current")]),
    ).toEqual([
      ["라이브러리", null],
      ["저장소", "page"],
    ]);
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(2);
    const [first, second] = rows as [HTMLElement, HTMLElement];
    expect(
      within(first).getByRole("link", { name: "anthropics/skills" }),
    ).toBeDefined();
    expect(first.textContent).toContain("ref main");
    expect(first.textContent).toContain("추가 · 목록을 읽음");
    expect(first.textContent).toContain("따라가는 중");
    // A cell carries its column's name for the card a phone draws.
    expect(within(first).getAllByRole("cell")[1]?.textContent).toBe("스킬5");
    expect(second.textContent).toContain("acme/old-skills");
    expect(second.textContent).toContain("제거됨");
    // The settings nav and the page trail still read as the skills page.
    expect(
      within(screen.getByRole("navigation", { name: "워크스페이스 설정" }))
        .getByRole("link", { name: /스킬 라이브러리/ })
        .getAttribute("aria-current"),
    ).toBe("page");
  });

  test("추가한 저장소가 없으면 그렇게 말한다", async () => {
    renderAt(TAB, {
      ...asOwner,
      [`GET ${LIST}`]: () => json(200, { items: [] }),
    });
    expect(await screen.findByText("추가한 저장소가 없습니다.")).toBeDefined();
  });

  test("라이브러리 화면에서 관리자는 저장소 탭으로 갈 수 있다", async () => {
    const { history } = renderAt("/settings/workspace/skills", {
      ...asOwner,
      "GET /v1/workspace/skills": () => json(200, { items: [] }),
      [`GET ${LIST}`]: () => json(200, { items: [repository()] }),
    });
    const user = await setupUser();
    const tabs = await screen.findByRole("navigation", { name: "스킬 화면" });
    expect(
      within(tabs)
        .getByRole("link", { name: "라이브러리" })
        .getAttribute("aria-current"),
    ).toBe("page");
    await user.click(within(tabs).getByRole("link", { name: "저장소" }));
    expect(
      await screen.findByRole("table", { name: "스킬 저장소" }),
    ).toBeDefined();
    expect(history.location.search).toBe("?tab=repositories");
  });
});

describe("스킬 저장소 권한", () => {
  test("구성원에게는 라이브러리에 저장소 탭이 없다", async () => {
    renderAt("/settings/workspace/skills", {
      [ME]: () => json(200, memberMe()),
      "GET /v1/workspace/skills": () => json(200, { items: [] }),
    });
    expect(await screen.findByText("등록한 스킬이 없습니다.")).toBeDefined();
    expect(
      screen.queryByRole("navigation", { name: "스킬 화면" }) === null,
    ).toBe(true);
    expect(screen.queryByRole("link", { name: "저장소" }) === null).toBe(true);
  });

  test.each([
    ["목록", TAB],
    ["상세", PAGE],
  ])(
    "구성원이 저장소 %s 주소를 열면 권한 없음 화면이고 저장소를 묻지 않는다",
    async (_name, path) => {
      const { api, container } = renderAt(path, {
        [ME]: () => json(200, memberMe()),
        [`GET ${LIST}`]: () => json(200, { items: [repository()] }),
        [`GET ${ONE}`]: () => json(200, detail()),
      });
      await waitFor(() =>
        expect(
          container.querySelector('[data-status="forbidden"]') === null,
        ).toBe(false),
      );
      expect(screen.queryByText("anthropics/skills") === null).toBe(true);
      expect(screen.queryByRole("switch") === null).toBe(true);
      expect(api.calls.some((call) => call.path.startsWith(LIST))).toBe(false);
    },
  );

  test("서버가 권한을 거절하면 스위치가 그 이유를 말한다", async () => {
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail()),
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () =>
        apiError(403, "FORBIDDEN", "The caller no longer holds this right"),
    });
    const user = await setupUser();
    await user.click(await toggle("pdf"));
    expect(
      await screen.findByText(
        "워크스페이스 설정 변경 권한이 있어야 할 수 있습니다. 지금 역할: 오너.",
      ),
    ).toBeDefined();
  });
});

describe("스킬 저장소 추가", () => {
  const open = async () => {
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "저장소 추가" }),
    );
    return { user, dialog: await screen.findByRole("dialog") };
  };

  test("owner/name만 적으면 github.com 주소로 보내고, 추가된 저장소의 스킬이 전부 꺼진 채 나열된 화면으로 간다", async () => {
    const { api, history } = renderAt(TAB, {
      ...asOwner,
      [`GET ${LIST}`]: () => json(200, { items: [] }),
      [`POST ${LIST}`]: () =>
        json(201, {
          outcome: "registered",
          ...detail([skill(1, "pdf"), skill(2, "docx")]),
          receipt_id: RECEIPT_ID,
        }),
      [`GET ${ONE}`]: () =>
        json(200, detail([skill(1, "pdf"), skill(2, "docx")])),
    });
    const { user, dialog } = await open();
    expect(dialog.textContent).toContain("추가가 곧 승인입니다.");
    await user.type(
      within(dialog).getByLabelText("GitHub 저장소"),
      "anthropics/skills",
    );
    await user.click(within(dialog).getByRole("button", { name: "추가" }));
    const table = await screen.findByRole("table", { name: "스킬" });
    expect(history.location.pathname).toBe(PAGE);
    expect(writes(api.calls)).toEqual([
      ["POST", LIST, { url: "https://github.com/anthropics/skills" }],
    ]);
    expect(
      within(table)
        .getAllByRole("switch")
        .map((item) => [
          item.getAttribute("aria-label"),
          item.getAttribute("aria-checked"),
        ]),
    ).toEqual([
      ["pdf", "false"],
      ["docx", "false"],
    ]);
  });

  test("ref를 적으면 그 ref를 함께 보낸다", async () => {
    const { api } = renderAt(TAB, {
      ...asOwner,
      [`GET ${LIST}`]: () => json(200, { items: [] }),
      [`POST ${LIST}`]: () =>
        json(201, {
          outcome: "restored",
          ...detail([skill(1, "pdf")], { ref: "v2" }),
          receipt_id: RECEIPT_ID,
        }),
      [`GET ${ONE}`]: () => json(200, detail([skill(1, "pdf")], { ref: "v2" })),
    });
    const { user, dialog } = await open();
    await user.type(
      within(dialog).getByLabelText("GitHub 저장소"),
      "https://github.com/anthropics/skills",
    );
    await user.type(within(dialog).getByLabelText("ref"), "v2");
    await user.click(within(dialog).getByRole("button", { name: "추가" }));
    await screen.findByRole("table", { name: "스킬" });
    expect(writes(api.calls)).toEqual([
      [
        "POST",
        LIST,
        { url: "https://github.com/anthropics/skills", ref: "v2" },
      ],
    ]);
  });

  test("주소 꼴이 아니면 요청을 보내지 않고 어떻게 적는지 말한다", async () => {
    const { api } = renderAt(TAB, {
      ...asOwner,
      [`GET ${LIST}`]: () => json(200, { items: [] }),
    });
    const { user, dialog } = await open();
    await user.type(
      within(dialog).getByLabelText("GitHub 저장소"),
      "https://gitlab.com/acme/skills",
    );
    await user.click(within(dialog).getByRole("button", { name: "추가" }));
    expect(
      await within(dialog).findByText(
        "저장소는 owner/name 또는 https://github.com/owner/name 꼴로 적습니다.",
      ),
    ).toBeDefined();
    expect(writes(api.calls)).toEqual([]);
  });

  test.each([
    [
      "App이 설치된 곳이 없음",
      apiError(400, "BAD_REQUEST", "No author App", false, {
        reason_code: "no_installation",
      }),
      "이 워크스페이스의 GitHub App이 설치된 곳이 없어 GitHub를 읽을 수 없습니다. 워크스페이스 설정 > 연동 > GitHub에서 작성자 역할의 App을 계정이나 조직 한 곳에 설치한 뒤 다시 추가합니다. 추가하려는 저장소에 설치할 필요는 없습니다.",
    ],
    [
      "저장소를 찾지 못함",
      apiError(400, "BAD_REQUEST", "No public repository", false, {
        reason_code: "repository_not_found",
      }),
      "GitHub에서 그 주소의 공개 저장소를 찾지 못했습니다. owner와 이름을 확인합니다.",
    ],
    [
      "공개 저장소가 아님",
      apiError(400, "BAD_REQUEST", "Only a public repository", false, {
        reason_code: "repository_not_public",
      }),
      "공개 저장소만 따라갈 수 있습니다. private과 internal 저장소는 받지 않습니다.",
    ],
    [
      "ref가 없음",
      apiError(400, "BAD_REQUEST", "The ref names no commit", false, {
        reason_code: "ref_not_found",
      }),
      "저장소에서 그 ref를 찾지 못했습니다.",
    ],
    [
      "목록 한도를 넘음",
      apiError(400, "BAD_REQUEST", "Past what a listing reads", false, {
        reason_code: "listing_refused",
        issues: [
          {
            path: "",
            code: "too_many_skills",
            message: "A repository lists at most 200 skill directories",
          },
        ],
      }),
      "저장소의 skill 목록을 읽을 수 없습니다. 스킬 디렉터리가 너무 많습니다. A repository lists at most 200 skill directories",
    ],
    [
      "marketplace.json이 틀림",
      apiError(400, "BAD_REQUEST", "The listing is refused", false, {
        reason_code: "listing_refused",
        issues: [
          {
            path: ".claude-plugin/marketplace.json",
            code: "marketplace_invalid",
            message: "The marketplace file is not JSON in UTF-8",
          },
        ],
      }),
      "저장소의 skill 목록을 읽을 수 없습니다. marketplace.json의 형식이 맞지 않습니다. .claude-plugin/marketplace.json: The marketplace file is not JSON in UTF-8",
    ],
    [
      "이미 따라가는 저장소",
      apiError(409, "ALREADY_EXISTS", "Already follows", false, {
        reason_code: "repository_already_registered",
      }),
      "이 워크스페이스가 이미 따라가는 저장소입니다. ref를 바꾸려면 그 저장소 화면에서 바꿉니다.",
    ],
  ])(
    "거절(%s)은 대화상자에 사람이 읽는 이유로 보이고 대화상자가 열린 채 남는다",
    async (_name, refusal, text) => {
      renderAt(TAB, {
        ...asOwner,
        [`GET ${LIST}`]: () => json(200, { items: [] }),
        [`POST ${LIST}`]: () => refusal.clone(),
      });
      const { user, dialog } = await open();
      await user.type(
        within(dialog).getByLabelText("GitHub 저장소"),
        "acme/private-skills",
      );
      await user.click(within(dialog).getByRole("button", { name: "추가" }));
      expect((await within(dialog).findByRole("alert")).textContent).toBe(text);
      expect(screen.queryByRole("dialog") === null).toBe(false);
    },
  );

  test("GitHub에 닿지 못한 거절은 그 오류의 문구로 보인다", async () => {
    renderAt(TAB, {
      ...asOwner,
      [`GET ${LIST}`]: () => json(200, { items: [] }),
      [`POST ${LIST}`]: () =>
        apiError(502, "GITHUB_UNAVAILABLE", "GitHub did not answer", true),
    });
    const { user, dialog } = await open();
    await user.type(
      within(dialog).getByLabelText("GitHub 저장소"),
      "anthropics/skills",
    );
    await user.click(within(dialog).getByRole("button", { name: "추가" }));
    const alert = await within(dialog).findByRole("alert");
    expect(alert.textContent).toContain("GitHub");
    expect(alert.textContent).not.toContain("GitHub did not answer");
  });
});

describe("스킬 저장소 상세", () => {
  test("저장소 정보와 스킬 표가 보이고, 막힌 네 스킬은 저마다의 이유와 함께 보인다", async () => {
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail()),
    });
    expect(
      await screen.findByRole("heading", { name: "anthropics/skills" }),
    ).toBeDefined();
    const info = screen
      .getByRole("heading", { name: "저장소 정보" })
      .closest("section") as HTMLElement;
    expect(info.textContent).toContain("main");
    expect(info.textContent).toContain("eeeeeeeeeeee");
    expect(info.textContent).toContain("Apache-2.0");
    expect(info.textContent).toContain("추가 · 목록을 읽음");

    const pdf = await rowOf("pdf");
    expect(pdf.textContent).toContain("skills/pdf");
    expect(pdf.textContent).toContain("What pdf is for.");
    expect(pdf.textContent).toContain("파일 12개");
    expect(pdf.textContent).toContain("스크립트 있음");
    expect(pdf.textContent).toContain("꺼짐");
    expect((await toggle("pdf")).hasAttribute("disabled")).toBe(false);

    const claudeApi = await rowOf("claude-api");
    expect(claudeApi.textContent).toContain("켤 수 없음");
    expect(claudeApi.textContent).toContain(
      "SKILL.md 앞머리(frontmatter)가 규칙에 맞지 않습니다.",
    );
    expect(claudeApi.textContent).toContain(
      'SKILL.md: "description" is at most 1024 characters.',
    );
    // Two issues of one kind share the sentence that words it.
    expect(claudeApi.textContent).toContain(
      'SKILL.md: "compatibility" is at most 500 characters.',
    );
    expect(
      claudeApi.textContent?.split("SKILL.md 앞머리(frontmatter)가 규칙에")
        .length,
    ).toBe(2);
    const skillCreator = await rowOf("skill-creator");
    expect(skillCreator.textContent).toContain("켤 수 없음");
    expect(skillCreator.textContent).toContain(
      "코드를 실행하거나 권한을 넓힐 수 있는 경로는 받지 않습니다.",
    );
    expect(skillCreator.textContent).toContain("agents/grader.md");
    // What cannot be switched on is withheld, with its reasons as the why.
    for (const [name, why] of [
      ["claude-api", "규칙에 맞지 않습니다"],
      ["skill-creator", "받지 않습니다"],
    ] as const) {
      const control = await toggle(name);
      expect(control.hasAttribute("disabled")).toBe(true);
      expect(
        document.getElementById(control.getAttribute("aria-describedby") ?? "")
          ?.textContent,
      ).toContain(why);
    }

    const xlsx = await rowOf("xlsx");
    expect(xlsx.textContent).toContain("실패");
    expect(xlsx.textContent).toContain("검사기가 스킬의 구조를 거절했습니다.");
    expect(xlsx.textContent).toContain(
      "명령을 실행해 내용을 채우는 dynamic context는 받지 않습니다.",
    );
    const builder = await rowOf("web-artifacts-builder");
    expect(builder.textContent).toContain("실패");
    expect(builder.textContent).toContain(
      "자동 검사가 내용을 막았습니다. 이 내용은 저장하지 않았습니다.",
    );
    expect(builder.textContent).toContain(
      "허용하지 않는 파일 종류(실행 파일, 압축 파일, 알 수 없는 이진 파일): scripts/shadcn-components.tar.gz",
    );
    // A failed check leaves the switch on, and it can be turned off.
    for (const name of ["xlsx", "web-artifacts-builder"]) {
      const control = await toggle(name);
      expect(control.getAttribute("aria-checked")).toBe("true");
      expect(control.hasAttribute("disabled")).toBe(false);
    }
    // None of the four is worded as the agent screen's "not supported".
    expect(document.body.textContent).not.toContain("지원 안 됨");
  });

  test("이름 겹침, 업데이트 막힘, 원본에서 사라짐, 경고가 상태 옆에 보인다", async () => {
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () =>
        json(
          200,
          detail([
            skill(1, "pdf", { status: "conflict", name_owner: "upload" }),
            {
              ...on(2, "docx"),
              last_check: check({
                result: "blocked",
                version_id: null,
                blocks: [
                  {
                    rule: "secret",
                    paths: ["a.env", "b.env", "c.env", "d.env", "e.env"],
                    samples: ["generic-api-key"],
                  },
                ],
              }),
            },
            { ...on(3, "pptx"), present: false },
            {
              ...on(4, "mcp-builder"),
              last_check: check({
                warnings: [
                  {
                    rule: "instruction_like",
                    paths: ["SKILL.md"],
                    samples: [],
                  },
                  {
                    rule: "host_not_allowlisted",
                    paths: [],
                    samples: ["x.io"],
                  },
                  { rule: "a_later_rule", paths: [], samples: [] },
                ],
              }),
            },
            skill(5, "brand", { name_shared: true }),
            skill(6, "broken", {
              name: null,
              path: "",
              status: "unavailable",
              issues: [
                {
                  path: "SKILL.md",
                  code: "some_later_code",
                  message: "A reason this build has no words for.",
                },
              ],
            }),
          ]),
        ),
    });
    const pdf = await rowOf("pdf");
    expect(pdf.textContent).toContain("이름 겹침");
    expect(pdf.textContent).toContain(
      "업로드한 스킬이 이 이름을 쓰고 있습니다. 이름은 먼저 가진 스킬의 것입니다.",
    );
    expect((await toggle("pdf")).hasAttribute("disabled")).toBe(true);

    const docx = await rowOf("docx");
    expect(docx.textContent).toContain("유효");
    expect(docx.textContent).toContain("업데이트 막힘");
    expect(docx.textContent).toContain(
      "마지막 검사가 통과하지 못해 현재 버전을 계속 씁니다.",
    );
    expect(docx.textContent).toContain(
      "비밀 값으로 보이는 문자열: a.env, b.env, c.env 외 2개",
    );
    // The rule's name and the files, never what it matched.
    expect(docx.textContent).not.toContain("generic-api-key");

    const pptx = await rowOf("pptx");
    expect(pptx.textContent).toContain("원본에서 사라짐");
    expect(pptx.textContent).toContain(
      "원본 저장소에서 이 디렉터리가 사라졌습니다. 새 버전은 오지 않습니다.",
    );
    expect((await toggle("pptx")).hasAttribute("disabled")).toBe(false);

    expect((await rowOf("mcp-builder")).textContent).toContain(
      "경고 3개: 지시처럼 보이는 문장, 허용 목록에 없는 host, a_later_rule",
    );
    expect((await rowOf("brand")).textContent).toContain(
      "나열된 다른 디렉터리에도 같은 이름이 있습니다.",
    );
    const broken = await rowOf("이름을 읽지 못함 (저장소 루트)");
    expect(broken.textContent).toContain("저장소 루트");
    expect(broken.textContent).toContain(
      "SKILL.md: A reason this build has no words for.",
    );
  });

  test("소유자가 바뀐 저장소는 업데이트가 멈췄다고 알린다", async () => {
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () =>
        json(
          200,
          detail([on(1, "pdf")], {
            last_sync: {
              at: AT,
              trigger: { kind: "daily", user_id: null },
              commit: null,
              result: "owner_changed",
              issues: [],
            },
          }),
        ),
    });
    await rowOf("pdf");
    expect(
      screen.getByText(
        "저장소 소유자가 추가할 때와 달라 업데이트를 멈췄습니다. 유효한 버전은 계속 씁니다. 다시 받으려면 저장소를 제거한 뒤 다시 추가합니다.",
      ),
    ).toBeDefined();
    expect(screen.getByText(/하루 확인 · 소유자가 바뀜/)).toBeDefined();
  });

  test("없는 저장소는 없다고 말한다", async () => {
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => apiError(404, "NOT_FOUND", "No such repository"),
    });
    expect(await screen.findByText("이 저장소가 없습니다.")).toBeDefined();
  });
});

describe("marketplace.json으로 찾은 저장소", () => {
  const marketplace = (over: Partial<SkillRepositoryView> = {}) =>
    detail(
      [
        skill(1, "pdf"),
        skill(2, "docx"),
        skill(3, "claude-api"),
        skill(4, "template", {
          path: "template",
          present: false,
          enabled: true,
          status: "on",
          current_version_id: VERSION_ID,
        }),
      ],
      {
        discovery: "marketplace",
        plugins: [
          {
            name: "document-skills",
            external: false,
            paths: ["skills/docx", "skills/pdf"],
          },
          {
            name: "claude-api",
            external: false,
            paths: ["skills/claude-api", "skills/pdf"],
          },
          { name: "elsewhere", external: true, paths: [] },
        ],
        ...over,
      },
    );
  const skillsSection = async () =>
    (await screen.findByRole("heading", { name: "스킬", level: 2 })).closest(
      "section",
    ) as HTMLElement;
  const pathsIn = (table: HTMLElement) =>
    within(table)
      .getAllByRole("row")
      .slice(1)
      .map(
        (row) => /(skills\/[a-z-]+|template)/.exec(row.textContent ?? "")?.[0],
      );

  test("플러그인마다 머리글 아래 스킬이 한 번씩 보이고, 파일에 없는 행과 저장소 밖 출처가 따로 보인다", async () => {
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, marketplace()),
    });
    const info = (
      await screen.findByRole("heading", { name: "저장소 정보" })
    ).closest("section") as HTMLElement;
    expect(info.textContent).toContain("찾는 방법marketplace.json");
    const section = await skillsSection();
    expect(
      within(section)
        .getAllByRole("heading", { level: 3 })
        .map((heading) => heading.textContent),
    ).toEqual(["document-skills", "claude-api", "marketplace.json에 없음"]);
    expect(
      within(section)
        .getAllByRole("table")
        .map((table) => [table.getAttribute("aria-label"), pathsIn(table)]),
    ).toEqual([
      ["document-skills", ["skills/pdf", "skills/docx"]],
      ["claude-api", ["skills/claude-api"]],
      ["marketplace.json에 없음", ["template"]],
    ]);
    expect(section.textContent).toContain(
      "저장소 밖 출처의 플러그인은 받지 않습니다: elsewhere",
    );
    // The one the file left out keeps its version, shown as gone.
    expect((await rowOf("template")).textContent).toContain(
      "원본 저장소에서 이 디렉터리가 사라졌습니다.",
    );
  });

  test("찾는 방법을 모르는 저장소(옛 host가 마지막 확인을 씀)는 '모름'과 머리글 없는 표 하나로 보인다", async () => {
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () =>
        json(200, marketplace({ discovery: null, plugins: [] })),
    });
    const info = (
      await screen.findByRole("heading", { name: "저장소 정보" })
    ).closest("section") as HTMLElement;
    expect(info.textContent).toContain("찾는 방법모름");
    const section = await skillsSection();
    expect(within(section).queryAllByRole("heading", { level: 3 })).toEqual([]);
    const tables = within(section).getAllByRole("table");
    expect(tables.map((table) => table.getAttribute("aria-label"))).toEqual([
      "스킬",
    ]);
    expect(pathsIn(tables[0] as HTMLElement)).toEqual([
      "skills/pdf",
      "skills/docx",
      "skills/claude-api",
      "template",
    ]);
  });

  test("SKILL.md 폴더로 찾은 저장소는 머리글 없이 표 하나다", async () => {
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () =>
        json(200, marketplace({ discovery: "folders", plugins: [] })),
    });
    const info = (
      await screen.findByRole("heading", { name: "저장소 정보" })
    ).closest("section") as HTMLElement;
    expect(info.textContent).toContain("찾는 방법SKILL.md 폴더");
    const section = await skillsSection();
    expect(within(section).queryAllByRole("heading", { level: 3 })).toEqual([]);
    expect(within(section).getAllByRole("table")).toHaveLength(1);
  });
});

describe("스킬 스위치", () => {
  test("켜면 켜기를 보내고, 검사를 통과한 스킬은 유효로 보인다", async () => {
    let skills = [skill(1, "pdf"), skill(2, "docx")];
    const { api } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail(skills)),
      [`GET ${LIST}`]: () => json(200, { items: [repository()] }),
      "GET /v1/workspace/skills": () =>
        json(200, { items: [librarySkill("pdf")] }),
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () => {
        skills = [on(1, "pdf"), skill(2, "docx")];
        return json(200, {
          ...detail(skills),
          receipt_id: RECEIPT_ID,
          check: "checked",
        });
      },
    });
    const user = await setupUser();
    await user.click(await toggle("pdf"));
    expect(
      await screen.findByText(
        "pdf 스킬을 켰습니다. 자동 검사를 통과해 에이전트 설정 화면에 보입니다.",
      ),
    ).toBeDefined();
    expect(writes(api.calls)).toEqual([
      ["PUT", `${ONE}/skills/${skillId(1)}/switch`, { enabled: true }],
    ]);
    expect(sentGenerations(api.calls)).toEqual(["3"]);
    await waitFor(async () =>
      expect((await toggle("pdf")).getAttribute("aria-checked")).toBe("true"),
    );
    const row = await rowOf("pdf");
    expect(row.textContent).toContain("유효");
    // With a version it is in the library, whose page shows its history
    // and only the controls the server takes for a repository's skill.
    expect(
      within(row).getByRole("link", { name: "pdf" }).getAttribute("href"),
    ).toBe("/settings/workspace/skills/pdf");
    expect((await toggle("docx")).getAttribute("aria-checked")).toBe("false");
    expect(within(await rowOf("docx")).queryByRole("link") === null).toBe(true);
  });

  test("켜서 원본에서 사라진 경로의 스킬이 옮겨 오면, 지정을 잃은 에이전트 수와 다시 지정하라는 말이 보인다", async () => {
    let skills = [skill(1, "pdf")];
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail(skills)),
      [`GET ${LIST}`]: () => json(200, { items: [repository()] }),
      "GET /v1/workspace/skills": () =>
        json(200, { items: [librarySkill("pdf")] }),
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () => {
        skills = [on(1, "pdf")];
        return json(200, {
          ...detail(skills),
          receipt_id: RECEIPT_ID,
          check: "checked",
          detached_agents: [
            {
              agent_id: "00000000-0000-4000-8000-0000000000a1",
              mode: "required",
            },
            {
              agent_id: "00000000-0000-4000-8000-0000000000a2",
              mode: "optional",
            },
          ],
        });
      },
    });
    const user = await setupUser();
    await user.click(await toggle("pdf"));
    expect(
      await screen.findByText(
        "pdf 스킬을 켰습니다. 자동 검사를 통과해 에이전트 설정 화면에 보입니다. 원본에서 사라진 경로의 스킬을 이 경로로 옮겼고, 이 스킬을 쓰던 에이전트 2개에서 지정을 지웠습니다. 계속 쓰게 하려면 각 에이전트의 접근 탭에서 다시 지정합니다.",
      ),
    ).toBeDefined();
  });

  test("지정을 지운 켜기의 답이 다른 곳의 ref 변경을 읽은 뒤에 와도, 지정을 잃은 에이전트 수와 다시 지정하라는 말은 보인다", async () => {
    let generation = GENERATION;
    let reads = 0;
    const held: { answer?: () => void } = {};
    const { services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => {
        reads++;
        return json(200, detail([skill(1, "pdf")], { generation }));
      },
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () =>
        new Promise<Response>((resolve) => {
          held.answer = () =>
            resolve(
              json(200, {
                ...detail([on(1, "pdf")], { generation: GENERATION }),
                receipt_id: RECEIPT_ID,
                check: "checked",
                detached_agents: [
                  {
                    agent_id: "00000000-0000-4000-8000-0000000000a1",
                    mode: "required",
                  },
                ],
              }),
            );
        }),
    });
    const user = await setupUser();
    await user.click(await toggle("pdf"));
    await waitFor(() => expect(held.answer === undefined).toBe(false));
    generation = skillRepositoryGenerationSchema.parse(4);
    const before = reads;
    void services.queryClient.invalidateQueries({ queryKey: [] });
    await waitFor(() => expect(reads).toBeGreaterThan(before));
    held.answer?.();
    expect(
      await screen.findByText(
        "원본에서 사라진 경로의 스킬을 이 경로로 옮겼고, 이 스킬을 쓰던 에이전트 1개에서 지정을 지웠습니다. 계속 쓰게 하려면 각 에이전트의 접근 탭에서 다시 지정합니다.",
      ),
    ).toBeDefined();
  });

  test("지정을 지운 켜기의 답이 먼저 오고 그 뒤 다른 곳의 ref 변경을 읽어도, 지정을 잃은 에이전트 수와 다시 지정하라는 말은 남는다", async () => {
    let generation = GENERATION;
    let skills = [skill(1, "pdf")];
    let reads = 0;
    const { services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => {
        reads++;
        return json(200, detail(skills, { generation }));
      },
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () => {
        skills = [on(1, "pdf")];
        return json(200, {
          ...detail(skills, { generation: GENERATION }),
          receipt_id: RECEIPT_ID,
          check: "checked",
          detached_agents: [
            {
              agent_id: "00000000-0000-4000-8000-0000000000a1",
              mode: "required",
            },
          ],
        });
      },
    });
    const user = await setupUser();
    await user.click(await toggle("pdf"));
    expect(
      await screen.findByText(
        "pdf 스킬을 켰습니다. 자동 검사를 통과해 에이전트 설정 화면에 보입니다. 원본에서 사라진 경로의 스킬을 이 경로로 옮겼고, 이 스킬을 쓰던 에이전트 1개에서 지정을 지웠습니다. 계속 쓰게 하려면 각 에이전트의 접근 탭에서 다시 지정합니다.",
      ),
    ).toBeDefined();
    generation = skillRepositoryGenerationSchema.parse(4);
    const before = reads;
    void services.queryClient.invalidateQueries({ queryKey: [] });
    await waitFor(() => expect(reads).toBeGreaterThan(before));
    expect(
      await screen.findByText(
        "원본에서 사라진 경로의 스킬을 이 경로로 옮겼고, 이 스킬을 쓰던 에이전트 1개에서 지정을 지웠습니다. 계속 쓰게 하려면 각 에이전트의 접근 탭에서 다시 지정합니다.",
      ),
    ).toBeDefined();
    expect(screen.queryByText(/pdf 스킬을 켰습니다/) === null).toBe(true);
  });

  test("지정을 지운 켜기의 답 뒤에 저장소가 지워졌다 다시 등록된 것을 읽으면, 모든 스위치가 꺼져 그 답의 해제 안내도 남지 않는다", async () => {
    let generation = GENERATION;
    let skills = [skill(1, "pdf")];
    let reads = 0;
    const { services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => {
        reads++;
        return json(200, detail(skills, { generation }));
      },
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () => {
        skills = [on(1, "pdf")];
        return json(200, {
          ...detail(skills, { generation: GENERATION }),
          receipt_id: RECEIPT_ID,
          check: "checked",
          detached_agents: [
            {
              agent_id: "00000000-0000-4000-8000-0000000000a1",
              mode: "required",
            },
          ],
        });
      },
    });
    const user = await setupUser();
    await user.click(await toggle("pdf"));
    expect(
      await screen.findByText(
        "pdf 스킬을 켰습니다. 자동 검사를 통과해 에이전트 설정 화면에 보입니다. 원본에서 사라진 경로의 스킬을 이 경로로 옮겼고, 이 스킬을 쓰던 에이전트 1개에서 지정을 지웠습니다. 계속 쓰게 하려면 각 에이전트의 접근 탭에서 다시 지정합니다.",
      ),
    ).toBeDefined();
    // Removed and registered again elsewhere: every switch is off.
    generation = skillRepositoryGenerationSchema.parse(5);
    skills = [skill(1, "pdf")];
    const before = reads;
    void services.queryClient.invalidateQueries({ queryKey: [] });
    await waitFor(() => expect(reads).toBeGreaterThan(before));
    await waitFor(async () =>
      expect((await toggle("pdf")).getAttribute("aria-checked")).toBe("false"),
    );
    expect(screen.queryByText(/지정을 지웠습니다/) === null).toBe(true);
  });

  test("지정을 지운 켜기의 답 뒤에 그 디렉터리가 없는 ref로 바뀐 것을 읽으면, 그 답의 해제 안내는 남지 않는다", async () => {
    let generation = GENERATION;
    let skills = [skill(1, "pdf")];
    let reads = 0;
    const { services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => {
        reads++;
        return json(200, detail(skills, { generation }));
      },
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () => {
        skills = [on(1, "pdf")];
        return json(200, {
          ...detail(skills, { generation: GENERATION }),
          receipt_id: RECEIPT_ID,
          check: "checked",
          detached_agents: [
            {
              agent_id: "00000000-0000-4000-8000-0000000000a1",
              mode: "required",
            },
          ],
        });
      },
    });
    const user = await setupUser();
    await user.click(await toggle("pdf"));
    expect(
      await screen.findByText(
        "pdf 스킬을 켰습니다. 자동 검사를 통과해 에이전트 설정 화면에 보입니다. 원본에서 사라진 경로의 스킬을 이 경로로 옮겼고, 이 스킬을 쓰던 에이전트 1개에서 지정을 지웠습니다. 계속 쓰게 하려면 각 에이전트의 접근 탭에서 다시 지정합니다.",
      ),
    ).toBeDefined();
    // Pointed at a ref without the directory: the row stays, switched on.
    generation = skillRepositoryGenerationSchema.parse(4);
    skills = [{ ...on(1, "pdf"), present: false }];
    const before = reads;
    void services.queryClient.invalidateQueries({ queryKey: [] });
    await waitFor(() => expect(reads).toBeGreaterThan(before));
    await waitFor(() =>
      expect(screen.queryByText(/지정을 지웠습니다/) === null).toBe(true),
    );
  });

  test("켰는데 검사에 막히면 스위치는 켜진 채 실패와 이유가 보인다", async () => {
    let skills = [skill(5, "web-artifacts-builder")];
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail(skills)),
      [`PUT ${ONE}/skills/${skillId(5)}/switch`]: () => {
        skills = [WEB_ARTIFACTS];
        return json(200, {
          ...detail(skills),
          receipt_id: RECEIPT_ID,
          check: "checked",
        });
      },
    });
    const user = await setupUser();
    await user.click(await toggle("web-artifacts-builder"));
    expect(
      await screen.findByText(
        "web-artifacts-builder 스킬을 켰지만 쓸 수 있는 버전이 없습니다. 이유는 표에 보입니다. 스위치는 켜진 채입니다.",
      ),
    ).toBeDefined();
    const row = await rowOf("web-artifacts-builder");
    await waitFor(() => expect(row.textContent).toContain("실패"));
    expect(row.textContent).toContain("scripts/shadcn-components.tar.gz");
    expect(
      (await toggle("web-artifacts-builder")).getAttribute("aria-checked"),
    ).toBe("true");
  });

  test("다른 스킬이 이름을 가졌다는 거절은 그 이유로 보이고 스위치는 꺼진 채다", async () => {
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail([skill(1, "pdf")])),
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () =>
        apiError(409, "ALREADY_EXISTS", "Another skill holds it", false, {
          reason_code: "skill_name_conflict",
          name_owner: "upload",
        }),
    });
    const user = await setupUser();
    await user.click(await toggle("pdf"));
    expect(
      await screen.findByText(
        "워크스페이스의 다른 스킬이 이 이름을 이미 쓰고 있어 켤 수 없습니다. 이름은 먼저 가진 스킬의 것입니다.",
      ),
    ).toBeDefined();
    expect((await toggle("pdf")).getAttribute("aria-checked")).toBe("false");
  });

  test("유효한 스킬을 끄려면 새 세션과 옛 세션에 생기는 일을 읽고 확인해야 한다", async () => {
    let skills = [on(1, "pdf")];
    const { api } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail(skills)),
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () => {
        skills = [
          skill(1, "pdf", {
            name_owner: "github",
            current_version_id: VERSION_ID,
            last_check: check(),
          }),
        ];
        return json(200, {
          ...detail(skills),
          receipt_id: RECEIPT_ID,
          check: null,
        });
      },
    });
    const user = await setupUser();
    await user.click(await toggle("pdf"));
    const dialog = await screen.findByRole("dialog", { name: "스킬 끄기" });
    expect(dialog.textContent).toContain("새 세션은 이 스킬 없이 시작합니다.");
    expect(dialog.textContent).toContain(
      "에이전트가 필수로 지정했어도 세션은 거절되지 않고 스킬만 빠집니다.",
    );
    expect(dialog.textContent).toContain(
      "이미 시작한 세션은 시작할 때 고정한 버전을 끝까지 씁니다.",
    );
    expect(dialog.textContent).toContain("pdf");
    // Nothing is sent until it is confirmed, and cancelling sends nothing.
    await user.click(within(dialog).getByRole("button", { name: "취소" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog") === null).toBe(true),
    );
    expect(writes(api.calls)).toEqual([]);
    expect((await toggle("pdf")).getAttribute("aria-checked")).toBe("true");

    await user.click(await toggle("pdf"));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "끄기",
      }),
    );
    expect(
      await screen.findByText(
        "pdf 스킬을 껐습니다. 새 세션은 이 스킬 없이 시작합니다.",
      ),
    ).toBeDefined();
    expect(writes(api.calls)).toEqual([
      ["PUT", `${ONE}/skills/${skillId(1)}/switch`, { enabled: false }],
    ]);
    await waitFor(() =>
      expect(screen.queryByRole("dialog") === null).toBe(true),
    );
    expect((await toggle("pdf")).getAttribute("aria-checked")).toBe("false");
  });

  test("버전이 없는 스킬은 묻지 않고 끈다", async () => {
    let skills = [XLSX];
    const { api } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail(skills)),
      [`PUT ${ONE}/skills/${skillId(4)}/switch`]: () => {
        skills = [skill(4, "xlsx")];
        return json(200, {
          ...detail(skills),
          receipt_id: RECEIPT_ID,
          check: null,
        });
      },
    });
    const user = await setupUser();
    await user.click(await toggle("xlsx"));
    expect(
      await screen.findByText(
        "xlsx 스킬을 껐습니다. 새 세션은 이 스킬 없이 시작합니다.",
      ),
    ).toBeDefined();
    expect(screen.queryByRole("dialog") === null).toBe(true);
    expect(writes(api.calls)).toEqual([
      ["PUT", `${ONE}/skills/${skillId(4)}/switch`, { enabled: false }],
    ]);
  });

  test("켠 뒤 검사가 밀리면 끝날 때까지 다시 읽는다", async () => {
    let skills = [skill(1, "pdf")];
    let readsAfterOn: number | null = null;
    await polling(async (settle) => {
      renderAt(PAGE, {
        ...asOwner,
        [`GET ${ONE}`]: () => {
          if (readsAfterOn !== null && ++readsAfterOn >= 3)
            skills = [on(1, "pdf")];
          return json(200, detail(skills));
        },
        [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () => {
          skills = [skill(1, "pdf", { status: "checking", enabled: true })];
          readsAfterOn = 0;
          return json(200, {
            ...detail(skills),
            receipt_id: RECEIPT_ID,
            check: "queued",
          });
        },
      });
      const control = () => screen.queryByRole("switch", { name: "pdf" });
      await settle(() => control() !== null);
      fireEvent.click(control() as HTMLElement);
      await settle(() => readsAfterOn === 1);
      await settle(
        () =>
          screen.queryByText(
            "pdf 스킬을 켰습니다. 검사가 끝나면 상태가 바뀝니다.",
          ) !== null,
      );
      const row = () => control()?.closest("[role=row]")?.textContent ?? "";
      await settle(() => row().includes("검사 중"));
      expect(row()).toContain("검사 중");
      expect(row()).toContain("켠 뒤 아직 검사한 기록이 없습니다.");

      await settle(() => row().includes("유효"));
      expect(row()).toContain("유효");
      expect<number | null>(readsAfterOn).toBe(3);
      // Nothing is left to wait for, so the reads stop.
      await settle(() => false);
      expect<number | null>(readsAfterOn).toBe(3);
    });
  });
});

describe("검사 중에 연 화면", () => {
  test("검사 중인 스킬이 있는 화면을 열면 누르지 않아도 끝날 때까지 다시 읽는다", async () => {
    let reads = 0;
    await polling(async (settle) => {
      renderAt(PAGE, {
        ...asOwner,
        [`GET ${ONE}`]: () =>
          json(
            200,
            detail([
              ++reads >= 2
                ? on(1, "pdf")
                : skill(1, "pdf", { status: "checking", enabled: true }),
            ]),
          ),
      });
      const row = () =>
        screen.queryByRole("switch", { name: "pdf" })?.closest("[role=row]")
          ?.textContent ?? "";
      await settle(() => row().includes("검사 중"));
      expect(row()).toContain("검사 중");
      await settle(() => row().includes("유효"));
      expect(row()).toContain("유효");
      await settle(() => false);
      expect(reads).toBe(2);
    });
  });

  test("늦게 끝난 검사가 살펴볼 스킬 수를 바꾸면 메뉴의 수도 다시 읽는다", async () => {
    let reads = 0;
    let listReads = 0;
    await polling(async (settle) => {
      renderAt(PAGE, {
        ...asOwner,
        [`GET ${LIST}`]: () => {
          listReads++;
          return json(200, {
            items: [repository({ attention_count: reads >= 2 ? 1 : 0 })],
          });
        },
        [`GET ${ONE}`]: () =>
          json(
            200,
            ++reads >= 2
              ? detail([WEB_ARTIFACTS], { attention_count: 1 })
              : detail([
                  skill(5, "web-artifacts-builder", {
                    status: "checking",
                    enabled: true,
                  }),
                ]),
          ),
      });
      const row = () =>
        screen
          .queryByRole("switch", { name: "web-artifacts-builder" })
          ?.closest("[role=row]")?.textContent ?? "";
      const marked = () => screen.queryAllByText(/스킬 업데이트 알림 1개/);
      await settle(() => row().includes("검사 중") && listReads === 1);
      expect(row()).toContain("검사 중");
      expect(screen.queryByText(/스킬 업데이트 알림/)).toBe(null);

      await settle(() => row().includes("실패") && marked().length > 0);
      expect(row()).toContain("실패");
      expect(marked().length).toBeGreaterThan(0);
      expect(listReads).toBe(2);
      // The count is read again once, not with every read of the page.
      await settle(() => false, POLL_MS, 5);
      expect([reads, listReads]).toEqual([2, 2]);
    });
  });

  test("첫 목록 응답이 화면이 읽은 뒤에 와도, 수가 다르면 메뉴의 수를 다시 읽는다", async () => {
    let reads = 0;
    let listReads = 0;
    const first: { answer: (() => void) | null } = { answer: null };
    await polling(async (settle) => {
      renderAt(PAGE, {
        ...asOwner,
        [`GET ${LIST}`]: () => {
          if (++listReads > 1)
            return json(200, {
              items: [repository({ attention_count: 1 })],
            });
          // Read before the check ended, answered after the page saw it end.
          return new Promise<Response>((resolve) => {
            first.answer = () =>
              resolve(
                json(200, { items: [repository({ attention_count: 0 })] }),
              );
          });
        },
        [`GET ${ONE}`]: () =>
          json(
            200,
            ++reads >= 2
              ? detail([WEB_ARTIFACTS], { attention_count: 1 })
              : detail([
                  skill(5, "web-artifacts-builder", {
                    status: "checking",
                    enabled: true,
                  }),
                ]),
          ),
      });
      const row = () =>
        screen
          .queryByRole("switch", { name: "web-artifacts-builder" })
          ?.closest("[role=row]")?.textContent ?? "";
      const marked = () => screen.queryAllByText(/스킬 업데이트 알림 1개/);
      await settle(() => row().includes("실패") && first.answer !== null);
      expect(row()).toContain("실패");
      expect(listReads).toBe(1);
      first.answer?.();
      await settle(() => marked().length > 0);
      expect(marked().length).toBeGreaterThan(0);
      expect(listReads).toBe(2);
    });
  });

  test("목록이 같은 수를 다시 답하면, 화면을 다시 읽을 때마다 목록을 묻지 않는다", async () => {
    let reads = 0;
    let listReads = 0;
    const docx = skill(2, "docx", { status: "checking", enabled: true });
    await polling(async (settle) => {
      renderAt(PAGE, {
        ...asOwner,
        [`GET ${LIST}`]: () => {
          listReads++;
          return json(200, { items: [repository({ attention_count: 0 })] });
        },
        [`GET ${ONE}`]: () =>
          json(
            200,
            ++reads >= 2
              ? detail([WEB_ARTIFACTS, docx], { attention_count: 1 })
              : detail([
                  skill(5, "web-artifacts-builder", {
                    status: "checking",
                    enabled: true,
                  }),
                  docx,
                ]),
          ),
      });
      await settle(() => reads >= 2 && listReads === 2);
      expect(listReads).toBe(2);
      // docx is still being checked, so the page reads on.
      await settle(() => reads >= 5, POLL_MS, 10);
      expect(reads).toBeGreaterThanOrEqual(5);
      expect(listReads).toBe(2);
    });
  });
});

describe("대화상자를 닫은 뒤의 초점", () => {
  test("스킬 끄기 대화상자를 Esc나 취소로 닫으면 초점이 그 스킬의 스위치로 돌아온다", async () => {
    const { api } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail([on(1, "pdf")])),
    });
    const user = await setupUser();
    const pdf = await toggle("pdf");
    for (const close of ["{Escape}", "취소"]) {
      await user.click(pdf);
      const dialog = await screen.findByRole("dialog", { name: "스킬 끄기" });
      if (close.startsWith("{")) await user.keyboard(close);
      else
        await user.click(within(dialog).getByRole("button", { name: close }));
      await waitFor(() =>
        expect(screen.queryByRole("dialog") === null).toBe(true),
      );
      await waitFor(() => expect(document.activeElement === pdf).toBe(true));
    }
    expect(writes(api.calls)).toEqual([]);
  });

  test("저장소 제거 대화상자를 Esc나 취소로 닫으면 초점이 제거 단추로 돌아온다", async () => {
    const { api } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail()),
    });
    const user = await setupUser();
    const remove = await screen.findByRole("button", { name: "저장소 제거" });
    for (const close of ["{Escape}", "취소"]) {
      await user.click(remove);
      const dialog = await screen.findByRole("dialog");
      if (close.startsWith("{")) await user.keyboard(close);
      else
        await user.click(within(dialog).getByRole("button", { name: close }));
      await waitFor(() =>
        expect(screen.queryByRole("dialog") === null).toBe(true),
      );
      await waitFor(() => expect(document.activeElement === remove).toBe(true));
    }
    expect(writes(api.calls)).toEqual([]);
  });
});

describe("화면이 읽은 저장소 세대", () => {
  test("세대를 보이지 않는 서버에는 If-Match를 싣지 않는다", async () => {
    const { generation: _left, ...older } = repository();
    // A host from before the field answers outside today's contract, which
    // the console only warns about.
    const { api } = renderAt(
      PAGE,
      {
        ...asOwner,
        [`GET ${ONE}`]: () => json(200, { ...detail(), repository: older }),
        [`POST ${ONE}/check`]: () =>
          json(200, { ...detail(), repository: older, outcome: "checked" }),
      },
      "ko",
      "warn",
    );
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "지금 확인" }));
    expect(
      await screen.findByText("확인이 끝났습니다. 결과: 목록을 읽음"),
    ).toBeDefined();
    expect(sentGenerations(api.calls)).toEqual([null]);
  });

  test("읽은 뒤 세대가 바뀌어 거절되면 그렇게 말하고 저장소를 다시 읽는다", async () => {
    let reads = 0;
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => {
        reads += 1;
        return json(200, detail());
      },
      [`POST ${ONE}/check`]: () =>
        apiError(412, "VERSION_MISMATCH", "Changed", false, {
          reason_code: "repository_changed",
          current_generation: 5,
        }),
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "지금 확인" }));
    expect(
      await screen.findByText(
        "그사이 저장소가 바뀌었습니다(제거, 되살리기, ref 변경). 화면을 다시 읽은 뒤 다시 시도합니다.",
      ),
    ).toBeDefined();
    const before = reads;
    await waitFor(() => expect(reads).toBeGreaterThan(1));
    expect(before).toBeGreaterThan(0);
  });

  test("ref 대화상자는 연 때의 세대를 보낸다. 그사이 화면이 새 세대를 읽어도 같고, 거절되면 닫혀 다시 열 때의 세대로 보낸다", async () => {
    let generation = GENERATION;
    let reads = 0;
    const { api, services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => {
        reads += 1;
        return json(200, detail(ANTHROPIC, { generation }));
      },
      [`PUT ${ONE}/ref`]: (request) =>
        request.headers.get("If-Match") === String(generation)
          ? json(200, {
              ...detail(ANTHROPIC, { generation, ref: "v2" }),
              receipt_id: RECEIPT_ID,
              check: "checked",
            })
          : apiError(412, "VERSION_MISMATCH", "Changed", false, {
              reason_code: "repository_changed",
              current_generation: generation,
            }),
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "ref 바꾸기" }));
    const dialog = await screen.findByRole("dialog", { name: "ref 바꾸기" });
    const input = within(dialog).getByLabelText("ref") as HTMLInputElement;
    await user.clear(input);
    await user.type(input, "v2");
    // Another manager moves the repository on while the dialog is open.
    generation = skillRepositoryGenerationSchema.parse(4);
    const before = reads;
    void services.queryClient.invalidateQueries({ queryKey: [] });
    await waitFor(() => expect(reads).toBeGreaterThan(before));
    await waitFor(() => expect(services.queryClient.isFetching()).toBe(0));
    await user.click(within(dialog).getByRole("button", { name: "바꾸기" }));
    await waitFor(() => expect(writes(api.calls).length).toBe(1));
    expect(sentGenerations(api.calls)).toEqual(["3"]);
    // Refused: the page says why, and the dialog does not send 3 again.
    expect(
      await screen.findByText(
        "그사이 저장소가 바뀌었습니다(제거, 되살리기, ref 변경). 화면을 다시 읽은 뒤 다시 시도합니다.",
      ),
    ).toBeDefined();
    await waitFor(() =>
      expect(screen.queryByRole("dialog") === null).toBe(true),
    );
    await user.click(screen.getByRole("button", { name: "ref 바꾸기" }));
    const again = await screen.findByRole("dialog", { name: "ref 바꾸기" });
    const field = within(again).getByLabelText("ref") as HTMLInputElement;
    await user.clear(field);
    await user.type(field, "v2");
    await user.click(within(again).getByRole("button", { name: "바꾸기" }));
    expect(
      await screen.findByText("따라가는 ref를 바꿨습니다: v2"),
    ).toBeDefined();
    expect(sentGenerations(api.calls)).toEqual(["3", "4"]);
  });

  // A call held while offline is sent with the generation it was pressed at,
  // even when the page has read a newer one by the time it goes.
  const pressedThenMovedOn = async (
    services: { queryClient: import("@tanstack/react-query").QueryClient },
    calls: readonly Recorded[],
    press: () => Promise<void>,
  ) => {
    onlineManager.setOnline(false);
    try {
      await press();
      // Held, not sent.
      expect(writes(calls)).toEqual([]);
      const read = services.queryClient
        .getQueryCache()
        .findAll()
        .find(
          (query) =>
            (query.state.data as SkillRepositoryDetail | undefined)?.repository
              ?.id === REPOSITORY_ID,
        );
      if (!read) throw new Error("the repository was not read");
      const data = read.state.data as SkillRepositoryDetail;
      act(() => {
        services.queryClient.setQueryData(read.queryKey, {
          ...data,
          repository: {
            ...data.repository,
            generation: skillRepositoryGenerationSchema.parse(4),
          },
        });
      });
      // The page renders what it read before the held call goes.
      await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    } finally {
      onlineManager.setOnline(true);
    }
  };

  test("지금 확인은 누른 때의 세대를 보낸다. 보내기 전에 화면이 새 세대를 읽어도 같다", async () => {
    const { api, services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail()),
      [`POST ${ONE}/check`]: () =>
        json(200, { ...detail(), outcome: "checked" }),
    });
    const user = await setupUser();
    const button = await screen.findByRole("button", { name: "지금 확인" });
    await pressedThenMovedOn(services, api.calls, () => user.click(button));
    await waitFor(() => expect(writes(api.calls).length).toBe(1));
    expect(sentGenerations(api.calls)).toEqual(["3"]);
  });

  test("알림 확인은 누른 때의 세대를 보낸다. 보내기 전에 화면이 새 세대를 읽어도 같다", async () => {
    const { api, services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail([noticed(1, "pdf")])),
      [`POST ${ONE}/skills/${skillId(1)}/acknowledge`]: () =>
        json(200, {
          ...detail([acknowledged(noticed(1, "pdf"))]),
          receipt_id: RECEIPT_ID,
        }),
    });
    const user = await setupUser();
    const button = await screen.findByRole("button", {
      name: "pdf 알림 확인함",
    });
    await pressedThenMovedOn(services, api.calls, () => user.click(button));
    await waitFor(() => expect(writes(api.calls).length).toBe(1));
    expect(sentGenerations(api.calls)).toEqual(["3"]);
  });

  test("스위치 확인창은 연 때의 세대를 보낸다. 그사이 화면이 새 세대를 읽어도 같다", async () => {
    let generation = GENERATION;
    let reads = 0;
    const { api, services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => {
        reads += 1;
        return json(200, detail([on(1, "pdf")], { generation }));
      },
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () =>
        apiError(412, "VERSION_MISMATCH", "Changed", false, {
          reason_code: "repository_changed",
          current_generation: 4,
        }),
    });
    const user = await setupUser();
    await user.click(await toggle("pdf"));
    const dialog = await screen.findByRole("dialog", { name: "스킬 끄기" });
    generation = skillRepositoryGenerationSchema.parse(4);
    const before = reads;
    void services.queryClient.invalidateQueries({ queryKey: [] });
    await waitFor(() => expect(reads).toBeGreaterThan(before));
    await waitFor(() => expect(services.queryClient.isFetching()).toBe(0));
    await user.click(within(dialog).getByRole("button", { name: "끄기" }));
    await waitFor(() => expect(writes(api.calls).length).toBe(1));
    expect(sentGenerations(api.calls)).toEqual(["3"]);
  });
});

describe("저장소 확인과 ref", () => {
  test("지금 확인은 목록을 다시 읽은 결과를 말한다", async () => {
    const { api } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail()),
      [`POST ${ONE}/check`]: () =>
        json(200, { ...detail(), outcome: "checked" }),
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "지금 확인" }));
    expect(
      await screen.findByText("확인이 끝났습니다. 결과: 목록을 읽음"),
    ).toBeDefined();
    expect(writes(api.calls)).toEqual([["POST", `${ONE}/check`, null]]);
    expect(sentGenerations(api.calls)).toEqual(["3"]);
  });

  test("지금 확인을 누른 단추는 확인하는 동안과 끝난 뒤에도 초점을 지키고, 그사이 다시 눌러도 보내지 않는다", async () => {
    const held: { answer: (() => void) | null } = { answer: null };
    const { api } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail()),
      [`POST ${ONE}/check`]: () =>
        new Promise<Response>((resolve) => {
          held.answer = () =>
            resolve(json(200, { ...detail(), outcome: "checked" }));
        }),
    });
    const user = await setupUser();
    const button = await screen.findByRole("button", { name: "지금 확인" });
    button.focus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(held.answer === null).toBe(false));
    expect(button.getAttribute("aria-disabled")).toBe("true");
    // A browser drops the focus of a button disabled under it; happy-dom
    // keeps it, so the button itself must stay enabled.
    expect((button as HTMLButtonElement).disabled).toBe(false);
    expect(document.activeElement === button).toBe(true);
    await user.keyboard("{Enter}");
    await user.click(button);
    held.answer?.();
    expect(
      await screen.findByText("확인이 끝났습니다. 결과: 목록을 읽음"),
    ).toBeDefined();
    await waitFor(() =>
      expect(button.getAttribute("aria-disabled") === null).toBe(true),
    );
    expect(document.activeElement === button).toBe(true);
    expect(writes(api.calls)).toEqual([["POST", `${ONE}/check`, null]]);
  });

  test("이미 도는 확인이 있으면 밀렸다고 말한다", async () => {
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail()),
      [`POST ${ONE}/check`]: () =>
        json(200, { ...detail(), outcome: "queued" }),
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "지금 확인" }));
    expect(
      await screen.findByText(
        "이미 도는 확인이 있어, 그 확인이 끝나면 한 번 더 읽습니다.",
      ),
    ).toBeDefined();
  });

  test("ref를 바꾸면 새 ref를 보내고, 없는 ref는 대화상자에 이유가 보인다", async () => {
    let ref = "main";
    const { api } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail(ANTHROPIC, { ref })),
      [`PUT ${ONE}/ref`]: async (request) => {
        const body = (await request.json()) as { ref: string };
        if (body.ref === "gone")
          return apiError(400, "BAD_REQUEST", "No commit", false, {
            reason_code: "ref_not_found",
          });
        ref = body.ref;
        return json(200, {
          ...detail(ANTHROPIC, { ref }),
          receipt_id: RECEIPT_ID,
          check: "checked",
        });
      },
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "ref 바꾸기" }));
    const dialog = await screen.findByRole("dialog", { name: "ref 바꾸기" });
    const input = within(dialog).getByLabelText("ref") as HTMLInputElement;
    expect(input.value).toBe("main");
    // A ref is required here; only adding can leave it out.
    expect(dialog.textContent).toContain("브랜치, 태그 또는 40자 커밋입니다.");
    expect(dialog.textContent).not.toContain("비우면");
    await user.clear(input);
    await user.type(input, "gone");
    await user.click(within(dialog).getByRole("button", { name: "바꾸기" }));
    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      "저장소에서 그 ref를 찾지 못했습니다.",
    );
    await user.clear(input);
    await user.type(input, "v2");
    await user.click(within(dialog).getByRole("button", { name: "바꾸기" }));
    expect(
      await screen.findByText("따라가는 ref를 바꿨습니다: v2"),
    ).toBeDefined();
    expect(writes(api.calls)).toEqual([
      ["PUT", `${ONE}/ref`, { ref: "gone" }],
      ["PUT", `${ONE}/ref`, { ref: "v2" }],
    ]);
    expect(sentGenerations(api.calls)).toEqual(["3", "3"]);
    // The dialog closes while the page still reads the change; the button
    // that opened it takes the focus back all the same.
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe("ref 바꾸기"),
    );
  });
});

describe("저장소 제거", () => {
  test("제거 대화상자가 회수되는 것과 남는 것을 말하고, 확인하면 제거된 저장소로 보인다", async () => {
    let state: SkillRepositoryView["state"] = "active";
    const current = () =>
      detail(
        [on(1, "pdf"), on(2, "docx"), skill(3, "pptx")],
        state === "removed"
          ? { state, removed_by: USER_ID, removed_at: AT }
          : {},
      );
    const { api } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, current()),
      [`DELETE ${ONE}`]: () => {
        state = "removed";
        return json(200, {
          repository: current().repository,
          receipt_id: RECEIPT_ID,
        });
      },
    });
    const user = await setupUser();
    const zone = (
      await screen.findByRole("heading", { name: "위험 구역" })
    ).closest("section") as HTMLElement;
    await user.click(within(zone).getByRole("button", { name: "저장소 제거" }));
    const dialog = await screen.findByRole("dialog", { name: "저장소 제거" });
    expect(dialog.textContent).toContain(
      "제거하면 이 저장소의 스킬이 모두 회수됩니다. 지금 켜 둔 스킬은 2개입니다.",
    );
    expect(dialog.textContent).toContain(
      "새 세션은 이 저장소의 스킬을 받지 못하고, 에이전트가 필수로 지정했어도 스킬 없이 시작합니다.",
    );
    expect(dialog.textContent).toContain(
      "이미 시작한 세션은 고정한 버전을 끝까지 쓰며",
    );
    expect(dialog.textContent).toContain(
      "같은 저장소를 다시 추가하면 되살아나고, 스위치는 모두 꺼진 채로 시작합니다.",
    );
    expect(dialog.textContent).toContain("anthropics/skills");
    expect(writes(api.calls)).toEqual([]);

    await user.click(within(dialog).getByRole("button", { name: "제거" }));
    expect(
      await screen.findByText(
        "anthropics/skills 저장소를 제거했습니다. 스킬이 모두 회수됐습니다.",
      ),
    ).toBeDefined();
    expect(writes(api.calls)).toEqual([["DELETE", ONE, null]]);
    await waitFor(() =>
      expect(
        screen.queryByRole("heading", { name: "위험 구역" }) === null,
      ).toBe(true),
    );
    expect(
      screen.getByText(/제거된 저장소입니다\. 스킬은 모두 회수되어/),
    ).toBeDefined();
    // The button that opened the dialog went with the danger zone.
    await waitFor(() =>
      expect([
        document.activeElement?.tagName,
        document.activeElement?.textContent,
      ]).toEqual(["H1", "anthropics/skills"]),
    );
    // Nothing of a removed repository can be changed from here, and its
    // skills read as withdrawn whatever their switches said.
    for (const control of screen.getAllByRole("switch")) {
      expect(control.hasAttribute("disabled")).toBe(true);
      expect(control.getAttribute("aria-checked")).toBe("false");
    }
    const table = screen.getByRole("table", { name: "스킬" });
    expect(within(table).getAllByText("회수됨")).toHaveLength(3);
    expect(within(table).queryByText("유효") === null).toBe(true);
    expect(screen.queryByRole("button", { name: "지금 확인" }) === null).toBe(
      true,
    );
    expect(screen.queryByRole("button", { name: "ref 바꾸기" }) === null).toBe(
      true,
    );
  });

  test("취소하면 아무것도 보내지 않는다", async () => {
    const { api } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail()),
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "저장소 제거" }),
    );
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "취소" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog") === null).toBe(true),
    );
    expect(writes(api.calls)).toEqual([]);
  });
});

// See settings-skills.test.tsx: the interval needs Query's browser answer.
// The page reads every POLL_MS for WINDOW_MS, as the harness shortens them.
const { pollMs: POLL_MS, waitMs: WINDOW_MS } = REPOSITORY_WAIT_IN_TESTS;
/** A step between reads: a twelfth of one, as 250 ms is of 3 s. */
const STEP_MS = POLL_MS / 12;
/**
 * How far one test may move the fake clock. bun compares its own timers, the
 * test's timeout among them, with the fake clock while it is on, and that
 * clock starts at zero. Moved past the timeout's deadline (the machine's
 * uptime plus the timeout), the runner fires that timer over and over until
 * the real deadline and fails the test as timed out, and the tests after it
 * for as long again. A CI machine boots for its job; under the timeout alone
 * no machine has a deadline that early.
 */
const FAKE_CLOCK_LIMIT_MS = 10_000;

/**
 * How long a test may keep the fake clock on in real time: the timeout CI
 * runs tests under. With the fake clock on, no timer fires in real time, the
 * test's timeout included, so a wait that never ends there would never be
 * failed. A process ending is not a timer: a `sleep` each test starts wakes
 * the loop on time, and the real clock is given back so the test's timeout
 * fires.
 */
const FAKE_CLOCK_REAL_LIMIT_MS = 15_000;

/** What moves the fake clock. In a session only `settle` does, by these. */
const CLOCK_MOVES = [
  "advanceTimersByTime",
  "advanceTimersToNextTimer",
  "runAllTimers",
  "runOnlyPendingTimers",
  "setSystemTime",
] as const;
const clockMoves = Object.fromEntries(
  CLOCK_MOVES.map((name) => [name, jest[name]]),
) as Pick<typeof jest, (typeof CLOCK_MOVES)[number]>;
// vi moves the same clock under its own names: those it has are held too.
const viClock = vi as unknown as Record<string, unknown>;
const VI_MOVES = CLOCK_MOVES.filter(
  (name) => typeof viClock[name] === "function",
);
const viMoves = Object.fromEntries(
  VI_MOVES.map((name) => [name, viClock[name]]),
);

/**
 * The polling run of the test now running. A test that runs out of time is
 * failed while its body runs on; that body must not move or give back the
 * clock under the next test. The hook takes the clock back, and the body
 * stops at its next step.
 */
type Session = { stale: boolean; readonly server: boolean };
let polled: Session | null = null;
const parked = new Promise<never>(() => {});

/** The real clock, its jest calls and Query's answer, as before a session. */
function giveBack(run: Session | null) {
  jest.useRealTimers();
  Object.assign(jest, clockMoves);
  Object.assign(vi, viMoves);
  if (run !== null) environmentManager.setIsServer(() => run.server);
}

/** This test's real-time limit on the fake clock. */
let watch: {
  readonly sleep: ReturnType<typeof Bun.spawn>;
  done: boolean;
} | null = null;
/** The limit ran out in this test: it fails, whatever its body did after. */
let ranOut = false;

function unwatch() {
  if (watch === null) return;
  watch.done = true;
  watch.sleep.kill();
  watch = null;
}

/** Gives the real clock back `limitMs` from now, whatever the test waits on. */
function watchClock(limitMs = FAKE_CLOCK_REAL_LIMIT_MS) {
  unwatch();
  const sleep = Bun.spawn(["sleep", String(limitMs / 1000)], {
    stdout: "ignore",
    stderr: "ignore",
  });
  sleep.unref();
  const own = { sleep, done: false };
  watch = own;
  void sleep.exited.then(() => {
    if (own.done) return;
    own.done = true;
    const run = polled;
    polled = null;
    if (run !== null) run.stale = true;
    giveBack(run);
    // Not left to what failed to give it back.
    jest.useRealTimers();
    ranOut = true;
    // A body that takes the fake clock again is watched again.
    watchClock();
  });
}

beforeEach(() => {
  ranOut = false;
  watchClock();
});

/** What every test ends with: the clock given back, and why it fails. */
function endTest() {
  unwatch();
  const run = polled;
  polled = null;
  if (run !== null) run.stale = true;
  // On with no session running, the clock was not given back where it was
  // taken: it goes back here, and the test says so.
  const left = run === null && jest.isFakeTimers();
  giveBack(run);
  if (left) throw new Error("the fake clock was left on after the test");
  if (ranOut)
    throw new Error(
      "the real-time limit on the fake clock ran out in the test",
    );
}
afterEach(endTest);

/**
 * Moves the fake clock to `at` a read at a time, so each read the page
 * makes on the way is answered before the next is due, and `holds` is true
 * after every step.
 */
const clockTo = async (
  settle: (
    until: () => boolean,
    stepMs?: number,
    steps?: number,
  ) => Promise<void>,
  at: number,
  holds: () => boolean,
) => {
  for (let left = at - Date.now(); left > 0; left = at - Date.now()) {
    await settle(() => false, Math.min(POLL_MS, left), 1);
    expect(holds()).toBe(true);
  }
};

async function polling(
  run: (
    settle: (
      until: () => boolean,
      stepMs?: number,
      steps?: number,
    ) => Promise<void>,
  ) => Promise<void>,
) {
  const own: Session = { stale: false, server: environmentManager.isServer() };
  polled = own;
  environmentManager.setIsServer(() => false);
  jest.useFakeTimers();
  for (const name of CLOCK_MOVES)
    Object.assign(jest, {
      [name]: () => {
        throw new Error(`move the fake clock with settle(), not jest.${name}`);
      },
    });
  for (const name of VI_MOVES)
    Object.assign(vi, {
      [name]: () => {
        throw new Error(`move the fake clock with settle(), not vi.${name}`);
      },
    });
  try {
    await run(async (until, stepMs = STEP_MS, steps = 40) => {
      // Stale before anything else: the DOM it would read is gone, or the
      // next test's.
      for (let step = 0; ; step++) {
        if (own.stale) return parked;
        if (step >= steps || until()) return;
        // The fake clock itself, which started at zero with the session.
        const to = performance.now() + stepMs;
        if (to > FAKE_CLOCK_LIMIT_MS)
          throw new Error(
            `the fake clock would move to ${to} ms, past ${FAKE_CLOCK_LIMIT_MS} ms`,
          );
        try {
          await act(async () => {
            clockMoves.advanceTimersByTime.call(jest, stepMs);
          });
        } catch (error) {
          if (own.stale) return parked;
          throw error;
        }
      }
    });
  } finally {
    if (polled === own) {
      polled = null;
      giveBack(own);
    }
  }
}

describe("가짜 시계 세션", () => {
  const real = () =>
    !jest.isFakeTimers() &&
    CLOCK_MOVES.every((name) => jest[name] === clockMoves[name]) &&
    VI_MOVES.every((name) => viClock[name] === viMoves[name]);
  let server = false;

  test("시험마다 실제 시간 상한이 걸려 있다", () => {
    expect(watch?.done).toBe(false);
  });

  test("끝난 세션은 실제 시계와 Query의 판정을 돌려준다", async () => {
    server = environmentManager.isServer();
    await polling(async (settle) => {
      expect(jest.isFakeTimers()).toBe(true);
      expect(environmentManager.isServer()).toBe(false);
      await settle(() => false, STEP_MS, 2);
    });
    expect(real()).toBe(true);
    expect(environmentManager.isServer()).toBe(server);
  });

  test("세션 안에서는 settle만 가짜 시계를 옮기고, 한도를 넘겨 옮기지 않는다", async () => {
    await polling(async (settle) => {
      for (const name of CLOCK_MOVES)
        expect(() => (jest[name] as (ms?: number) => void)(60_000)).toThrow(
          "move the fake clock with settle()",
        );
      // vi.advanceTimersByTime among them, which moves the same clock.
      expect(VI_MOVES).toContain("advanceTimersByTime");
      for (const name of VI_MOVES)
        expect(() => (viClock[name] as (ms?: number) => void)(60_000)).toThrow(
          "move the fake clock with settle()",
        );
      await expect(
        settle(() => false, FAKE_CLOCK_LIMIT_MS + 1, 1),
      ).rejects.toThrow(`past ${FAKE_CLOCK_LIMIT_MS} ms`);
      expect(performance.now()).toBe(0);
      await settle(() => false, STEP_MS, 2);
      expect(performance.now()).toBe(2 * STEP_MS);
    });
  });

  test("시험이 끝난 뒤에도 도는 세션을 남긴다", () => {
    server = environmentManager.isServer();
    // As a body a timed-out test leaves running.
    void polling(() => parked);
    expect(jest.isFakeTimers()).toBe(true);
  });

  test("그 세션의 시계와 판정은 다음 시험 전에 돌아와 있다", async () => {
    expect(real()).toBe(true);
    expect(environmentManager.isServer()).toBe(server);
    await new Promise((resolve) => setTimeout(resolve, 1));
  });

  test("실제 시간으로 상한을 넘긴 세션은 가짜 시계를 돌려주어, 시험의 timeout이 울릴 수 있다", async () => {
    server = environmentManager.isServer();
    watchClock(100);
    void polling(() => parked);
    expect(jest.isFakeTimers()).toBe(true);
    // No timer runs in real time now; a process ending does.
    await Bun.spawn(["sleep", "0.5"]).exited;
    expect(real()).toBe(true);
    expect(environmentManager.isServer()).toBe(server);
    // Watched again, and the test told so; this one ran out on purpose.
    expect(watch?.done).toBe(false);
    expect(ranOut).toBe(true);
    ranOut = false;
  });

  test("상한이 다한 시험과 가짜 시계를 켜 둔 시험은, 몸체가 통과해도 끝에서 실패한다", () => {
    try {
      ranOut = true;
      expect(() => endTest()).toThrow(
        "the real-time limit on the fake clock ran out in the test",
      );
      ranOut = false;
      jest.useFakeTimers();
      expect(() => endTest()).toThrow(
        "the fake clock was left on after the test",
      );
      expect(jest.isFakeTimers()).toBe(false);
    } finally {
      ranOut = false;
      jest.useRealTimers();
      watchClock();
    }
  });
});

describe("스킬을 켠 결과", () => {
  const before = skill(1, "pdf", {
    name_owner: "github",
    current_version_id: VERSION_ID,
    last_check: check(),
  });
  const blocked = check({
    result: "blocked",
    version_id: null,
    blocks: [{ rule: "file_type", paths: ["a.tar.gz"], samples: [] }],
  });

  test.each([
    [
      "새 검사가 밀리면 앞 버전이 보인다고 말한다",
      on(1, "pdf"),
      "queued",
      "pdf 스킬을 켰습니다. 현재 버전이 에이전트 설정 화면에 보입니다. 새 내용을 검사하면 그 결과가 표의 이 행에 보입니다.",
    ],
    [
      "새 내용이 막히면 앞 버전이 남았다고 말한다",
      { ...on(1, "pdf"), last_check: blocked },
      "checked",
      "pdf 스킬을 켰습니다. 현재 버전을 계속 씁니다. 마지막 검사는 통과하지 못했고, 이유는 표에 보입니다.",
    ],
  ] as const)(
    "버전이 있던 스킬을 켰을 때 %s",
    async (_name, after, outcome, text) => {
      let skills: SkillRepositorySkillView[] = [before];
      renderAt(PAGE, {
        ...asOwner,
        [`GET ${ONE}`]: () => json(200, detail(skills)),
        [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () => {
          skills = [after];
          return json(200, {
            ...detail(skills),
            receipt_id: RECEIPT_ID,
            check: outcome,
          });
        },
      });
      const user = await setupUser();
      await user.click(await toggle("pdf"));
      expect(await screen.findByText(text)).toBeDefined();
      expect(screen.queryByText(/자동 검사를 통과해/) === null).toBe(true);
    },
  );

  test("켜는 검사에서 SKILL.md의 이름이 달라져 있으면 스위치가 꺼지고 그 이유가 행에 남는다", async () => {
    let skills = [skill(1, "pdf")];
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail(skills)),
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () => {
        skills = [
          skill(1, "pdf", {
            name: "pdf-tools",
            last_check: check({
              result: "rejected",
              version_id: null,
              issues: [
                {
                  path: "SKILL.md",
                  code: "name_changed",
                  message:
                    'It was switched on as "pdf" and now names "pdf-tools"; switch it on again under that name.',
                },
              ],
            }),
          }),
        ];
        return json(200, {
          ...detail(skills),
          receipt_id: RECEIPT_ID,
          check: "checked",
        });
      },
    });
    const user = await setupUser();
    await user.click(await toggle("pdf"));
    // Said under the name it was switched on as; the row reads the new one.
    expect(
      await screen.findByText(
        "pdf 스킬의 스위치가 다시 꺼졌습니다. 검사가 껐으면 그 이유가 표에 보입니다.",
      ),
    ).toBeDefined();
    const row = await rowOf("pdf-tools");
    expect(row.textContent).toContain(
      "SKILL.md의 이름이 켤 때의 이름과 달라 스위치를 껐습니다. 다시 켜면 지금 보이는 이름으로 켜집니다.",
    );
    // The server's sentence tells the reader to switch it on again; the row
    // keeps to its own words, beside a switch that may be withheld.
    expect(row.textContent).not.toContain("switch it on again");
    expect(row.textContent).not.toContain("다른 스킬");
    expect((await toggle("pdf-tools")).getAttribute("aria-checked")).toBe(
      "false",
    );
  });

  test("켜는 확인이 저장소를 읽지 못해 스킬을 검사하지 못했으면, 검사가 끝나기를 기다리라고 하지 않고 그렇게 말한다", async () => {
    const unread: Partial<SkillRepositoryView> = {
      last_sync: {
        at: AT,
        trigger: { kind: "enable", user_id: USER_ID },
        commit: null,
        result: "github_unavailable",
        issues: [],
      },
    };
    let skills = [skill(1, "pdf")];
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail(skills, unread)),
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () => {
        skills = [skill(1, "pdf", { status: "checking", enabled: true })];
        return json(200, {
          ...detail(skills, unread),
          receipt_id: RECEIPT_ID,
          check: "checked",
        });
      },
    });
    const user = await setupUser();
    await user.click(await toggle("pdf"));
    expect(
      await screen.findByText(
        "pdf 스킬을 켰습니다. 켜면서 한 확인은 이 스킬까지 검사하지 못했습니다. 지금 확인을 누르면 저장소 확인을 다시 시도합니다.",
      ),
    ).toBeDefined();
    expect(screen.queryByText(/검사가 끝나면 상태가 바뀝니다/) === null).toBe(
      true,
    );
  });

  test("바뀐 이름을 다른 스킬이 쓰고 있어도, 꺼진 까닭은 이름이 바뀐 것이라고 말한다", async () => {
    let skills = [skill(1, "pdf")];
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail(skills)),
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () => {
        skills = [
          skill(1, "pdf", {
            name: "docx",
            status: "conflict",
            name_owner: "upload",
            last_check: check({
              result: "rejected",
              version_id: null,
              issues: [
                {
                  path: "SKILL.md",
                  code: "name_changed",
                  message:
                    'It was switched on as "pdf" and now names "docx"; switch it on again under that name.',
                },
              ],
            }),
          }),
        ];
        return json(200, {
          ...detail(skills),
          receipt_id: RECEIPT_ID,
          check: "checked",
        });
      },
    });
    const user = await setupUser();
    await user.click(await toggle("pdf"));
    expect(
      await screen.findByText(
        "pdf 스킬의 스위치가 다시 꺼졌습니다. 검사가 껐으면 그 이유가 표에 보입니다.",
      ),
    ).toBeDefined();
    const row = await rowOf("docx");
    expect(row.textContent).toContain(
      "SKILL.md의 이름이 켤 때의 이름과 달라 스위치를 껐습니다. 다시 켜면 지금 보이는 이름으로 켜집니다.",
    );
    expect(row.textContent).toContain(
      "업로드한 스킬이 이 이름을 쓰고 있습니다. 이름은 먼저 가진 스킬의 것입니다.",
    );
    expect(row.textContent).not.toContain("switch it on again");
    expect((await toggle("docx")).hasAttribute("disabled")).toBe(true);
  });

  test("ref를 바꾼 대화상자가 닫힐 때, 화면이 아직 다시 읽는 중이어도 대화상자를 연 단추는 초점을 받을 수 있다", async () => {
    let read: (() => void) | null = null;
    let changed = false;
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: async () => {
        // The read after the change answers only when the test lets it.
        if (changed)
          await new Promise<void>((resolve) => {
            read = resolve;
          });
        return json(200, detail(ANTHROPIC, { ref: changed ? "v2" : "main" }));
      },
      [`PUT ${ONE}/ref`]: () => {
        changed = true;
        return json(200, {
          ...detail(ANTHROPIC, { ref: "v2" }),
          receipt_id: RECEIPT_ID,
          check: "checked",
        });
      },
    });
    const user = await setupUser();
    const opener = await screen.findByRole("button", { name: "ref 바꾸기" });
    await user.click(opener);
    const dialog = await screen.findByRole("dialog", { name: "ref 바꾸기" });
    const input = within(dialog).getByLabelText("ref");
    await user.clear(input);
    await user.type(input, "v2");
    await user.click(within(dialog).getByRole("button", { name: "바꾸기" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog") === null).toBe(true),
    );
    expect(read === null).toBe(false);
    expect(opener.hasAttribute("disabled")).toBe(false);
    expect(opener.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement?.textContent).toBe("ref 바꾸기");
    // It does not open on the ref from before, which the page still shows.
    await user.click(opener);
    expect(screen.queryByRole("dialog") === null).toBe(true);
    await act(async () => {
      read?.();
    });
  });

  test("빈칸만 적은 ref는 보내지 않는다", async () => {
    const { api } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail()),
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "ref 바꾸기" }));
    const dialog = await screen.findByRole("dialog", { name: "ref 바꾸기" });
    const input = within(dialog).getByLabelText("ref");
    await user.clear(input);
    await user.type(input, "   ");
    expect((input as HTMLInputElement).validity.patternMismatch).toBe(true);
    await user.click(within(dialog).getByRole("button", { name: "바꾸기" }));
    expect(writes(api.calls)).toEqual([]);
    // Past the field's own check, the form still sends nothing.
    fireEvent.submit(input.closest("form") as HTMLFormElement);
    await act(async () => {
      await new Promise((done) => setTimeout(done, 20));
    });
    expect(writes(api.calls)).toEqual([]);
    expect(screen.queryByRole("dialog") === null).toBe(false);
    // A line separator around a ref is trimmed like a space, not refused.
    fireEvent.change(input, {
      target: { value: `v2${String.fromCharCode(0x2028)}` },
    });
    expect((input as HTMLInputElement).validity.patternMismatch).toBe(false);
  });

  test("꺼진 채 원본에서 사라진 스킬은 켤 수 없고, 버전이 사라진 스킬은 그 이유가 보인다", async () => {
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () =>
        json(
          200,
          detail([
            skill(1, "pdf", { present: false }),
            skill(2, "docx", {
              status: "failed",
              enabled: true,
              name_owner: "github",
              last_check: check(),
            }),
          ]),
        ),
    });
    const gone = await toggle("pdf");
    expect(gone.hasAttribute("disabled")).toBe(true);
    expect(gone.getAttribute("aria-checked")).toBe("false");
    expect((await rowOf("docx")).textContent).toContain(
      "현재 버전이 없습니다. 통과한 버전이 있었다면 관리자가 거절하거나 보관한 것입니다. 원본이 바뀌어 다음 확인이 통과하면 새 버전이 생깁니다.",
    );
  });

  test.each([
    [
      "skill_listing_refused",
      apiError(400, "BAD_REQUEST", "The listing check refuses it", false, {
        reason_code: "skill_listing_refused",
      }),
      "목록 검사가 이 디렉터리를 거절해서 켤 수 없습니다. 이유는 표에 보입니다.",
    ],
    [
      "skill_missing",
      apiError(400, "BAD_REQUEST", "The directory is gone", false, {
        reason_code: "skill_missing",
      }),
      "원본 저장소에서 이 디렉터리가 사라져서 켤 수 없습니다.",
    ],
    [
      "repository_removed",
      apiError(400, "BAD_REQUEST", "The repository is removed", false, {
        reason_code: "repository_removed",
      }),
      "제거된 저장소입니다. 같은 GitHub 저장소를 다시 추가하면 되살아납니다.",
    ],
  ])("거절 %s는 그 이유의 문장으로 보인다", async (_code, refusal, text) => {
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail([skill(1, "pdf")])),
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () => refusal.clone(),
    });
    const user = await setupUser();
    await user.click(await toggle("pdf"));
    expect(await screen.findByText(text)).toBeDefined();
  });

  test.each([
    [
      "공개가 아니게 된 저장소",
      apiError(400, "BAD_REQUEST", "Only a public repository", false, {
        reason_code: "repository_not_public",
      }),
      "공개 저장소만 따라갈 수 있습니다. private과 internal 저장소는 받지 않습니다.",
    ],
    [
      "그 사이 바뀐 저장소",
      apiError(409, "REVISION_CONFLICT", "It changed meanwhile", false, {
        reason_code: "repository_changed",
      }),
      "그사이 저장소가 바뀌었습니다(제거, 되살리기, ref 변경). 화면을 다시 읽은 뒤 다시 시도합니다.",
    ],
  ])(
    "ref를 바꾸다 받은 거절(%s)은 대화상자에 그 이유로 보인다",
    async (_name, refusal, text) => {
      renderAt(PAGE, {
        ...asOwner,
        [`GET ${ONE}`]: () => json(200, detail()),
        [`PUT ${ONE}/ref`]: () => refusal.clone(),
      });
      const user = await setupUser();
      await user.click(
        await screen.findByRole("button", { name: "ref 바꾸기" }),
      );
      const dialog = await screen.findByRole("dialog", { name: "ref 바꾸기" });
      const input = within(dialog).getByLabelText("ref");
      await user.clear(input);
      await user.type(input, "v2");
      await user.click(within(dialog).getByRole("button", { name: "바꾸기" }));
      expect((await within(dialog).findByRole("alert")).textContent).toBe(text);
    },
  );
});

describe("서버가 읽기를 거절한 저장소 화면", () => {
  test("목록 읽기가 권한으로 거절되면 권한 없음 화면이고 추가 단추가 없다", async () => {
    const { container } = renderAt(TAB, {
      ...asOwner,
      [`GET ${LIST}`]: () => apiError(403, "FORBIDDEN", "Not a manager"),
    });
    await waitFor(() =>
      expect(
        container.querySelector('[data-status="forbidden"]') === null,
      ).toBe(false),
    );
    expect(screen.queryByRole("button", { name: "저장소 추가" }) === null).toBe(
      true,
    );
  });

  test("보던 저장소의 다음 읽기가 권한으로 거절되면 앞서 읽은 이름도 남지 않는다", async () => {
    let allowed = true;
    const { container } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () =>
        allowed
          ? json(200, detail())
          : apiError(403, "FORBIDDEN", "Not a manager"),
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () => {
        allowed = false;
        return apiError(403, "FORBIDDEN", "Not a manager");
      },
    });
    const user = await setupUser();
    await user.click(await toggle("pdf"));
    await waitFor(() =>
      expect(
        container.querySelector('[data-status="forbidden"]') === null,
      ).toBe(false),
    );
    expect(screen.queryByText("anthropics/skills") === null).toBe(true);
    expect(screen.queryByRole("switch") === null).toBe(true);
  });

  test("권한으로 거절된 저장소 화면은 다시 읽어도 사용처를 묻지 않는다", async () => {
    let allowed = true;
    let usageReads = 0;
    const refusal = () => apiError(403, "FORBIDDEN", "Not a manager");
    const { container, services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => (allowed ? json(200, detail()) : refusal()),
      [USAGE]: () => {
        usageReads++;
        return allowed ? nobody() : refusal();
      },
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () => {
        allowed = false;
        return refusal();
      },
    });
    const user = await setupUser();
    await user.click(await toggle("pdf"));
    await waitFor(() =>
      expect(
        container.querySelector('[data-status="forbidden"]') === null,
      ).toBe(false),
    );
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    const before = usageReads;
    await act(() => services.queryClient.invalidateQueries({ queryKey: [] }));
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(usageReads).toBe(before);
  });

  test("권한으로 거절된 저장소 화면을 다시 열어도 메뉴의 수를 다시 읽지 않는다", async () => {
    let allowed = true;
    let listReads = 0;
    const refusal = () => apiError(403, "FORBIDDEN", "Not a manager");
    const { container, history } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${LIST}`]: () => {
        listReads++;
        return allowed
          ? json(200, { items: [repository({ attention_count: 0 })] })
          : refusal();
      },
      [`GET ${ONE}`]: () =>
        allowed
          ? json(200, detail(ANTHROPIC, { attention_count: 2 }))
          : refusal(),
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () => {
        allowed = false;
        return refusal();
      },
    });
    const forbidden = () =>
      container.querySelector('[data-status="forbidden"]') !== null;
    const user = await setupUser();
    await user.click(await toggle("pdf"));
    await waitFor(() => expect(forbidden()).toBe(true));
    // The page's first read differed from the list (one more read), and the
    // refused switch read both again.
    await waitFor(() => expect(listReads).toBe(3));

    await act(async () => {
      history.push("/settings/workspace/skills");
    });
    await waitFor(() => expect(forbidden()).toBe(false));
    await act(async () => {
      history.push(PAGE);
    });
    await waitFor(() => expect(forbidden()).toBe(true));
    await act(async () => {
      await new Promise((done) => setTimeout(done, 50));
    });
    expect(listReads).toBe(3);
  });
});

describe("밀리거나 답이 없는 확인", () => {
  const listed = (n: number, result: "listed" | "github_unavailable") =>
    detail([on(1, "pdf")], {
      last_sync: {
        at: `2026-11-28T09:0${n}:00.000Z`,
        trigger: { kind: "manual", user_id: USER_ID },
        commit: sha("e"),
        result,
        issues: [],
      },
    });
  const said = (text: string) => screen.queryByText(text) !== null;
  const recorded = (result: string) =>
    `마지막 확인이 새로 기록됐습니다. 결과: ${result}`;
  const QUEUED = "이미 도는 확인이 있어, 그 확인이 끝나면 한 번 더 읽습니다.";
  const UNANSWERED =
    "요청이 끝까지 처리됐는지 알 수 없습니다. 적용됐을 수 있으니, 화면에 보이는 상태를 확인한 뒤 필요하면 다시 시도합니다.";
  const STOPPED =
    "화면이 다시 읽기를 멈췄습니다. 확인이나 검사가 아직 끝나지 않았을 수 있습니다. 지금 보이는 것은 마지막으로 읽은 상태이고, 화면을 다시 열면 새로 읽습니다.";
  const checkNow = () => screen.queryByRole("button", { name: "지금 확인" });

  test("밀린 확인은 스킬 행이 그대로여도 다시 읽어 새로 기록된 확인을 차례로 말하고, 기다리는 시간이 지나면 멈춘다", async () => {
    // The check that was running writes at the second read after the
    // answer, the queued one at the fourth.
    let reads: number | null = null;
    const current = () =>
      reads === null || reads < 2
        ? listed(0, "listed")
        : reads < 4
          ? listed(1, "listed")
          : listed(2, "github_unavailable");
    await polling(async (settle) => {
      renderAt(PAGE, {
        ...asOwner,
        [`GET ${ONE}`]: () => {
          if (reads !== null) reads++;
          return json(200, current());
        },
        [`POST ${ONE}/check`]: () => {
          reads = 0;
          return json(200, { ...current(), outcome: "queued" });
        },
      });
      await settle(() => checkNow() !== null);
      // The page reads for two minutes from the answer, a step after this.
      const asked = Date.now();
      fireEvent.click(checkNow() as HTMLElement);
      await settle(() => said(QUEUED));
      expect(said(QUEUED)).toBe(true);
      await settle(() => said(recorded("목록을 읽음")));
      expect(said(recorded("목록을 읽음"))).toBe(true);
      expect(said(QUEUED)).toBe(false);
      await settle(() => said(recorded("GitHub를 읽지 못함")));
      expect(said(recorded("GitHub를 읽지 못함"))).toBe(true);
      // Whose check wrote it the API does not say: the page reads on to the
      // end of its time, then stops with the last one it read.
      const before = reads ?? 0;
      // What was last said stays said through the window and after it.
      const kept = () => said(recorded("GitHub를 읽지 못함")) && !said(STOPPED);
      await clockTo(settle, Date.now() + 5 * POLL_MS, kept);
      expect(reads).toBeGreaterThanOrEqual(before + 4);
      // Still reading in the window's last seconds: a read falls between.
      await clockTo(settle, asked + WINDOW_MS - 2 * POLL_MS, kept);
      const near = reads ?? 0;
      await clockTo(settle, asked + WINDOW_MS - POLL_MS / 3, kept);
      expect(reads).toBeGreaterThan(near);
      await clockTo(settle, asked + WINDOW_MS + POLL_MS, kept);
      const stopped = reads;
      // Well past the window: a read the end schedules later still falls in.
      await clockTo(settle, Date.now() + 15 * POLL_MS, kept);
      expect<number | null>(reads).toBe(stopped);
    });
  });

  test("답이 오지 않은 확인은 그렇게 말하고, 다시 읽다가 새로 기록된 확인을 만나면 그것을 말한다", async () => {
    let reads: number | null = null;
    await polling(async (settle) => {
      renderAt(PAGE, {
        ...asOwner,
        [`GET ${ONE}`]: () => {
          if (reads !== null) reads++;
          return json(
            200,
            reads !== null && reads >= 3
              ? listed(1, "listed")
              : listed(0, "listed"),
          );
        },
        [`POST ${ONE}/check`]: () => {
          reads = 0;
          return apiError(503, "BACKEND_UNAVAILABLE", "Ran out of time", true);
        },
      });
      await settle(() => checkNow() !== null);
      fireEvent.click(checkNow() as HTMLElement);
      await settle(() => said(UNANSWERED));
      expect(said(UNANSWERED)).toBe(true);
      await settle(() => said(recorded("목록을 읽음")));
      expect(said(recorded("목록을 읽음"))).toBe(true);
      expect(said(UNANSWERED)).toBe(false);
    });
  });

  test("답이 오지 않은 확인 뒤 아무것도 기록되지 않으면, 기다리는 시간이 지난 뒤 끝을 보지 못했다고 말하고 멈춘다", async () => {
    let reads = 0;
    await polling(async (settle) => {
      renderAt(PAGE, {
        ...asOwner,
        [`GET ${ONE}`]: () => {
          reads++;
          return json(200, listed(0, "listed"));
        },
        [`POST ${ONE}/check`]: () =>
          apiError(503, "BACKEND_UNAVAILABLE", "Ran out of time", true),
      });
      await settle(() => checkNow() !== null);
      const asked = Date.now();
      fireEvent.click(checkNow() as HTMLElement);
      await settle(() => said(UNANSWERED));
      await clockTo(settle, asked + WINDOW_MS - POLL_MS, () => !said(STOPPED));
      expect(said(STOPPED)).toBe(false);
      // Counted the moment the end is said, as a read the end schedules comes after.
      await settle(
        () => said(STOPPED) || Date.now() >= asked + WINDOW_MS + POLL_MS,
        STEP_MS,
        1_000,
      );
      expect(said(STOPPED)).toBe(true);
      expect(said(UNANSWERED)).toBe(false);
      const stopped = reads;
      // Well past the window: a read the end schedules later still falls in.
      await settle(() => false, POLL_MS, 15);
      expect(reads).toBe(stopped);
    });
  });

  test("답이 오지 않은 ref 변경은 대화상자를 닫고 화면에서 말한다", async () => {
    await polling(async (settle) => {
      renderAt(PAGE, {
        ...asOwner,
        [`GET ${ONE}`]: () => json(200, listed(0, "listed")),
        [`PUT ${ONE}/ref`]: () =>
          apiError(503, "BACKEND_UNAVAILABLE", "Ran out of time", true),
      });
      const opener = () => screen.queryByRole("button", { name: "ref 바꾸기" });
      const dialog = () => screen.queryByRole("dialog", { name: "ref 바꾸기" });
      await settle(() => opener() !== null);
      fireEvent.click(opener() as HTMLElement);
      await settle(() => dialog() !== null);
      fireEvent.click(
        within(dialog() as HTMLElement).getByRole("button", { name: "바꾸기" }),
      );
      await settle(() => said(UNANSWERED));
      expect(said(UNANSWERED)).toBe(true);
      await settle(() => dialog() === null);
      expect(dialog() === null).toBe(true);
    });
  });

  test("버전이 있던 스킬을 켠 뒤 밀린 검사는 행이 유효인 채여도 다시 읽어 늦게 온 결과를 보인다", async () => {
    let skills: SkillRepositorySkillView[] = [
      skill(1, "pdf", {
        name_owner: "github",
        current_version_id: VERSION_ID,
        last_check: check(),
      }),
    ];
    let reads: number | null = null;
    await polling(async (settle) => {
      renderAt(PAGE, {
        ...asOwner,
        [`GET ${ONE}`]: () => {
          if (reads !== null && ++reads >= 3)
            skills = [
              {
                ...on(1, "pdf"),
                last_check: check({
                  result: "blocked",
                  version_id: null,
                  blocks: [
                    { rule: "file_type", paths: ["a.tar.gz"], samples: [] },
                  ],
                }),
              },
            ];
          return json(200, detail(skills));
        },
        [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () => {
          skills = [on(1, "pdf")];
          reads = 0;
          return json(200, {
            ...detail(skills),
            receipt_id: RECEIPT_ID,
            check: "queued",
          });
        },
      });
      const control = () => screen.queryByRole("switch", { name: "pdf" });
      await settle(() => control() !== null);
      fireEvent.click(control() as HTMLElement);
      const row = () => control()?.closest("[role=row]")?.textContent ?? "";
      await settle(() => row().includes("업데이트 막힘"));
      expect(row()).toContain("업데이트 막힘");
      expect(row()).toContain("a.tar.gz");
    });
  });

  test.each([
    ["서버 오류", (): Response => apiError(500, "INTERNAL_ERROR", "It broke")],
    [
      "끊긴 연결",
      (): Response => {
        throw new TypeError("fetch failed");
      },
    ],
  ])(
    "끝까지 처리됐는지 모르는 확인(%s)도 그렇게 말하고 다시 읽는다",
    async (_name, failure) => {
      let reads: number | null = null;
      await polling(async (settle) => {
        renderAt(PAGE, {
          ...asOwner,
          [`GET ${ONE}`]: () => {
            if (reads !== null) reads++;
            return json(
              200,
              reads !== null && reads >= 3
                ? listed(1, "listed")
                : listed(0, "listed"),
            );
          },
          [`POST ${ONE}/check`]: () => {
            reads = 0;
            return failure();
          },
        });
        await settle(() => checkNow() !== null);
        fireEvent.click(checkNow() as HTMLElement);
        await settle(() => said(UNANSWERED));
        expect(said(UNANSWERED)).toBe(true);
        await settle(() => said(recorded("목록을 읽음")));
        expect(said(recorded("목록을 읽음"))).toBe(true);
      });
    },
  );

  test.each([
    [
      "넘겨받은 확인",
      `POST ${ONE}/check`,
      () => json(200, { ...listed(0, "listed"), outcome: "lease_lost" }),
      () => fireEvent.click(checkNow() as HTMLElement),
    ],
    [
      "ref 변경 뒤 밀린 확인",
      `PUT ${ONE}/ref`,
      () =>
        json(200, {
          ...listed(0, "listed"),
          receipt_id: RECEIPT_ID,
          check: "queued",
        }),
      () =>
        fireEvent.click(
          within(screen.getByRole("dialog")).getByRole("button", {
            name: "바꾸기",
          }),
        ),
    ],
    [
      "답이 없는 ref 변경",
      `PUT ${ONE}/ref`,
      () => apiError(503, "BACKEND_UNAVAILABLE", "Ran out of time", true),
      () =>
        fireEvent.click(
          within(screen.getByRole("dialog")).getByRole("button", {
            name: "바꾸기",
          }),
        ),
    ],
  ] as const)(
    "%s 뒤에도 다시 읽어 새로 기록된 확인을 말한다",
    async (_name, route, answer, send) => {
      let reads: number | null = null;
      await polling(async (settle) => {
        renderAt(PAGE, {
          ...asOwner,
          [`GET ${ONE}`]: () => {
            if (reads !== null) reads++;
            return json(
              200,
              reads !== null && reads >= 3
                ? listed(1, "listed")
                : listed(0, "listed"),
            );
          },
          [route]: () => {
            reads = 0;
            return answer();
          },
        });
        await settle(() => checkNow() !== null);
        if (route.startsWith("PUT")) {
          fireEvent.click(screen.getByRole("button", { name: "ref 바꾸기" }));
          await settle(() => screen.queryByRole("dialog") !== null);
          fireEvent.change(
            within(screen.getByRole("dialog")).getByLabelText("ref"),
            { target: { value: "v2" } },
          );
        }
        send();
        await settle(() => said(recorded("목록을 읽음")));
        expect(said(recorded("목록을 읽음"))).toBe(true);
      });
    },
  );

  test("밀린 확인을 기다리는 사이 다시 누른 확인이 끝났다고 답해도, 밀린 확인은 계속 기다린다", async () => {
    let asked = 0;
    let reads: number | null = null;
    await polling(async (settle) => {
      renderAt(PAGE, {
        ...asOwner,
        [`GET ${ONE}`]: () => {
          if (reads !== null) reads++;
          return json(
            200,
            reads !== null && reads >= 3
              ? listed(1, "github_unavailable")
              : listed(0, "listed"),
          );
        },
        [`POST ${ONE}/check`]: () => {
          if (++asked === 2) reads = 0;
          return json(200, {
            ...listed(0, "listed"),
            outcome: asked === 1 ? "queued" : "checked",
          });
        },
      });
      await settle(() => checkNow() !== null);
      fireEvent.click(checkNow() as HTMLElement);
      await settle(() => said(QUEUED));
      await settle(() => checkNow()?.hasAttribute("disabled") === false);
      fireEvent.click(checkNow() as HTMLElement);
      await settle(() => said("확인이 끝났습니다. 결과: 목록을 읽음"));
      expect(said("확인이 끝났습니다. 결과: 목록을 읽음")).toBe(true);
      await settle(() => said(recorded("GitHub를 읽지 못함")));
      expect(said(recorded("GitHub를 읽지 못함"))).toBe(true);
    });
  });

  test("앞선 확인의 기록을 본 뒤 다시 누른 확인에 답이 없고 아무것도 기록되지 않으면, 그 끝을 보지 못했다고 말한다", async () => {
    let asked = 0;
    let reads: number | null = null;
    await polling(async (settle) => {
      renderAt(PAGE, {
        ...asOwner,
        [`GET ${ONE}`]: () => {
          if (reads !== null) reads++;
          return json(
            200,
            reads !== null && reads >= 2
              ? listed(1, "listed")
              : listed(0, "listed"),
          );
        },
        [`POST ${ONE}/check`]: () => {
          if (++asked === 1) {
            reads = 0;
            return json(200, { ...listed(0, "listed"), outcome: "queued" });
          }
          return apiError(503, "BACKEND_UNAVAILABLE", "Ran out of time", true);
        },
      });
      await settle(() => checkNow() !== null);
      fireEvent.click(checkNow() as HTMLElement);
      await settle(() => said(recorded("목록을 읽음")));
      expect(said(recorded("목록을 읽음"))).toBe(true);
      await settle(() => checkNow()?.hasAttribute("disabled") === false);
      const again = Date.now();
      fireEvent.click(checkNow() as HTMLElement);
      await settle(() => said(UNANSWERED));
      expect(said(UNANSWERED)).toBe(true);
      await clockTo(settle, again + WINDOW_MS - POLL_MS, () => !said(STOPPED));
      expect(said(STOPPED)).toBe(false);
      await settle(
        () => said(STOPPED) || Date.now() >= again + WINDOW_MS + POLL_MS,
        STEP_MS,
        1_000,
      );
      expect(said(STOPPED)).toBe(true);
    });
  });

  test("기다리는 시간이 지나도 검사가 끝나지 않으면 그렇게 말하고 다시 읽기를 멈춘다", async () => {
    let reads = 0;
    // The page reads for two minutes from when it opens, which its first
    // read follows at once.
    let opened = 0;
    await polling(async (settle) => {
      renderAt(PAGE, {
        ...asOwner,
        [`GET ${ONE}`]: () => {
          if (++reads === 1) opened = Date.now();
          return json(
            200,
            detail([skill(1, "pdf", { status: "checking", enabled: true })]),
          );
        },
      });
      await settle(() => reads > 2 || said(STOPPED), POLL_MS, 5);
      expect(said(STOPPED)).toBe(false);
      await clockTo(
        settle,
        opened + WINDOW_MS - 2 * POLL_MS,
        () => !said(STOPPED),
      );
      const near = reads;
      await clockTo(
        settle,
        opened + WINDOW_MS - POLL_MS / 3,
        () => !said(STOPPED),
      );
      expect(said(STOPPED)).toBe(false);
      expect(reads).toBeGreaterThan(near);
      await settle(
        () => said(STOPPED) || Date.now() >= opened + WINDOW_MS + POLL_MS,
        STEP_MS,
        1_000,
      );
      expect(said(STOPPED)).toBe(true);
      expect(reads).toBeGreaterThan(2);
      const stopped = reads;
      // Well past the window: a read the end schedules later still falls in.
      await settle(() => false, POLL_MS, 15);
      expect(reads).toBe(stopped);
    });
  });
});

describe("저장소가 제거되거나 화면을 떠난 뒤", () => {
  test.each([
    ["스킬 끄기", () => screen.queryByRole("switch", { name: "pdf" })],
    ["ref 바꾸기", () => screen.queryByRole("button", { name: "ref 바꾸기" })],
  ] as const)(
    "%s 대화상자를 연 사이 다른 곳에서 저장소가 제거되면 대화상자가 닫히고 다시 읽기를 멈춘다",
    async (name, opener) => {
      let removed = false;
      let reads = 0;
      await polling(async (settle) => {
        const { services } = renderAt(PAGE, {
          ...asOwner,
          [`GET ${ONE}`]: () => {
            reads++;
            return json(
              200,
              detail(
                [
                  on(1, "pdf"),
                  skill(2, "docx", { status: "checking", enabled: true }),
                ],
                removed
                  ? { state: "removed", removed_by: USER_ID, removed_at: AT }
                  : {},
              ),
            );
          },
        });
        const dialog = () => screen.queryByRole("dialog", { name });
        await settle(() => opener() !== null);
        fireEvent.click(opener() as HTMLElement);
        await settle(() => dialog() !== null);
        expect(dialog() === null).toBe(false);
        removed = true;
        await settle(() => dialog() === null);
        expect(dialog() === null).toBe(true);
        expect(
          screen.queryByText(/제거된 저장소입니다\. 스킬은 모두 회수되어/) ===
            null,
        ).toBe(false);
        const stopped = reads;
        // Step by step, as a read a removal schedules later would come between steps.
        await settle(() => false, POLL_MS, 45);
        expect(reads).toBe(stopped);
        expect(
          screen.queryByText(
            "화면이 다시 읽기를 멈췄습니다. 확인이나 검사가 아직 끝나지 않았을 수 있습니다. 지금 보이는 것은 마지막으로 읽은 상태이고, 화면을 다시 열면 새로 읽습니다.",
          ) === null,
        ).toBe(true);
        // Brought back elsewhere and read again: the dialog the removal
        // closed does not open by itself.
        removed = false;
        void services.queryClient.invalidateQueries();
        await settle(
          () =>
            screen.queryByText(/제거된 저장소입니다\. 스킬은 모두 회수되어/) ===
              null && opener() !== null,
        );
        expect(
          screen.queryByText(/제거된 저장소입니다\. 스킬은 모두 회수되어/) ===
            null,
        ).toBe(true);
        expect(dialog() === null).toBe(true);
      });
    },
  );

  test("제거한 뒤에 온 확인의 답은 제거했다는 안내를 지우지 않는다", async () => {
    let state: SkillRepositoryView["state"] = "active";
    let answer: (response: Response) => void = () => {};
    const current = () =>
      detail(
        [on(1, "pdf")],
        state === "removed"
          ? { state, removed_by: USER_ID, removed_at: AT }
          : {},
      );
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, current()),
      [`POST ${ONE}/check`]: () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
      [`DELETE ${ONE}`]: () => {
        state = "removed";
        return json(200, {
          repository: current().repository,
          receipt_id: RECEIPT_ID,
        });
      },
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "지금 확인" }));
    await user.click(
      await screen.findByRole("button", { name: "저장소 제거" }),
    );
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "제거",
      }),
    );
    const removedNotice =
      "anthropics/skills 저장소를 제거했습니다. 스킬이 모두 회수됐습니다.";
    expect(await screen.findByText(removedNotice)).toBeDefined();
    await act(async () => {
      answer(json(200, { ...current(), outcome: "checked" }));
      await new Promise((done) => setTimeout(done, 50));
    });
    expect(screen.queryByText(removedNotice) === null).toBe(false);
  });

  test("다른 저장소의 화면으로 옮기면 앞 저장소에서 들은 안내가 남지 않는다", async () => {
    const OTHER_ID = "5e6f7a8b-0000-4000-8000-000000000002";
    const { history } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail()),
      [`GET ${LIST}/${OTHER_ID}`]: () =>
        json(
          200,
          detail([skill(1, "pdf")], {
            id: OTHER_ID,
            repository: "acme/other-skills",
          }),
        ),
      [`POST ${ONE}/check`]: () =>
        json(200, { ...detail(), outcome: "checked" }),
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "지금 확인" }));
    expect(
      await screen.findByText("확인이 끝났습니다. 결과: 목록을 읽음"),
    ).toBeDefined();
    await act(async () => {
      history.push(`/settings/workspace/skills/repositories/${OTHER_ID}`);
    });
    expect(
      await screen.findByRole("heading", { name: "acme/other-skills" }),
    ).toBeDefined();
    expect(
      screen.queryByText("확인이 끝났습니다. 결과: 목록을 읽음") === null,
    ).toBe(true);
  });

  test("추가 응답이 대화상자를 떠난 뒤에 오면 화면을 옮기지 않는다", async () => {
    let answer: (response: Response) => void = () => {};
    const { api, history } = renderAt(TAB, {
      ...asOwner,
      [`GET ${LIST}`]: () => json(200, { items: [] }),
      "GET /v1/workspace/skills": () => json(200, { items: [] }),
      [`GET ${ONE}`]: () => json(200, detail([skill(1, "pdf")])),
      [`POST ${LIST}`]: () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "저장소 추가" }),
    );
    const dialog = await screen.findByRole("dialog");
    await user.type(
      within(dialog).getByLabelText("GitHub 저장소"),
      "anthropics/skills",
    );
    await user.click(within(dialog).getByRole("button", { name: "추가" }));
    await waitFor(() => expect(writes(api.calls)).toHaveLength(1));
    await act(async () => {
      history.push("/settings/workspace/skills");
    });
    expect(await screen.findByText("등록한 스킬이 없습니다.")).toBeDefined();
    await act(async () => {
      answer(
        json(201, {
          outcome: "registered",
          ...detail([skill(1, "pdf")]),
          receipt_id: RECEIPT_ID,
        }),
      );
      await new Promise((done) => setTimeout(done, 50));
    });
    expect(history.location.pathname).toBe("/settings/workspace/skills");
    expect(history.location.search).toBe("");
  });
});

describe("행과 경고의 표시", () => {
  test("이름이 같은 행의 스위치는 경로로 구별되고, 두 번 온 같은 이유는 한 번만 보인다", async () => {
    const other = {
      path: "SKILL.md",
      code: "dynamic_context",
      message: "Dynamic context is not accepted.",
    };
    const twice = {
      path: "agents/grader.md",
      code: "denied_path",
      message:
        "agents can run code or widen permissions and is never accepted.",
    };
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () =>
        json(
          200,
          detail([
            skill(1, "pdf", { present: false }),
            skill(2, "pdf", {
              path: "archive/pdf",
              present: false,
              status: "unavailable",
              issues: [twice, twice, twice, twice, twice, other],
            }),
          ]),
        ),
    });
    const row = await rowOf("pdf (archive/pdf)");
    expect(
      screen
        .getAllByRole("switch")
        .map((control) => control.getAttribute("aria-label")),
    ).toEqual(["pdf (skills/pdf)", "pdf (archive/pdf)"]);
    expect(row.textContent?.split("agents/grader.md: ").length).toBe(2);
    // Counted once, it leaves room for the issue after it.
    expect(row.textContent).toContain(
      "SKILL.md: Dynamic context is not accepted.",
    );
    expect(row.textContent).not.toMatch(/외 \d+개/);
  });

  test("마지막 확인이 목록 한도로 거절되면 그 한도가 이 화면의 말로 보인다", async () => {
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () =>
        json(
          200,
          detail([on(1, "pdf")], {
            last_sync: {
              at: AT,
              trigger: { kind: "daily", user_id: null },
              commit: null,
              result: "rejected",
              issues: [
                {
                  path: "",
                  code: "too_many_skills",
                  message: "A repository lists at most 200 skill directories",
                },
              ],
            },
          }),
        ),
    });
    await rowOf("pdf");
    expect(
      screen.getByText(
        "스킬 디렉터리가 너무 많습니다. A repository lists at most 200 skill directories",
      ),
    ).toBeDefined();
  });
});

describe("스킬 저장소의 다른 언어", () => {
  test.each([
    ["en", "Repositories", "Cannot be switched on", "Remove the repository"],
    ["ja", "リポジトリ", "オンにできません", "リポジトリの登録を解除"],
  ] as const)(
    "%s로도 상태와 동작이 그 언어로 보인다",
    async (locale, crumb, status, remove) => {
      renderAt(
        PAGE,
        { ...asOwner, [`GET ${ONE}`]: () => json(200, detail()) },
        locale,
      );
      expect(await screen.findByRole("link", { name: crumb })).toBeDefined();
      expect((await screen.findAllByText(status)).length).toBe(2);
      expect(screen.getByRole("button", { name: remove })).toBeDefined();
    },
  );
});

const USAGE = `GET ${ONE}/usage`;
const NEXT_VERSION_ID = "9a8b7c6d-0000-4000-8000-000000000002";
const THIRD_VERSION_ID = "9a8b7c6d-0000-4000-8000-000000000003";
const usage = (
  totals: { agents: number; sessions: number },
  ...skills: { skill_id: string; agents: number; sessions: number }[]
) => ({ [USAGE]: () => json(200, { ...totals, skills }) });
const dialog = () => screen.findByRole("dialog");

describe("쓰는 곳", () => {
  test("정보에 이 저장소의 스킬을 쓰는 에이전트와 끝나지 않은 세션 수를 보인다", async () => {
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail([on(1, "pdf")])),
      ...usage(
        { agents: 3, sessions: 5 },
        { skill_id: skillId(1), agents: 3, sessions: 5 },
      ),
    });
    expect(
      await screen.findByText("지정된 에이전트 3개 · 끝나지 않은 세션 5개"),
    ).toBeDefined();
  });

  test("수를 읽지 못하면 그렇다고 말한다", async () => {
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail([on(1, "pdf")])),
      [USAGE]: () => apiError(500, "INTERNAL", "boom"),
    });
    expect(
      await screen.findByText(
        "스킬이 지정된 에이전트와 세션 수를 읽지 못했습니다.",
      ),
    ).toBeDefined();
  });

  test("끄는 대화상자는 그 스킬을 쓰는 에이전트와 세션 수를 보인다", async () => {
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail([on(1, "pdf"), on(2, "docx")])),
      ...usage(
        { agents: 4, sessions: 6 },
        { skill_id: skillId(1), agents: 2, sessions: 1 },
        { skill_id: skillId(2), agents: 3, sessions: 5 },
      ),
    });
    await screen.findByText("지정된 에이전트 4개 · 끝나지 않은 세션 6개");
    const user = await setupUser();
    await user.click(await toggle("pdf"));
    expect((await dialog()).textContent).toContain(
      "지금 이 스킬이 지정된 에이전트는 2개이고, 이 스킬을 고정한 끝나지 않은 세션은 1개입니다.",
    );
  });

  test("제거 대화상자는 저장소의 스킬을 쓰는 에이전트와 세션 수를 보인다", async () => {
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail([on(1, "pdf"), on(2, "docx")])),
      ...usage(
        { agents: 4, sessions: 6 },
        { skill_id: skillId(1), agents: 2, sessions: 1 },
        { skill_id: skillId(2), agents: 3, sessions: 5 },
      ),
    });
    await screen.findByText("지정된 에이전트 4개 · 끝나지 않은 세션 6개");
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "저장소 제거" }));
    expect((await dialog()).textContent).toContain(
      "지금 이 저장소의 스킬이 지정된 에이전트는 4개이고, 이 저장소의 스킬을 고정한 끝나지 않은 세션은 6개입니다.",
    );
  });

  test("지정한 에이전트가 있는 스킬은 켜기 전에 묻고, 취소하면 보내지 않으며, 없는 스킬은 묻지 않고 켠다", async () => {
    let skills = [skill(1, "pdf"), skill(2, "docx")];
    const { api } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail(skills)),
      ...usage(
        { agents: 2, sessions: 0 },
        { skill_id: skillId(1), agents: 2, sessions: 0 },
        { skill_id: skillId(2), agents: 0, sessions: 0 },
      ),
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () => {
        skills = [on(1, "pdf"), skills[1] ?? skill(2, "docx")];
        return json(200, {
          ...detail(skills),
          receipt_id: RECEIPT_ID,
          check: "checked",
        });
      },
      [`PUT ${ONE}/skills/${skillId(2)}/switch`]: () => {
        skills = [skills[0] ?? skill(1, "pdf"), on(2, "docx")];
        return json(200, {
          ...detail(skills),
          receipt_id: RECEIPT_ID,
          check: "checked",
        });
      },
    });
    await screen.findByText("지정된 에이전트 2개 · 끝나지 않은 세션 0개");
    const user = await setupUser();
    const pdf = await toggle("pdf");
    await user.click(pdf);
    const asked = await dialog();
    expect(within(asked).getByText("스킬 켜기")).toBeDefined();
    expect(asked.textContent).toContain(
      "켜면 이 스킬을 지정해 둔 에이전트 2개에 다시 적용됩니다.",
    );
    await user.click(within(asked).getByRole("button", { name: "취소" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog") === null).toBe(true),
    );
    expect(writes(api.calls)).toEqual([]);
    expect(document.activeElement === pdf).toBe(true);

    await user.click(await toggle("docx"));
    await waitFor(() =>
      expect(writes(api.calls)).toEqual([
        ["PUT", `${ONE}/skills/${skillId(2)}/switch`, { enabled: true }],
      ]),
    );
    expect(screen.queryByRole("dialog") === null).toBe(true);

    await user.click(await toggle("pdf"));
    await user.click(
      within(await dialog()).getByRole("button", { name: "켜기" }),
    );
    await waitFor(() =>
      expect(writes(api.calls).at(-1)).toEqual([
        "PUT",
        `${ONE}/skills/${skillId(1)}/switch`,
        { enabled: true },
      ]),
    );
  });
});

function notice(
  over: Partial<NonNullable<SkillRepositorySkillView["notice"]>> = {},
): NonNullable<SkillRepositorySkillView["notice"]> {
  return {
    at: AT,
    from: { version_id: VERSION_ID, version: 3, commit: sha("a") },
    to: { version_id: NEXT_VERSION_ID, version: 4, commit: sha("b") },
    findings: [
      { rule: "large_change", paths: [], samples: [] },
      {
        rule: "new_url",
        paths: ["skills/pdf/SKILL.md"],
        samples: ["a.example", "b.example"],
      },
    ],
    compare_url: `https://github.com/anthropics/skills/compare/${sha("a")}...${sha("b")}`,
    acknowledged_at: null,
    acknowledged_by: null,
    ...over,
  };
}

const noticed = (
  n: number,
  name: string,
  over: Partial<NonNullable<SkillRepositorySkillView["notice"]>> = {},
) => ({
  ...on(n, name),
  notice: notice(over),
});
const acknowledged = (
  s: SkillRepositorySkillView,
): SkillRepositorySkillView => ({
  ...s,
  notice: s.notice && {
    ...s.notice,
    acknowledged_at: AT,
    acknowledged_by: USER_ID,
  },
});

describe("업데이트 알림", () => {
  test("알림은 버전의 변화와 GitHub 비교 링크를 보이고, 확인함은 그 버전을 보내며, 초점은 다음 알림으로 갔다가 마지막엔 섹션으로 간다", async () => {
    let skills: SkillRepositorySkillView[] = [
      noticed(1, "pdf"),
      noticed(2, "docx", {
        to: { version_id: THIRD_VERSION_ID, version: 7, commit: sha("c") },
      }),
    ];
    let ackedBefore = false;
    const { api } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail(skills)),
      [`POST ${ONE}/skills/${skillId(1)}/acknowledge`]: () => {
        skills = skills.map((s) => (s.id === skillId(1) ? acknowledged(s) : s));
        return json(200, { ...detail(skills), receipt_id: RECEIPT_ID });
      },
      [`POST ${ONE}/skills/${skillId(2)}/acknowledge`]: () => {
        ackedBefore = true;
        skills = skills.map((s) => (s.id === skillId(2) ? acknowledged(s) : s));
        return json(200, { ...detail(skills), receipt_id: null });
      },
    });
    const section = (
      await screen.findByRole("heading", { name: "업데이트 알림" })
    ).closest("section") as HTMLElement;
    const list = within(section).getByRole("list", { name: "업데이트 알림" });
    expect(within(list).getByText("pdf v3 → v4 반영됨")).toBeDefined();
    expect(within(list).getAllByText("큰 변경").length).toBe(2);
    const compare = within(list).getAllByRole("link", {
      name: /GitHub에서 바뀐 내용 보기/,
    })[0] as HTMLAnchorElement;
    expect(compare.getAttribute("href")).toBe(
      `https://github.com/anthropics/skills/compare/${sha("a")}...${sha("b")}`,
    );
    expect(compare.getAttribute("target")).toBe("_blank");

    const user = await setupUser();
    within(list).getByRole("button", { name: "pdf 알림 확인함" }).focus();
    await user.keyboard("{Enter}");
    expect(
      await screen.findByText("pdf 스킬의 업데이트 알림을 확인했습니다."),
    ).toBeDefined();
    expect(writes(api.calls)).toEqual([
      [
        "POST",
        `${ONE}/skills/${skillId(1)}/acknowledge`,
        { version_id: NEXT_VERSION_ID },
      ],
    ]);
    expect(sentGenerations(api.calls)).toEqual(["3"]);
    await waitFor(() =>
      expect(screen.queryByText("pdf v3 → v4 반영됨") === null).toBe(true),
    );
    const docx = screen.getByRole("button", { name: "docx 알림 확인함" });
    await waitFor(() => expect(document.activeElement === docx).toBe(true));

    await user.keyboard("{Enter}");
    expect(
      await screen.findByText(
        "docx 스킬의 업데이트 알림은 이미 확인돼 있었습니다.",
      ),
    ).toBeDefined();
    expect(ackedBefore).toBe(true);
    expect(writes(api.calls).at(-1)).toEqual([
      "POST",
      `${ONE}/skills/${skillId(2)}/acknowledge`,
      { version_id: THIRD_VERSION_ID },
    ]);
    await waitFor(() =>
      expect(
        screen.queryByRole("list", { name: "업데이트 알림" }) === null,
      ).toBe(true),
    );
    const left = screen
      .getByRole("heading", { name: "업데이트 알림" })
      .closest("section");
    await waitFor(() => expect(document.activeElement === left).toBe(true));
  });

  test("그사이 알림이 바뀌면 거절 이유를 보이고, 바뀐 알림과 초점은 남는다", async () => {
    let skills: SkillRepositorySkillView[] = [noticed(1, "pdf")];
    let asked = 0;
    const { api } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail(skills)),
      [`POST ${ONE}/skills/${skillId(1)}/acknowledge`]: () => {
        if (asked++ > 0) {
          skills = skills.map(acknowledged);
          return json(200, { ...detail(skills), receipt_id: RECEIPT_ID });
        }
        skills = [
          noticed(1, "pdf", {
            to: { version_id: THIRD_VERSION_ID, version: 5, commit: sha("c") },
          }),
        ];
        return apiError(409, "CONFLICT", "notice changed", false, {
          reason_code: "notice_changed",
        });
      },
    });
    const button = await screen.findByRole("button", {
      name: "pdf 알림 확인함",
    });
    const user = await setupUser();
    await user.click(button);
    expect(
      await screen.findByText(
        "그사이 알림이 바뀌었습니다. 지금의 알림을 읽은 뒤 다시 확인합니다.",
      ),
    ).toBeDefined();
    expect(await screen.findByText("pdf v3 → v5 반영됨")).toBeDefined();
    await waitFor(() =>
      expect(
        document.activeElement ===
          screen.getByRole("button", { name: "pdf 알림 확인함" }),
      ).toBe(true),
    );
    // Pressed again, it acknowledges the notice as it now reads.
    await user.keyboard("{Enter}");
    expect(
      await screen.findByText("pdf 스킬의 업데이트 알림을 확인했습니다."),
    ).toBeDefined();
    expect(writes(api.calls).map(([, , body]) => body)).toEqual([
      { version_id: NEXT_VERSION_ID },
      { version_id: THIRD_VERSION_ID },
    ]);
  });

  test("누른 사이 알림이 사라졌으면(no_notice) 그렇다고 말하고 초점은 다음 알림으로 간다", async () => {
    let skills: SkillRepositorySkillView[] = [
      noticed(1, "pdf"),
      noticed(2, "docx"),
    ];
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail(skills)),
      [`POST ${ONE}/skills/${skillId(1)}/acknowledge`]: () => {
        // The current version was rejected elsewhere: no notice is left.
        skills = [on(1, "pdf"), noticed(2, "docx")];
        return apiError(400, "BAD_REQUEST", "no notice", false, {
          reason_code: "no_notice",
        });
      },
    });
    const user = await setupUser();
    (await screen.findByRole("button", { name: "pdf 알림 확인함" })).focus();
    await user.keyboard("{Enter}");
    expect(
      await screen.findByText(
        "이 스킬에는 확인할 알림이 없습니다. 그사이 알림이 사라졌습니다.",
      ),
    ).toBeDefined();
    await waitFor(() =>
      expect(
        document.activeElement ===
          screen.queryByRole("button", { name: "docx 알림 확인함" }),
      ).toBe(true),
    );
  });

  test("확인한 알림은 보이지 않고, GitHub 주소가 아닌 비교 링크는 걸지 않는다", async () => {
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () =>
        json(
          200,
          detail([
            acknowledged(noticed(1, "pdf")),
            noticed(2, "docx", { compare_url: "javascript:alert(1)" }),
          ]),
        ),
    });
    expect(await screen.findByText("docx v3 → v4 반영됨")).toBeDefined();
    expect(screen.queryByText("pdf v3 → v4 반영됨") === null).toBe(true);
    expect(
      screen.queryByRole("link", { name: /GitHub에서 바뀐 내용 보기/ }) ===
        null,
    ).toBe(true);
  });

  test("알림이 없거나 저장소가 제거되면 알림 섹션이 없다", async () => {
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () =>
        json(
          200,
          detail([noticed(1, "pdf")], {
            state: "removed",
            removed_by: USER_ID,
            removed_at: AT,
          }),
        ),
    });
    expect(await screen.findByText("제거됨")).toBeDefined();
    expect(
      screen.queryByRole("heading", { name: "업데이트 알림" }) === null,
    ).toBe(true);
  });
});

describe("켜기 확인과 라이브러리 링크", () => {
  test.each([
    [
      "읽지 못하면",
      () => apiError(500, "INTERNAL", "boom"),
      "스킬이 지정된 에이전트와 세션 수를 읽지 못했습니다.",
    ],
    [
      "읽는 중이면",
      () => parked,
      "스킬이 지정된 에이전트와 세션 수를 읽는 중입니다.",
    ],
  ] as const)(
    "지정한 에이전트 수를 %s 켜기 전에 묻는다",
    async (_when, answer, said) => {
      let skills = [skill(1, "pdf")];
      const { api } = renderAt(PAGE, {
        ...asOwner,
        [`GET ${ONE}`]: () => json(200, detail(skills)),
        [USAGE]: answer,
        [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () => {
          skills = [on(1, "pdf")];
          return json(200, {
            ...detail(skills),
            receipt_id: RECEIPT_ID,
            check: "checked",
          });
        },
      });
      const user = await setupUser();
      await user.click(await toggle("pdf"));
      const asked = await dialog();
      expect(asked.textContent).toContain(
        "켜면 이 스킬을 지정해 둔 에이전트가 있으면 그 에이전트에 다시 적용됩니다.",
      );
      expect(asked.textContent).toContain(said);
      expect(writes(api.calls)).toEqual([]);
      await user.click(within(asked).getByRole("button", { name: "켜기" }));
      await waitFor(() =>
        expect(writes(api.calls)).toEqual([
          ["PUT", `${ONE}/skills/${skillId(1)}/switch`, { enabled: true }],
        ]),
      );
    },
  );

  test("이름 링크는 현재 버전을 가진 라이브러리 항목으로 걸고 그 이름으로 읽히며, SKILL.md의 이름이 다르면 곁에 보인다. 라이브러리에 없는 스킬에는 걸지 않는다", async () => {
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () =>
        json(
          200,
          detail([
            // SKILL.md now reads docx; its versions stay under pdf.
            on(1, "docx"),
            // Switched off: the library leaves it out.
            {
              ...skill(2, "xlsx"),
              current_version_id: NEXT_VERSION_ID,
            },
          ]),
        ),
      "GET /v1/workspace/skills": () =>
        json(200, {
          items: [librarySkill("pdf"), librarySkill("docx", THIRD_VERSION_ID)],
        }),
    });
    const renamed = await rowOf("docx");
    // Read as where it goes: the library's pdf.
    await waitFor(() =>
      expect(
        within(renamed).queryByRole("link", { name: "pdf" }) === null,
      ).toBe(false),
    );
    expect(
      within(renamed).getByRole("link", { name: "pdf" }).getAttribute("href"),
    ).toBe("/settings/workspace/skills/pdf");
    expect(renamed.textContent).toContain("SKILL.md의 이름: docx");
    expect(within(await rowOf("xlsx")).queryByRole("link") === null).toBe(true);
  });
});

describe("응답이 오는 순서", () => {
  test("마지막 알림이 확인함의 답보다 먼저 사라져도 초점은 알림 섹션으로 간다", async () => {
    let skills: SkillRepositorySkillView[] = [noticed(1, "pdf")];
    const held: { answer?: () => void } = {};
    const { services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail(skills)),
      [`POST ${ONE}/skills/${skillId(1)}/acknowledge`]: () => {
        skills = skills.map(acknowledged);
        return new Promise<Response>((resolve) => {
          held.answer = () =>
            resolve(json(200, { ...detail(skills), receipt_id: RECEIPT_ID }));
        });
      },
    });
    const user = await setupUser();
    (await screen.findByRole("button", { name: "pdf 알림 확인함" })).focus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(held.answer === undefined).toBe(false));
    // Another read lands before the answer and shows the notice gone.
    void services.queryClient.invalidateQueries({ queryKey: [] });
    await waitFor(() =>
      expect(screen.queryByText("pdf v3 → v4 반영됨") === null).toBe(true),
    );
    const section = () =>
      screen
        .queryByRole("heading", { name: "업데이트 알림" })
        ?.closest("section");
    await waitFor(() =>
      expect(document.activeElement === (section() ?? null)).toBe(true),
    );
    held.answer?.();
    expect(
      await screen.findByText("pdf 스킬의 업데이트 알림을 확인했습니다."),
    ).toBeDefined();
    expect(document.activeElement === (section() ?? null)).toBe(true);
  });

  test("켠 스킬의 버전을 나중에 읽으면 라이브러리를 다시 읽어 이름 링크를 건다", async () => {
    // The check the switch queued writes the version later; the library
    // has it from then on, and no write of this page reads it again.
    let versioned = false;
    await polling(async (settle) => {
      const { api } = renderAt(PAGE, {
        ...asOwner,
        [`GET ${ONE}`]: () =>
          json(
            200,
            detail([
              versioned
                ? on(1, "pdf")
                : skill(1, "pdf", { status: "checking", enabled: true }),
            ]),
          ),
        "GET /v1/workspace/skills": () =>
          json(200, { items: versioned ? [librarySkill("pdf")] : [] }),
        [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () =>
          json(200, {
            ...detail([skill(1, "pdf", { status: "checking", enabled: true })]),
            receipt_id: RECEIPT_ID,
            check: "queued",
          }),
      });
      const pdf = () => screen.queryByRole("switch", { name: "pdf" });
      const link = () =>
        screen.queryByRole("link", { name: "pdf" })?.getAttribute("href") ??
        null;
      await settle(() => pdf() !== null);
      fireEvent.click(pdf() as HTMLElement);
      await settle(
        () =>
          writes(api.calls).length === 1 &&
          pdf()?.getAttribute("aria-disabled") === null,
      );
      expect(link()).toBe(null);
      versioned = true;
      await settle(() => link() !== null);
      expect(link()).toBe("/settings/workspace/skills/pdf");
    });
  });

  test("빠졌다가 채워진 버전이 다시 빠지면 라이브러리를 또 읽어 이름 링크를 되찾는다", async () => {
    // The library misses the version once each round, as when the skill is
    // switched off and on again elsewhere and the page reads it first.
    let missing = false;
    const { api, services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail([on(1, "pdf")])),
      "GET /v1/workspace/skills": () => {
        const items = missing ? [] : [librarySkill("pdf")];
        missing = false;
        return json(200, { items });
      },
    });
    const reads = () =>
      api.calls.filter(
        (call) => call.method === "GET" && call.path === "/v1/workspace/skills",
      ).length;
    const link = () => screen.queryByRole("link", { name: "pdf" });
    await waitFor(() => expect(link() === null).toBe(false));
    for (const _round of [1, 2]) {
      await waitFor(() => expect(services.queryClient.isFetching()).toBe(0));
      const before = reads();
      missing = true;
      void services.queryClient.invalidateQueries({
        predicate: (query) => query.queryKey.includes("skills"),
      });
      await waitFor(() => expect(reads() >= before + 2).toBe(true));
      await waitFor(() => expect(link() === null).toBe(false));
    }
  });

  test("빠졌다가 채워진 사용처 행이 다시 빠지면 수를 또 읽는다", async () => {
    let missing = false;
    const { api, services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail([on(1, "pdf")])),
      [`GET ${ONE}/usage`]: () => {
        const answer = missing
          ? json(200, { agents: 0, sessions: 0, skills: [] })
          : nobody();
        missing = false;
        return answer;
      },
    });
    const reads = () =>
      api.calls.filter(
        (call) => call.method === "GET" && call.path === `${ONE}/usage`,
      ).length;
    await waitFor(() => expect(reads() >= 1).toBe(true));
    for (const _round of [1, 2]) {
      await waitFor(() => expect(services.queryClient.isFetching()).toBe(0));
      const before = reads();
      missing = true;
      void services.queryClient.invalidateQueries({
        predicate: (query) => query.queryKey.includes("usage"),
      });
      await waitFor(() => expect(reads() >= before + 2).toBe(true));
    }
  });

  test("끈 스킬은 라이브러리를 다시 읽기 전에도 링크를 떼어 낸다", async () => {
    let skills = [on(1, "pdf")];
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail(skills)),
      // Still listing it: the library has not caught up.
      "GET /v1/workspace/skills": () =>
        json(200, { items: [librarySkill("pdf")] }),
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () => {
        skills = [{ ...skill(1, "pdf"), current_version_id: VERSION_ID }];
        return json(200, {
          ...detail(skills),
          receipt_id: RECEIPT_ID,
          check: null,
        });
      },
    });
    const row = await rowOf("pdf");
    await waitFor(() =>
      expect(within(row).queryByRole("link", { name: "pdf" }) === null).toBe(
        false,
      ),
    );
    const user = await setupUser();
    await user.click(await toggle("pdf"));
    await user.click(
      within(await dialog()).getByRole("button", { name: "끄기" }),
    );
    expect(
      await screen.findByText(
        "pdf 스킬을 껐습니다. 새 세션은 이 스킬 없이 시작합니다.",
      ),
    ).toBeDefined();
    expect(
      within(await rowOf("pdf")).queryByRole("link", { name: "pdf" }) === null,
    ).toBe(true);
  });

  test("제거한 저장소가 되살아나면 제거했다는 안내가 지워지고 새 확인의 결과가 보인다", async () => {
    let state: SkillRepositoryView["state"] = "active";
    const current = () =>
      detail(
        [on(1, "pdf")],
        state === "removed"
          ? { state, removed_by: USER_ID, removed_at: AT }
          : {},
      );
    const { services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, current()),
      [`DELETE ${ONE}`]: () => {
        state = "removed";
        return json(200, {
          repository: current().repository,
          receipt_id: RECEIPT_ID,
        });
      },
      [`POST ${ONE}/check`]: () =>
        json(200, { ...current(), outcome: "checked" }),
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "저장소 제거" }),
    );
    await user.click(
      within(await dialog()).getByRole("button", { name: "제거" }),
    );
    const removedSaid =
      "anthropics/skills 저장소를 제거했습니다. 스킬이 모두 회수됐습니다.";
    expect(await screen.findByText(removedSaid)).toBeDefined();
    // Added again elsewhere; this page reads it back.
    state = "active";
    void services.queryClient.invalidateQueries({ queryKey: [] });
    await waitFor(() =>
      expect(screen.queryByText(removedSaid) === null).toBe(true),
    );
    await user.click(await screen.findByRole("button", { name: "지금 확인" }));
    expect(
      await screen.findByText("확인이 끝났습니다. 결과: 목록을 읽음"),
    ).toBeDefined();
  });
});

describe("다시 읽는 사이의 답", () => {
  test("사용처를 다시 읽는 중이면 앞서 읽은 0개로 켜지 않고 묻는다", async () => {
    let reads = 0;
    const { api, services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail([skill(1, "pdf")])),
      [USAGE]: () => (reads++ === 0 ? nobody() : parked),
    });
    await screen.findByText("지정된 에이전트 0개 · 끝나지 않은 세션 0개");
    // Another manager may have attached it since; the page reads again.
    void services.queryClient.invalidateQueries({ queryKey: [] });
    await waitFor(() => expect(reads).toBe(2));
    const user = await setupUser();
    await user.click(await toggle("pdf"));
    const asked = await dialog();
    expect(asked.textContent).toContain(
      "켜면 이 스킬을 지정해 둔 에이전트가 있으면 그 에이전트에 다시 적용됩니다.",
    );
    expect(asked.textContent).toContain(
      "스킬이 지정된 에이전트와 세션 수를 읽는 중입니다.",
    );
    expect(writes(api.calls)).toEqual([]);
  });

  test("답을 받은 수에 그 스킬이 없으면 한 번 다시 읽고, 그래도 없으면 읽지 못했다고 말한다", async () => {
    let reads = 0;
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail([skill(1, "pdf")])),
      // Counted before the directory was listed.
      [USAGE]: () => {
        reads++;
        return json(200, { agents: 0, sessions: 0, skills: [] });
      },
    });
    await waitFor(() => expect(reads).toBe(2));
    const user = await setupUser();
    await user.click(await toggle("pdf"));
    expect((await dialog()).textContent).toContain(
      "스킬이 지정된 에이전트와 세션 수를 읽지 못했습니다.",
    );
    expect(reads).toBe(2);
  });

  test("제거의 답이 저장소가 되살아난 뒤에 오면 제거했다는 안내를 남기지 않고 새 확인의 결과를 보인다", async () => {
    const held: { answer?: () => void } = {};
    renderAt(PAGE, {
      ...asOwner,
      // Removed and added again elsewhere before this answer came back.
      [`GET ${ONE}`]: () => json(200, detail([on(1, "pdf")])),
      [`DELETE ${ONE}`]: () =>
        new Promise<Response>((resolve) => {
          held.answer = () =>
            resolve(
              json(200, {
                repository: repository({
                  state: "removed",
                  removed_by: USER_ID,
                  removed_at: AT,
                }),
                receipt_id: RECEIPT_ID,
              }),
            );
        }),
      [`POST ${ONE}/check`]: () =>
        json(200, { ...detail([on(1, "pdf")]), outcome: "checked" }),
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "저장소 제거" }),
    );
    await user.click(
      within(await dialog()).getByRole("button", { name: "제거" }),
    );
    await waitFor(() => expect(held.answer === undefined).toBe(false));
    held.answer?.();
    await waitFor(() =>
      expect(screen.queryByRole("dialog") === null).toBe(true),
    );
    await user.click(await screen.findByRole("button", { name: "지금 확인" }));
    expect(
      await screen.findByText("확인이 끝났습니다. 결과: 목록을 읽음"),
    ).toBeDefined();
    expect(
      screen.queryByText(
        "anthropics/skills 저장소를 제거했습니다. 스킬이 모두 회수됐습니다.",
      ) === null,
    ).toBe(true);
  });

  test("확인함이 다시 읽는 라이브러리를 버전 보정이 끊지 않아, 그 읽기가 끝날 때까지 다음 알림은 누를 수 없다", async () => {
    let skills: SkillRepositorySkillView[] = [
      noticed(1, "pdf"),
      noticed(2, "docx"),
    ];
    let acked = false;
    const held: (() => void)[] = [];
    const library = () => json(200, { items: [librarySkill("pdf")] });
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail(skills)),
      // Held from the acknowledgement's read on.
      "GET /v1/workspace/skills": () =>
        !acked
          ? library()
          : new Promise<Response>((resolve) => {
              held.push(() => resolve(library()));
            }),
      [`POST ${ONE}/skills/${skillId(1)}/acknowledge`]: () => {
        acked = true;
        // The answer's read also finds a version the library lacks.
        skills = [
          acknowledged(noticed(1, "pdf")),
          { ...noticed(2, "docx"), current_version_id: NEXT_VERSION_ID },
        ];
        return json(200, { ...detail(skills), receipt_id: RECEIPT_ID });
      },
    });
    const user = await setupUser();
    (await screen.findByRole("button", { name: "pdf 알림 확인함" })).focus();
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(screen.queryByText("pdf v3 → v4 반영됨") === null).toBe(true),
    );
    await waitFor(() => expect(held.length).toBe(1));
    const docx = () => screen.getByRole("button", { name: "docx 알림 확인함" });
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(held.length).toBe(1);
    expect(docx().getAttribute("aria-disabled")).toBe("true");
    for (const answer of held.splice(0)) answer();
    await waitFor(() =>
      expect(docx().getAttribute("aria-disabled") === null).toBe(true),
    );
  });
});

describe("탭을 바꾼 뒤의 초점", () => {
  test("라이브러리와 저장소 탭을 키보드로 오가면 초점은 고른 탭에 남는다", async () => {
    renderAt("/settings/workspace/skills", {
      ...asOwner,
      "GET /v1/workspace/skills": () =>
        json(200, { items: [librarySkill("pdf")] }),
      [`GET ${LIST}`]: () => json(200, { items: [repository()] }),
    });
    const user = await setupUser();
    (await screen.findByRole("link", { name: "저장소" })).focus();
    await user.keyboard("{Enter}");
    await screen.findByRole("link", { name: "anthropics/skills" });
    await waitFor(() =>
      expect(
        (document.activeElement as HTMLElement | null)?.dataset.skillsTab,
      ).toBe("repositories"),
    );
    screen.getByRole("link", { name: "라이브러리" }).focus();
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(
        (document.activeElement as HTMLElement | null)?.dataset.skillsTab,
      ).toBe("library"),
    );
  });
});

describe("제거와 다시 읽기가 겹칠 때", () => {
  const REMOVED_REFUSAL =
    "제거된 저장소입니다. 같은 GitHub 저장소를 다시 추가하면 되살아납니다.";
  const removedOr = (state: SkillRepositoryView["state"]) =>
    state === "removed" ? { state, removed_by: USER_ID, removed_at: AT } : {};

  test("배지 수를 맞추는 목록 읽기가 확인함이 다시 읽는 목록을 끊지 않아, 그 읽기가 끝날 때까지 다음 알림은 누를 수 없다", async () => {
    let skills: SkillRepositorySkillView[] = [
      noticed(1, "pdf"),
      noticed(2, "docx"),
    ];
    let count = 2;
    let acked = false;
    const held: (() => void)[] = [];
    const list = () =>
      json(200, { items: [repository({ attention_count: count })] });
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () =>
        json(200, detail(skills, { attention_count: count })),
      // Held from the acknowledgement's read on.
      [`GET ${LIST}`]: () =>
        !acked
          ? list()
          : new Promise<Response>((resolve) => {
              held.push(() => resolve(list()));
            }),
      [`POST ${ONE}/skills/${skillId(1)}/acknowledge`]: () => {
        acked = true;
        count = 1;
        skills = [acknowledged(noticed(1, "pdf")), noticed(2, "docx")];
        return json(200, {
          ...detail(skills, { attention_count: count }),
          receipt_id: RECEIPT_ID,
        });
      },
    });
    const user = await setupUser();
    (await screen.findByRole("button", { name: "pdf 알림 확인함" })).focus();
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(screen.queryByText("pdf v3 → v4 반영됨") === null).toBe(true),
    );
    await waitFor(() => expect(held.length).toBe(1));
    const docx = () => screen.getByRole("button", { name: "docx 알림 확인함" });
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(held.length).toBe(1);
    expect(docx().getAttribute("aria-disabled")).toBe("true");
    for (const answer of held.splice(0)) answer();
    await waitFor(() =>
      expect(docx().getAttribute("aria-disabled") === null).toBe(true),
    );
  });

  test("제거의 답 뒤 첫 읽기가 실패해도, 다시 읽어 되살아난 저장소를 보면 새 확인의 결과를 보인다", async () => {
    const held: { answer?: () => void } = {};
    let failNext = false;
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => {
        if (!failNext) return json(200, detail([on(1, "pdf")]));
        failNext = false;
        return apiError(500, "INTERNAL", "boom");
      },
      [`DELETE ${ONE}`]: () =>
        new Promise<Response>((resolve) => {
          held.answer = () =>
            resolve(
              json(200, {
                repository: repository(removedOr("removed")),
                receipt_id: RECEIPT_ID,
              }),
            );
        }),
      [`POST ${ONE}/check`]: () =>
        json(200, { ...detail([on(1, "pdf")]), outcome: "checked" }),
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "저장소 제거" }),
    );
    await user.click(
      within(await dialog()).getByRole("button", { name: "제거" }),
    );
    await waitFor(() => expect(held.answer === undefined).toBe(false));
    failNext = true;
    held.answer?.();
    await user.click(await screen.findByRole("button", { name: "다시 시도" }));
    await user.click(await screen.findByRole("button", { name: "지금 확인" }));
    expect(
      await screen.findByText("확인이 끝났습니다. 결과: 목록을 읽음"),
    ).toBeDefined();
  });

  test("끈 스위치가 잠기면 대화상자를 닫은 초점은 스킬 섹션으로 간다", async () => {
    // Gone from the source: once off, it cannot be switched on again.
    let skills = [{ ...on(1, "pdf"), present: false }];
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail(skills)),
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () => {
        skills = [
          {
            ...skill(1, "pdf"),
            present: false,
            current_version_id: VERSION_ID,
          },
        ];
        return json(200, {
          ...detail(skills),
          receipt_id: RECEIPT_ID,
          check: null,
        });
      },
    });
    const user = await setupUser();
    (await toggle("pdf")).focus();
    await user.keyboard(" ");
    within(await dialog())
      .getByRole("button", { name: "끄기" })
      .focus();
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog") === null).toBe(true),
    );
    expect((await toggle("pdf")).hasAttribute("disabled")).toBe(true);
    const section = screen
      .getByRole("heading", { name: "스킬" })
      .closest("section");
    await waitFor(() => expect(document.activeElement === section).toBe(true));
  });

  test("확인함을 보낸 사이 저장소가 제거되면, 제거를 먼저 읽어도 거절 이유를 보인다", async () => {
    let state: SkillRepositoryView["state"] = "active";
    const held: { answer?: () => void } = {};
    const { services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () =>
        json(200, detail([noticed(1, "pdf")], removedOr(state))),
      [`POST ${ONE}/skills/${skillId(1)}/acknowledge`]: () => {
        state = "removed";
        return new Promise<Response>((resolve) => {
          held.answer = () =>
            resolve(
              apiError(400, "BAD_REQUEST", "removed", false, {
                reason_code: "repository_removed",
              }),
            );
        });
      },
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "pdf 알림 확인함" }),
    );
    await waitFor(() => expect(held.answer === undefined).toBe(false));
    void services.queryClient.invalidateQueries({ queryKey: [] });
    expect(await screen.findByText("제거됨")).toBeDefined();
    held.answer?.();
    expect(await screen.findByText(REMOVED_REFUSAL)).toBeDefined();
  });

  test("지금 확인을 보낸 사이 저장소가 제거되면, 제거를 먼저 읽어도 거절 이유를 보인다", async () => {
    let state: SkillRepositoryView["state"] = "active";
    const held: { answer?: () => void } = {};
    const { services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail([on(1, "pdf")], removedOr(state))),
      [`POST ${ONE}/check`]: () => {
        state = "removed";
        return new Promise<Response>((resolve) => {
          held.answer = () =>
            resolve(
              apiError(400, "BAD_REQUEST", "removed", false, {
                reason_code: "repository_removed",
              }),
            );
        });
      },
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "지금 확인" }));
    await waitFor(() => expect(held.answer === undefined).toBe(false));
    void services.queryClient.invalidateQueries({ queryKey: [] });
    expect(await screen.findByText("제거됨")).toBeDefined();
    held.answer?.();
    expect(await screen.findByText(REMOVED_REFUSAL)).toBeDefined();
  });
});

describe("겹치는 쓰기와 잠기는 스위치", () => {
  const REMOVED_REFUSAL =
    "제거된 저장소입니다. 같은 GitHub 저장소를 다시 추가하면 되살아납니다.";

  test("다른 쓰기가 끝나도 확인함이 다시 읽는 목록은 끊기지 않아, 그 읽기가 끝날 때까지 다음 알림은 누를 수 없다", async () => {
    let skills: SkillRepositorySkillView[] = [
      noticed(1, "pdf"),
      noticed(2, "docx"),
    ];
    let acked = false;
    const held: (() => void)[] = [];
    const list = () => json(200, { items: [repository()] });
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail(skills)),
      // Held from the acknowledgement's read on.
      [`GET ${LIST}`]: () =>
        !acked
          ? list()
          : new Promise<Response>((resolve) => {
              held.push(() => resolve(list()));
            }),
      [`POST ${ONE}/skills/${skillId(1)}/acknowledge`]: () => {
        acked = true;
        skills = [acknowledged(noticed(1, "pdf")), noticed(2, "docx")];
        return json(200, { ...detail(skills), receipt_id: RECEIPT_ID });
      },
      [`POST ${ONE}/check`]: () =>
        json(200, { ...detail(skills), outcome: "checked" }),
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "pdf 알림 확인함" }),
    );
    await waitFor(() =>
      expect(screen.queryByText("pdf v3 → v4 반영됨") === null).toBe(true),
    );
    await waitFor(() => expect(held.length).toBe(1));
    await user.click(screen.getByRole("button", { name: "지금 확인" }));
    expect(
      await screen.findByText("확인이 끝났습니다. 결과: 목록을 읽음"),
    ).toBeDefined();
    const docx = () => screen.getByRole("button", { name: "docx 알림 확인함" });
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(held.length).toBe(1);
    expect(docx().getAttribute("aria-disabled")).toBe("true");
    await waitFor(() => {
      for (const answer of held.splice(0)) answer();
      expect(docx().getAttribute("aria-disabled") === null).toBe(true);
    });
  });

  test("제거된 저장소라 거절된 스위치는, 저장소가 되살아난 뒤 그 이유를 다시 보이지 않는다", async () => {
    let state: SkillRepositoryView["state"] = "active";
    const current = () =>
      detail(
        [skill(1, "pdf")],
        state === "removed"
          ? { state, removed_by: USER_ID, removed_at: AT }
          : {},
      );
    const { services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, current()),
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () => {
        state = "removed";
        return apiError(400, "BAD_REQUEST", "removed", false, {
          reason_code: "repository_removed",
        });
      },
    });
    const user = await setupUser();
    await user.click(await toggle("pdf"));
    expect(await screen.findByText(REMOVED_REFUSAL)).toBeDefined();
    expect(screen.getByText("제거됨")).toBeDefined();
    // Added again elsewhere; this page reads it back.
    state = "active";
    void services.queryClient.invalidateQueries({ queryKey: [] });
    await waitFor(() =>
      expect(screen.queryByText("제거됨") === null).toBe(true),
    );
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(screen.queryByText(REMOVED_REFUSAL) === null).toBe(true);
  });

  test("묻지 않고 켠 스위치가 다시 읽은 뒤 잠기면 초점은 스킬 섹션으로 간다", async () => {
    let skills = [skill(1, "pdf")];
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail(skills)),
      // Another repository's skill took the name meanwhile.
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () => {
        skills = [skill(1, "pdf", { status: "conflict" })];
        return json(200, {
          ...detail(skills),
          receipt_id: RECEIPT_ID,
          check: "checked",
        });
      },
    });
    await screen.findByText("지정된 에이전트 0개 · 끝나지 않은 세션 0개");
    const user = await setupUser();
    (await toggle("pdf")).focus();
    await user.keyboard(" ");
    await waitFor(async () =>
      expect((await toggle("pdf")).hasAttribute("disabled")).toBe(true),
    );
    const section = screen
      .getByRole("heading", { name: "스킬" })
      .closest("section");
    await waitFor(() => expect(document.activeElement === section).toBe(true));
  });

  test("처음부터 잠긴 스위치는 화면을 열 때 초점을 옮기지 않는다", async () => {
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () =>
        json(200, detail([skill(1, "pdf", { status: "conflict" })])),
    });
    expect((await toggle("pdf")).hasAttribute("disabled")).toBe(true);
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    const section = screen
      .getByRole("heading", { name: "스킬" })
      .closest("section");
    expect(document.activeElement === section).toBe(false);
  });
});

describe("제거의 답 앞뒤로 걸친 읽기", () => {
  test("제거의 답 전에 나간 읽기가 답 뒤에 활성을 보여도 제거했다는 안내는 남는다", async () => {
    let state: SkillRepositoryView["state"] = "active";
    const current = () =>
      detail(
        [on(1, "pdf")],
        state === "removed"
          ? { state, removed_by: USER_ID, removed_at: AT }
          : {},
      );
    const heldRead: { answer?: () => void } = {};
    const heldRemoval: { answer?: () => void } = {};
    let holdNext = false;
    let holdAfter = false;
    const heldAfter: { answer?: () => void } = {};
    const { services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => {
        const snapshot = current();
        if (holdAfter) {
          holdAfter = false;
          // The page's own read after the answer, held so the one from
          // before shows first.
          return new Promise<Response>((resolve) => {
            heldAfter.answer = () => resolve(json(200, snapshot));
          });
        }
        if (!holdNext) return json(200, snapshot);
        holdNext = false;
        // Read before the removal, answered after it.
        return new Promise<Response>((resolve) => {
          heldRead.answer = () => resolve(json(200, snapshot));
        });
      },
      [`DELETE ${ONE}`]: () =>
        new Promise<Response>((resolve) => {
          heldRemoval.answer = () => {
            state = "removed";
            resolve(
              json(200, {
                repository: current().repository,
                receipt_id: RECEIPT_ID,
              }),
            );
          };
        }),
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "저장소 제거" }),
    );
    await user.click(
      within(await dialog()).getByRole("button", { name: "제거" }),
    );
    await waitFor(() => expect(heldRemoval.answer === undefined).toBe(false));
    holdNext = true;
    void services.queryClient.invalidateQueries({
      queryKey: [],
      predicate: (query) =>
        JSON.stringify(query.queryKey).includes(REPOSITORY_ID),
    });
    await waitFor(() => expect(heldRead.answer === undefined).toBe(false));
    heldRemoval.answer?.();
    // The answer is said before the read from before it lands.
    await act(() => new Promise((resolve) => setTimeout(resolve, 200)));
    holdAfter = true;
    heldRead.answer?.();
    await waitFor(() => expect(heldAfter.answer === undefined).toBe(false));
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    heldAfter.answer?.();
    expect(
      await screen.findByText(
        "anthropics/skills 저장소를 제거했습니다. 스킬이 모두 회수됐습니다.",
      ),
    ).toBeDefined();
  });
});

describe("제거 뒤 읽기의 실패", () => {
  test("제거의 답 뒤 첫 읽기가 실패해도, 다시 읽어 제거를 보면 제거했다는 안내를 보인다", async () => {
    let state: SkillRepositoryView["state"] = "active";
    let failNext = false;
    const current = () =>
      detail(
        [on(1, "pdf")],
        state === "removed"
          ? { state, removed_by: USER_ID, removed_at: AT }
          : {},
      );
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => {
        if (!failNext) return json(200, current());
        failNext = false;
        return apiError(500, "INTERNAL", "boom");
      },
      [`DELETE ${ONE}`]: () => {
        state = "removed";
        failNext = true;
        return json(200, {
          repository: current().repository,
          receipt_id: RECEIPT_ID,
        });
      },
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "저장소 제거" }),
    );
    await user.click(
      within(await dialog()).getByRole("button", { name: "제거" }),
    );
    await user.click(await screen.findByRole("button", { name: "다시 시도" }));
    expect(
      await screen.findByText(
        "anthropics/skills 저장소를 제거했습니다. 스킬이 모두 회수됐습니다.",
      ),
    ).toBeDefined();
  });
});

describe("제거 화면에 보인 거절과 닫힌 대화상자", () => {
  const REMOVED_REFUSAL =
    "제거된 저장소입니다. 같은 GitHub 저장소를 다시 추가하면 되살아납니다.";
  const removedOr = (state: SkillRepositoryView["state"]) =>
    state === "removed" ? { state, removed_by: USER_ID, removed_at: AT } : {};

  test("제거 화면에 보인 확인의 거절은, 그 확인이 다시 읽어 되살아난 저장소를 보면 지워진다", async () => {
    let state: SkillRepositoryView["state"] = "active";
    const heldCheck: { answer?: () => void } = {};
    const heldRead: { answer?: () => void } = {};
    let holdRead = false;
    const { services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => {
        if (!holdRead)
          return json(200, detail([on(1, "pdf")], removedOr(state)));
        holdRead = false;
        return new Promise<Response>((resolve) => {
          heldRead.answer = () =>
            resolve(json(200, detail([on(1, "pdf")], removedOr(state))));
        });
      },
      [`POST ${ONE}/check`]: () => {
        state = "removed";
        return new Promise<Response>((resolve) => {
          heldCheck.answer = () =>
            resolve(
              apiError(400, "BAD_REQUEST", "removed", false, {
                reason_code: "repository_removed",
              }),
            );
        });
      },
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "지금 확인" }));
    await waitFor(() => expect(heldCheck.answer === undefined).toBe(false));
    void services.queryClient.invalidateQueries({ queryKey: [] });
    expect(await screen.findByText("제거됨")).toBeDefined();
    holdRead = true;
    heldCheck.answer?.();
    expect(await screen.findByText(REMOVED_REFUSAL)).toBeDefined();
    await waitFor(() => expect(heldRead.answer === undefined).toBe(false));
    // Added again elsewhere before the check's own read answers.
    state = "active";
    heldRead.answer?.();
    await waitFor(() =>
      expect(screen.queryByText("제거됨") === null).toBe(true),
    );
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(screen.queryByText(REMOVED_REFUSAL) === null).toBe(true);
  });

  test("되살아난 저장소에서 제거로 거절된 확인함은 그 이유를 한 곳에만 보인다", async () => {
    renderAt(PAGE, {
      ...asOwner,
      // Removed and added again before the page read it.
      [`GET ${ONE}`]: () => json(200, detail([noticed(1, "pdf")])),
      [`POST ${ONE}/skills/${skillId(1)}/acknowledge`]: () =>
        apiError(400, "BAD_REQUEST", "removed", false, {
          reason_code: "repository_removed",
        }),
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "pdf 알림 확인함" }),
    );
    expect(await screen.findByText(REMOVED_REFUSAL)).toBeDefined();
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(screen.getAllByText(REMOVED_REFUSAL).length).toBe(1);
  });

  test("스위치 대화상자가 열린 채 저장소가 제거되면 초점은 페이지 제목으로 간다", async () => {
    let state: SkillRepositoryView["state"] = "active";
    const { services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail([on(1, "pdf")], removedOr(state))),
    });
    const user = await setupUser();
    (await toggle("pdf")).focus();
    await user.keyboard(" ");
    await dialog();
    state = "removed";
    void services.queryClient.invalidateQueries({ queryKey: [] });
    await waitFor(() =>
      expect(screen.queryByRole("dialog") === null).toBe(true),
    );
    const title = screen.getByRole("heading", { level: 1 });
    await waitFor(() => expect(document.activeElement === title).toBe(true));
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(document.activeElement === title).toBe(true);
  });
});

describe("제거와 복구를 지난 결과와 초점", () => {
  const REMOVED_REFUSAL =
    "제거된 저장소입니다. 같은 GitHub 저장소를 다시 추가하면 되살아납니다.";
  const removedOr = (state: SkillRepositoryView["state"]) =>
    state === "removed" ? { state, removed_by: USER_ID, removed_at: AT } : {};

  test("마지막 알림의 확인함이 제거로 거절되고 저장소가 되살아나 있으면 초점은 페이지 제목으로 간다", async () => {
    let skills: SkillRepositorySkillView[] = [noticed(1, "pdf")];
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail(skills)),
      [`POST ${ONE}/skills/${skillId(1)}/acknowledge`]: () => {
        // Removed and added again: every skill starts off, with no notice.
        skills = [skill(1, "pdf")];
        return apiError(400, "BAD_REQUEST", "removed", false, {
          reason_code: "repository_removed",
        });
      },
    });
    const user = await setupUser();
    (await screen.findByRole("button", { name: "pdf 알림 확인함" })).focus();
    await user.keyboard("{Enter}");
    expect(await screen.findByText(REMOVED_REFUSAL)).toBeDefined();
    await waitFor(() =>
      expect(
        screen.queryByRole("heading", { name: "업데이트 알림" }) === null,
      ).toBe(true),
    );
    const title = screen.getByRole("heading", { level: 1 });
    await waitFor(() => expect(document.activeElement === title).toBe(true));
  });

  test.each([
    [
      "스위치",
      "pdf 스킬을 껐습니다. 새 세션은 이 스킬 없이 시작합니다.",
      async (user: Awaited<ReturnType<typeof setupUser>>) => {
        await user.click(await toggle("pdf"));
        await user.click(
          within(await dialog()).getByRole("button", { name: "끄기" }),
        );
      },
    ],
    [
      "지금 확인",
      "확인이 끝났습니다. 결과: 목록을 읽음",
      async (user: Awaited<ReturnType<typeof setupUser>>) => {
        await user.click(
          await screen.findByRole("button", { name: "지금 확인" }),
        );
      },
    ],
  ] as const)(
    "%s의 결과는 저장소가 밖에서 제거됐다 되살아난 뒤 다시 보이지 않는다",
    async (_what, said, act_) => {
      let state: SkillRepositoryView["state"] = "active";
      let skills = [on(1, "pdf")];
      const { services } = renderAt(PAGE, {
        ...asOwner,
        [`GET ${ONE}`]: () => json(200, detail(skills, removedOr(state))),
        [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () => {
          skills = [{ ...skill(1, "pdf"), current_version_id: VERSION_ID }];
          return json(200, {
            ...detail(skills),
            receipt_id: RECEIPT_ID,
            check: null,
          });
        },
        [`POST ${ONE}/check`]: () =>
          json(200, { ...detail(skills), outcome: "checked" }),
      });
      const user = await setupUser();
      await act_(user);
      expect(await screen.findByText(said)).toBeDefined();
      state = "removed";
      void services.queryClient.invalidateQueries({ queryKey: [] });
      expect(await screen.findByText("제거됨")).toBeDefined();
      state = "active";
      skills = [skill(1, "pdf")];
      void services.queryClient.invalidateQueries({ queryKey: [] });
      await waitFor(() =>
        expect(screen.queryByText("제거됨") === null).toBe(true),
      );
      await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
      expect(screen.queryByText(said) === null).toBe(true);
    },
  );
});

describe("다른 관리자의 확인과 클릭 순간의 사용처", () => {
  test("다른 관리자가 확인해 초점이 있던 알림이 다시 읽기로 사라지면 초점은 다음 알림으로 간다", async () => {
    let skills: SkillRepositorySkillView[] = [
      noticed(1, "pdf"),
      noticed(2, "docx"),
    ];
    const { services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail(skills)),
    });
    (await screen.findByRole("button", { name: "pdf 알림 확인함" })).focus();
    // Acknowledged by another manager; this page reads it gone.
    skills = [acknowledged(noticed(1, "pdf")), noticed(2, "docx")];
    void services.queryClient.invalidateQueries({ queryKey: [] });
    await waitFor(() =>
      expect(screen.queryByText("pdf v3 → v4 반영됨") === null).toBe(true),
    );
    await waitFor(() =>
      expect(
        document.activeElement ===
          screen.getByRole("button", { name: "docx 알림 확인함" }),
      ).toBe(true),
    );
  });

  test("사용처를 다시 읽기 시작한 직후, 화면이 바뀌기 전에 누른 켜기도 묻는다", async () => {
    let reads = 0;
    const { api, services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail([skill(1, "pdf")])),
      [USAGE]: () => (reads++ === 0 ? nobody() : parked),
    });
    await screen.findByText("지정된 에이전트 0개 · 끝나지 않은 세션 0개");
    const pdf = await toggle("pdf");
    // Before the page renders the read that just began.
    void services.queryClient.invalidateQueries({ queryKey: [] });
    fireEvent.click(pdf);
    expect(
      (await dialog()).textContent?.includes(
        "켜면 이 스킬을 지정해 둔 에이전트가 있으면 그 에이전트에 다시 적용됩니다.",
      ),
    ).toBe(true);
    expect(writes(api.calls)).toEqual([]);
  });
});

describe("같은 화면의 제거와 사라지는 링크", () => {
  const REMOVED_REFUSAL =
    "제거된 저장소입니다. 같은 GitHub 저장소를 다시 추가하면 되살아납니다.";
  const REMOVED_SAID =
    "anthropics/skills 저장소를 제거했습니다. 스킬이 모두 회수됐습니다.";
  const UNANSWERED =
    "요청이 끝까지 처리됐는지 알 수 없습니다. 적용됐을 수 있으니, 화면에 보이는 상태를 확인한 뒤 필요하면 다시 시도합니다.";

  test.each([
    ["제거의 답이 먼저", true],
    ["확인함의 거절이 먼저", false],
  ] as const)(
    "확인함을 보낸 뒤 이 화면에서 제거하면, %s 와도 제거와 거절을 함께 보인다",
    async (_order, removalFirst) => {
      let state: SkillRepositoryView["state"] = "active";
      const current = () =>
        detail(
          [noticed(1, "pdf")],
          state === "removed"
            ? { state, removed_by: USER_ID, removed_at: AT }
            : {},
        );
      const held: { ack?: () => void; removal?: () => void } = {};
      renderAt(PAGE, {
        ...asOwner,
        [`GET ${ONE}`]: () => json(200, current()),
        [`POST ${ONE}/skills/${skillId(1)}/acknowledge`]: () =>
          new Promise<Response>((resolve) => {
            held.ack = () =>
              resolve(
                apiError(400, "BAD_REQUEST", "removed", false, {
                  reason_code: "repository_removed",
                }),
              );
          }),
        [`DELETE ${ONE}`]: () =>
          new Promise<Response>((resolve) => {
            held.removal = () => {
              state = "removed";
              resolve(
                json(200, {
                  repository: current().repository,
                  receipt_id: RECEIPT_ID,
                }),
              );
            };
          }),
      });
      const user = await setupUser();
      await user.click(
        await screen.findByRole("button", { name: "pdf 알림 확인함" }),
      );
      await waitFor(() => expect(held.ack === undefined).toBe(false));
      await user.click(screen.getByRole("button", { name: "저장소 제거" }));
      await user.click(
        within(await dialog()).getByRole("button", { name: "제거" }),
      );
      await waitFor(() => expect(held.removal === undefined).toBe(false));
      const [first, second] = removalFirst
        ? [held.removal, held.ack]
        : [held.ack, held.removal];
      first?.();
      await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
      second?.();
      expect(await screen.findByText(REMOVED_SAID)).toBeDefined();
      expect(await screen.findByText(REMOVED_REFUSAL)).toBeDefined();
    },
  );

  test("확인함을 보내고 제거 대화상자를 연 사이 다른 관리자가 제거해 거절되어도, 제거를 확인하면 거절을 함께 보인다", async () => {
    let state: SkillRepositoryView["state"] = "active";
    const current = () =>
      detail(
        [noticed(1, "pdf")],
        state === "removed"
          ? { state, removed_by: USER_ID, removed_at: AT }
          : {},
      );
    let holding = false;
    const parked: (() => void)[] = [];
    const held: { ack?: () => void } = {};
    const { api } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () =>
        holding
          ? new Promise<Response>((resolve) => {
              parked.push(() => resolve(json(200, current())));
            })
          : json(200, current()),
      [`POST ${ONE}/skills/${skillId(1)}/acknowledge`]: () =>
        new Promise<Response>((resolve) => {
          held.ack = () =>
            resolve(
              apiError(400, "BAD_REQUEST", "removed", false, {
                reason_code: "repository_removed",
              }),
            );
        }),
      [`DELETE ${ONE}`]: () =>
        json(200, { repository: current().repository, receipt_id: RECEIPT_ID }),
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "pdf 알림 확인함" }),
    );
    await waitFor(() => expect(held.ack === undefined).toBe(false));
    await user.click(screen.getByRole("button", { name: "저장소 제거" }));
    const confirm = within(await dialog()).getByRole("button", {
      name: "제거",
    });
    // Another manager removes it; the refusal lands, its re-read is out.
    state = "removed";
    holding = true;
    held.ack?.();
    await waitFor(() => expect(parked.length > 0).toBe(true));
    await user.click(confirm);
    await waitFor(() =>
      expect(api.calls.some((call) => call.method === "DELETE")).toBe(true),
    );
    holding = false;
    for (const release of parked.splice(0)) release();
    expect(await screen.findByText(REMOVED_SAID)).toBeDefined();
    expect(await screen.findByText(REMOVED_REFUSAL)).toBeDefined();
  });

  test.each([
    ["확인함의 거절이 먼저", true],
    ["제거의 실패가 먼저", false],
  ] as const)(
    "제거 대화상자를 연 사이 다른 관리자가 제거해 확인함이 거절되고 이 화면의 제거가 실패하면, %s 와도 거절과 실패를 함께 보인다",
    async (_order, refusalFirst) => {
      let state: SkillRepositoryView["state"] = "active";
      const current = () =>
        detail(
          [noticed(1, "pdf")],
          state === "removed"
            ? { state, removed_by: USER_ID, removed_at: AT }
            : {},
        );
      let holding = false;
      const parked: (() => void)[] = [];
      const held: { ack?: () => void } = {};
      const { api } = renderAt(PAGE, {
        ...asOwner,
        [`GET ${ONE}`]: () =>
          holding
            ? new Promise<Response>((resolve) => {
                parked.push(() => resolve(json(200, current())));
              })
            : json(200, current()),
        [`POST ${ONE}/skills/${skillId(1)}/acknowledge`]: () =>
          new Promise<Response>((resolve) => {
            held.ack = () =>
              resolve(
                apiError(400, "BAD_REQUEST", "removed", false, {
                  reason_code: "repository_removed",
                }),
              );
          }),
        [`DELETE ${ONE}`]: () => {
          throw new TypeError("fetch failed");
        },
      });
      const user = await setupUser();
      await user.click(
        await screen.findByRole("button", { name: "pdf 알림 확인함" }),
      );
      await waitFor(() => expect(held.ack === undefined).toBe(false));
      await user.click(screen.getByRole("button", { name: "저장소 제거" }));
      const confirm = within(await dialog()).getByRole("button", {
        name: "제거",
      });
      // Another manager removes it; this page's reads are held from here.
      state = "removed";
      holding = true;
      if (refusalFirst) {
        held.ack?.();
        await waitFor(() => expect(parked.length > 0).toBe(true));
      }
      await user.click(confirm);
      await waitFor(() =>
        expect(api.calls.some((call) => call.method === "DELETE")).toBe(true),
      );
      if (!refusalFirst) {
        await waitFor(() => expect(parked.length > 0).toBe(true));
        held.ack?.();
        await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
      }
      holding = false;
      for (const release of parked.splice(0)) release();
      expect(await screen.findByText(REMOVED_REFUSAL)).toBeDefined();
      expect(await screen.findByText(UNANSWERED)).toBeDefined();
    },
  );

  test("이 화면의 제거가 실패한 뒤 제거를 읽고 나서 확인함의 거절이 와도, 거절과 실패를 함께 보인다", async () => {
    let state: SkillRepositoryView["state"] = "active";
    const current = () =>
      detail(
        [noticed(1, "pdf")],
        state === "removed"
          ? { state, removed_by: USER_ID, removed_at: AT }
          : {},
      );
    const held: { ack?: () => void } = {};
    const { api } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, current()),
      [`POST ${ONE}/skills/${skillId(1)}/acknowledge`]: () =>
        new Promise<Response>((resolve) => {
          held.ack = () =>
            resolve(
              apiError(400, "BAD_REQUEST", "removed", false, {
                reason_code: "repository_removed",
              }),
            );
        }),
      [`DELETE ${ONE}`]: () => {
        throw new TypeError("fetch failed");
      },
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "pdf 알림 확인함" }),
    );
    await waitFor(() => expect(held.ack === undefined).toBe(false));
    await user.click(screen.getByRole("button", { name: "저장소 제거" }));
    state = "removed";
    await user.click(
      within(await dialog()).getByRole("button", { name: "제거" }),
    );
    await waitFor(() =>
      expect(api.calls.some((call) => call.method === "DELETE")).toBe(true),
    );
    // The removal's re-read shows it gone before the refusal lands.
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "저장소 제거" }) === null,
      ).toBe(true),
    );
    held.ack?.();
    expect(await screen.findByText(REMOVED_REFUSAL)).toBeDefined();
    expect(await screen.findByText(UNANSWERED)).toBeDefined();
  });

  test("이름 링크에 초점이 있을 때 다른 관리자의 제거를 읽으면 초점은 제목으로 간다", async () => {
    let over: Partial<SkillRepositoryView> = {};
    const { services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail([on(1, "pdf")], over)),
      "GET /v1/workspace/skills": () =>
        json(200, { items: [librarySkill("pdf")] }),
    });
    const row = await rowOf("pdf");
    await waitFor(() =>
      expect(within(row).queryByRole("link", { name: "pdf" }) === null).toBe(
        false,
      ),
    );
    within(row).getByRole("link", { name: "pdf" }).focus();
    over = { state: "removed", removed_by: USER_ID, removed_at: AT };
    void services.queryClient.invalidateQueries({ queryKey: [] });
    const title = screen.getByRole("heading", { level: 1 });
    await waitFor(() => expect(document.activeElement === title).toBe(true));
  });

  test("초점이 있던 이름 링크가 다시 읽기로 사라지면 초점은 그 행의 스위치로 간다", async () => {
    let skills = [on(1, "pdf")];
    const { services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail(skills)),
      "GET /v1/workspace/skills": () =>
        json(200, { items: [librarySkill("pdf")] }),
    });
    const row = await rowOf("pdf");
    await waitFor(() =>
      expect(within(row).queryByRole("link", { name: "pdf" }) === null).toBe(
        false,
      ),
    );
    within(row).getByRole("link", { name: "pdf" }).focus();
    // Switched off by another manager.
    skills = [{ ...skill(1, "pdf"), current_version_id: VERSION_ID }];
    void services.queryClient.invalidateQueries({ queryKey: [] });
    await waitFor(async () =>
      expect(
        within(await rowOf("pdf")).queryByRole("link", { name: "pdf" }) ===
          null,
      ).toBe(true),
    );
    await waitFor(async () =>
      expect(document.activeElement === (await toggle("pdf"))).toBe(true),
    );
  });

  test("알림의 범위가 줄어 거절되면 원인을 단정하지 않고, 줄어든 알림을 보인다", async () => {
    let skills: SkillRepositorySkillView[] = [
      noticed(1, "pdf", {
        to: { version_id: THIRD_VERSION_ID, version: 5, commit: sha("c") },
      }),
    ];
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail(skills)),
      [`POST ${ONE}/skills/${skillId(1)}/acknowledge`]: () => {
        // v5 was rejected meanwhile: the notice falls back to v4.
        skills = [noticed(1, "pdf")];
        return apiError(409, "CONFLICT", "notice changed", false, {
          reason_code: "notice_changed",
        });
      },
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "pdf 알림 확인함" }),
    );
    expect(
      await screen.findByText(
        "그사이 알림이 바뀌었습니다. 지금의 알림을 읽은 뒤 다시 확인합니다.",
      ),
    ).toBeDefined();
    expect(await screen.findByText("pdf v3 → v4 반영됨")).toBeDefined();
  });
});

describe("열린 화면 아래에서 바뀐 읽기", () => {
  test("켜는 대화상자가 열린 사이 스킬 이름이 바뀌면, 켜기를 눌러도 보내지 않고 바뀌었다고 말한다", async () => {
    const path = skill(1, "pdf").path;
    let skills = [{ ...skill(1, "pdf"), current_version_id: VERSION_ID }];
    const { api, services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail(skills)),
      [`GET ${ONE}/usage`]: () =>
        json(200, {
          agents: 2,
          sessions: 0,
          skills: [{ skill_id: skillId(1), agents: 2, sessions: 0 }],
        }),
    });
    const user = await setupUser();
    await screen.findByText("지정된 에이전트 2개 · 끝나지 않은 세션 0개");
    await user.click(await toggle("pdf"));
    const confirm = within(await dialog()).getByRole("button", {
      name: "켜기",
    });
    // SKILL.md renamed in the same directory: the id stays.
    skills = [{ ...skill(1, "docx"), path, current_version_id: VERSION_ID }];
    void services.queryClient.invalidateQueries({ queryKey: [] });
    // The page behind the modal dialog is hidden from role queries.
    await waitFor(() =>
      expect(screen.queryAllByText("docx").length > 0).toBe(true),
    );
    await user.click(confirm);
    expect(
      await screen.findByText(
        "그사이 pdf 스킬이 바뀌어 스위치를 바꾸지 않았습니다. 지금의 행을 확인한 뒤 다시 고릅니다.",
      ),
    ).toBeDefined();
    expect(writes(api.calls)).toEqual([]);
    await waitFor(() =>
      expect(screen.queryByRole("dialog") === null).toBe(true),
    );
  });

  test("처음 읽는 동안 제목에 둔 초점은 읽기가 끝나도 그 제목에 남는다", async () => {
    let first = true;
    const held: { read?: () => void } = {};
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => {
        if (!first) return json(200, detail());
        first = false;
        return new Promise<Response>((resolve) => {
          held.read = () => resolve(json(200, detail()));
        });
      },
    });
    await waitFor(() => expect(held.read === undefined).toBe(false));
    const loading = await screen.findByRole("heading", { level: 1 });
    loading.focus();
    expect(document.activeElement === loading).toBe(true);
    held.read?.();
    await rowOf("pdf");
    const title = screen.getByRole("heading", { level: 1 });
    expect(title === loading).toBe(true);
    expect(document.activeElement === title).toBe(true);
  });
});

describe("다른 요청이 바꾼 행과 이름", () => {
  test("읽기가 캐시에 들어오고 화면이 바뀌기 전에 켜기를 눌러도, 이름이 바뀐 스킬에는 보내지 않는다", async () => {
    const path = skill(1, "pdf").path;
    const skills = [{ ...skill(1, "pdf"), current_version_id: VERSION_ID }];
    const { api, services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail(skills)),
      [`GET ${ONE}/usage`]: () =>
        json(200, {
          agents: 2,
          sessions: 0,
          skills: [{ skill_id: skillId(1), agents: 2, sessions: 0 }],
        }),
    });
    const user = await setupUser();
    await screen.findByText("지정된 에이전트 2개 · 끝나지 않은 세션 0개");
    await user.click(await toggle("pdf"));
    const confirm = within(await dialog()).getByRole("button", {
      name: "켜기",
    });
    const query = services.queryClient
      .getQueryCache()
      .findAll()
      .find((entry) => {
        const data = entry.state.data as { skills?: unknown } | undefined;
        return (
          entry.queryKey.includes("skill-repositories") &&
          !entry.queryKey.includes("usage") &&
          data?.skills !== undefined
        );
      });
    expect(query === undefined).toBe(false);
    // In the cache, not yet rendered: the click runs before React does.
    services.queryClient.setQueryData(
      query?.queryKey ?? [],
      detail([{ ...skill(1, "docx"), path, current_version_id: VERSION_ID }]),
    );
    fireEvent.click(confirm);
    expect(
      await screen.findByText(
        "그사이 pdf 스킬이 바뀌어 스위치를 바꾸지 않았습니다. 지금의 행을 확인한 뒤 다시 고릅니다.",
      ),
    ).toBeDefined();
    expect(writes(api.calls)).toEqual([]);
  });

  test("끄는 답이 그사이 다시 켜진 행을 담으면 껐다고만 하지 않는다", async () => {
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail([on(1, "pdf")])),
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () =>
        json(200, {
          ...detail([on(1, "pdf")]),
          receipt_id: RECEIPT_ID,
          check: null,
        }),
    });
    const user = await setupUser();
    await user.click(await toggle("pdf"));
    await user.click(
      within(await dialog()).getByRole("button", { name: "끄기" }),
    );
    expect(
      await screen.findByText(
        "pdf 스킬을 껐지만 그사이 다시 켜졌습니다. 지금 스위치는 켜져 있습니다.",
      ),
    ).toBeDefined();
    expect(
      screen.queryByText(
        "pdf 스킬을 껐습니다. 새 세션은 이 스킬 없이 시작합니다.",
      ) === null,
    ).toBe(true);
  });

  test("사용처가 없어 바로 켜는 스위치도, 화면이 바뀌기 전 캐시에 든 읽기로 이름이 바뀌었으면 보내지 않는다", async () => {
    const path = skill(1, "pdf").path;
    const { api, services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () =>
        json(
          200,
          detail([{ ...skill(1, "pdf"), current_version_id: VERSION_ID }]),
        ),
    });
    await screen.findByText("지정된 에이전트 0개 · 끝나지 않은 세션 0개");
    const pdf = await toggle("pdf");
    const query = services.queryClient
      .getQueryCache()
      .findAll()
      .find((entry) => {
        const data = entry.state.data as { skills?: unknown } | undefined;
        return (
          entry.queryKey.includes("skill-repositories") &&
          !entry.queryKey.includes("usage") &&
          data?.skills !== undefined
        );
      });
    expect(query === undefined).toBe(false);
    services.queryClient.setQueryData(
      query?.queryKey ?? [],
      detail([{ ...skill(1, "docx"), path, current_version_id: VERSION_ID }]),
    );
    fireEvent.click(pdf);
    expect(
      await screen.findByText(
        "그사이 pdf 스킬이 바뀌어 스위치를 바꾸지 않았습니다. 지금의 행을 확인한 뒤 다시 고릅니다.",
      ),
    ).toBeDefined();
    expect(writes(api.calls)).toEqual([]);
  });

  test("꺼진 스킬의 알림은 업데이트 알림에 보이지 않는다", async () => {
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () =>
        json(
          200,
          detail([
            {
              ...skill(1, "docx"),
              path: "skills/pdf",
              current_version_id: VERSION_ID,
              notice: noticed(1, "pdf").notice,
            },
          ]),
        ),
      "GET /v1/workspace/skills": () => json(200, { items: [] }),
    });
    // Switched off, it is in no new session: nothing to acknowledge.
    expect(await toggle("docx")).toBeDefined();
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(
      screen.queryByRole("heading", { name: "업데이트 알림" }) === null,
    ).toBe(true);
  });

  test("버전 뒤에 이름이 바뀐 디렉터리를 끄면, 대화상자와 결과는 회수되는 버전의 이름으로 부른다", async () => {
    let skills: SkillRepositorySkillView[] = [
      { ...on(1, "pdf"), name: "docx" },
    ];
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail(skills)),
      "GET /v1/workspace/skills": () =>
        json(200, { items: [librarySkill("pdf")] }),
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () => {
        skills = [
          {
            ...skill(1, "docx"),
            path: "skills/pdf",
            current_version_id: VERSION_ID,
          },
        ];
        return json(200, {
          ...detail(skills),
          receipt_id: RECEIPT_ID,
          check: null,
        });
      },
    });
    const user = await setupUser();
    const row = await rowOf("docx");
    // The library has read the version: the row links to it.
    await waitFor(() =>
      expect(within(row).queryByRole("link") === null).toBe(false),
    );
    await user.click(await toggle("docx"));
    const open = await dialog();
    expect(open.textContent?.includes("pdf")).toBe(true);
    await user.click(within(open).getByRole("button", { name: "끄기" }));
    expect(
      await screen.findByText(
        "pdf 스킬을 껐습니다. 새 세션은 이 스킬 없이 시작합니다.",
      ),
    ).toBeDefined();
  });

  test("알림의 초점을 앗은 같은 읽기가 다른 스위치를 잠가도, 초점은 다음 알림으로 간다", async () => {
    let skills: SkillRepositorySkillView[] = [
      noticed(1, "pdf"),
      skill(2, "docx"),
      noticed(3, "xlsx"),
    ];
    const { services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail(skills)),
    });
    (await screen.findByRole("button", { name: "pdf 알림 확인함" })).focus();
    // Another manager acknowledged pdf; docx left the listing.
    skills = [
      acknowledged(noticed(1, "pdf")),
      skill(2, "docx", { present: false }),
      noticed(3, "xlsx"),
    ];
    void services.queryClient.invalidateQueries({ queryKey: [] });
    const next = await screen.findByRole("button", {
      name: "xlsx 알림 확인함",
    });
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "pdf 알림 확인함" }) === null,
      ).toBe(true),
    );
    await waitFor(() => expect(document.activeElement === next).toBe(true));
  });

  test("SKILL.md 이름이 바뀐 디렉터리의 알림은 그 버전이 등록된 이름으로, 같은 이름의 알림은 디렉터리로 구별해 보인다", async () => {
    const pdfPath = skill(1, "pdf").path;
    const otherPath = "skills/pdf-tools";
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () =>
        json(
          200,
          detail([
            // Renamed in its directory; v4 is the library's "pdf".
            {
              ...noticed(1, "pdf", {
                to: {
                  version_id: NEXT_VERSION_ID,
                  version: 4,
                  commit: sha("b"),
                },
              }),
              name: "docx",
            },
            {
              ...noticed(2, "pdf", {
                to: {
                  version_id: THIRD_VERSION_ID,
                  version: 5,
                  commit: sha("c"),
                },
              }),
              path: otherPath,
            },
          ]),
        ),
      "GET /v1/workspace/skills": () =>
        json(200, { items: [librarySkill("pdf", NEXT_VERSION_ID)] }),
    });
    expect(
      await screen.findByRole("button", {
        name: `pdf (${pdfPath}) 알림 확인함`,
      }),
    ).toBeDefined();
    expect(
      screen.getByRole("button", { name: `pdf (${otherPath}) 알림 확인함` }),
    ).toBeDefined();
    expect(
      screen.queryByRole("button", { name: "docx 알림 확인함" }) === null,
    ).toBe(true);
  });
});

describe("제거와 되살리기를 지난 쓰기", () => {
  // Removed (4) and registered again (5) elsewhere: two generations on from
  // the one the page read.
  const BACK = skillRepositoryGenerationSchema.parse(5);
  const ON =
    "pdf 스킬을 켰습니다. 자동 검사를 통과해 에이전트 설정 화면에 보입니다.";
  const OFF = "pdf 스킬을 껐습니다. 새 세션은 이 스킬 없이 시작합니다.";
  const QUEUED = "이미 도는 확인이 있어, 그 확인이 끝나면 한 번 더 읽습니다.";
  const UNANSWERED =
    "요청이 끝까지 처리됐는지 알 수 없습니다. 적용됐을 수 있으니, 화면에 보이는 상태를 확인한 뒤 필요하면 다시 시도합니다.";
  const MOVED_ON =
    "그사이 저장소가 바뀌었습니다(제거, 되살리기, ref 변경). 화면을 다시 읽은 뒤 다시 시도합니다.";
  const said = (text: string) => screen.queryByText(text) !== null;
  const heldBy = (element: Element | null) =>
    element?.getAttribute("aria-disabled") === "true";
  const landed = () =>
    act(() => new Promise((resolve) => setTimeout(resolve, 50)));

  test("제거 전에 보낸 켜기는, 되살아난 저장소를 읽으면 스위치를 잡아 두지 않고 늦게 온 답도 말하지 않는다", async () => {
    let generation = GENERATION;
    const held: (() => void)[] = [];
    const { api, services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () =>
        json(200, detail([skill(1, "pdf")], { generation })),
      // The first was applied before the removal; each answers when told.
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () =>
        new Promise<Response>((resolve) => {
          const at = held.length === 0 ? GENERATION : BACK;
          held.push(() =>
            resolve(
              json(200, {
                ...detail([on(1, "pdf")], { generation: at }),
                receipt_id: RECEIPT_ID,
                check: "checked",
              }),
            ),
          );
        }),
    });
    const pdf = () => screen.getByRole("switch", { name: "pdf" });
    const user = await setupUser();
    await user.click(await toggle("pdf"));
    await waitFor(() => expect(held.length).toBe(1));
    expect(heldBy(pdf())).toBe(true);
    generation = BACK;
    void services.queryClient.invalidateQueries({ queryKey: [] });
    await waitFor(() => expect(heldBy(pdf())).toBe(false));
    // Pressed again on the restored repository: that call holds the switch,
    // and the first one's answer does not let it go.
    await user.click(pdf());
    await waitFor(() => expect(held.length).toBe(2));
    expect(sentGenerations(api.calls)).toEqual(["3", "5"]);
    held[0]?.();
    await landed();
    await landed();
    expect(said(ON)).toBe(false);
    expect(heldBy(pdf())).toBe(true);
    held[1]?.();
    expect(await screen.findByText(ON)).toBeDefined();
  });

  test("제거 전에 보낸 켜기의 결과는, 되살아난 저장소를 읽으면 지워진다", async () => {
    let generation = GENERATION;
    const { services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail([on(1, "pdf")], { generation })),
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () =>
        json(200, {
          ...detail([skill(1, "pdf", { current_version_id: VERSION_ID })]),
          receipt_id: RECEIPT_ID,
          check: null,
        }),
    });
    const user = await setupUser();
    await user.click(await toggle("pdf"));
    // Off is confirmed first: this one has a version.
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "끄기",
      }),
    );
    expect(await screen.findByText(OFF)).toBeDefined();
    generation = BACK;
    void services.queryClient.invalidateQueries({ queryKey: [] });
    await waitFor(() => expect(said(OFF)).toBe(false));
  });

  test("제거 전에 보낸 지금 확인이 밀렸다는 답은, 되살아난 저장소를 읽은 뒤 오면 말하지 않고 그 확인을 기다리지 않는다", async () => {
    let generation = GENERATION;
    let reads = 0;
    const held: { answer?: () => void } = {};
    // Registered again, the repository was checked anew.
    const restored = () =>
      detail([on(1, "pdf")], {
        generation: BACK,
        last_sync: {
          at: "2026-11-28T09:05:00.000Z",
          trigger: { kind: "register", user_id: USER_ID },
          commit: sha("e"),
          result: "listed",
          issues: [],
        },
      });
    // "확인하는 중…" while its call is out.
    const checkNow = () =>
      screen.queryByRole("button", { name: /^(지금 확인|확인하는 중…)$/ });
    await polling(async (settle) => {
      const { services } = renderAt(PAGE, {
        ...asOwner,
        [`GET ${ONE}`]: () => {
          reads++;
          return json(
            200,
            generation === GENERATION ? detail([on(1, "pdf")]) : restored(),
          );
        },
        [`POST ${ONE}/check`]: () =>
          new Promise<Response>((resolve) => {
            held.answer = () =>
              resolve(
                json(200, { ...detail([on(1, "pdf")]), outcome: "queued" }),
              );
          }),
      });
      await settle(() => checkNow() !== null);
      fireEvent.click(checkNow() as HTMLElement);
      await settle(() => held.answer !== undefined && heldBy(checkNow()));
      expect(heldBy(checkNow())).toBe(true);
      generation = BACK;
      void services.queryClient.invalidateQueries({ queryKey: [] });
      // The restored page itself, its button free: not a page that failed
      // to read, which has no button to hold.
      await settle(
        () => checkNow()?.textContent === "지금 확인" && !heldBy(checkNow()),
      );
      expect(checkNow()?.textContent).toBe("지금 확인");
      expect(heldBy(checkNow())).toBe(false);
      held.answer?.();
      await settle(() => false, STEP_MS, 24);
      expect(said(QUEUED)).toBe(false);
      // What the restored repository's own check wrote is not that call's.
      expect(said("마지막 확인이 새로 기록됐습니다. 결과: 목록을 읽음")).toBe(
        false,
      );
      const after = reads;
      await clockTo(settle, Date.now() + 8 * POLL_MS, () => true);
      expect(reads).toBe(after);
    });
  });

  test("제거 전에 보낸 알림 확인함은, 되살아난 저장소를 읽으면 다른 알림을 잡아 두지 않고 늦게 온 답도 말하지 않는다", async () => {
    let generation = GENERATION;
    const held: { answer?: () => void } = {};
    const { api, services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () =>
        json(
          200,
          detail([noticed(1, "pdf"), noticed(2, "docx")], { generation }),
        ),
      [`POST ${ONE}/skills/${skillId(1)}/acknowledge`]: () =>
        new Promise<Response>((resolve) => {
          held.answer = () =>
            resolve(
              json(200, {
                ...detail([
                  acknowledged(noticed(1, "pdf")),
                  noticed(2, "docx"),
                ]),
                receipt_id: RECEIPT_ID,
              }),
            );
        }),
      [`POST ${ONE}/skills/${skillId(2)}/acknowledge`]: () =>
        json(200, {
          ...detail([noticed(1, "pdf"), acknowledged(noticed(2, "docx"))], {
            generation: BACK,
          }),
          receipt_id: RECEIPT_ID,
        }),
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "pdf 알림 확인함" }),
    );
    await waitFor(() => expect(held.answer === undefined).toBe(false));
    const docx = () => screen.getByRole("button", { name: "docx 알림 확인함" });
    expect(heldBy(docx())).toBe(true);
    // Read back without the page reading it removed: the section stays.
    generation = BACK;
    void services.queryClient.invalidateQueries({ queryKey: [] });
    await waitFor(() => expect(heldBy(docx())).toBe(false));
    await user.click(docx());
    expect(
      await screen.findByText("docx 스킬의 업데이트 알림을 확인했습니다."),
    ).toBeDefined();
    expect(sentGenerations(api.calls)).toEqual(["3", "5"]);
    held.answer?.();
    await landed();
    await landed();
    expect(said("pdf 스킬의 업데이트 알림을 확인했습니다.")).toBe(false);
    // Nor takes the place of what the restored repository's call said.
    expect(said("docx 스킬의 업데이트 알림을 확인했습니다.")).toBe(true);
  });

  test("세대가 바뀌어 거절된 쓰기는, 다시 읽은 새 세대에서도 그 이유를 말한다", async () => {
    let generation = GENERATION;
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail(ANTHROPIC, { generation })),
      [`POST ${ONE}/check`]: () => {
        generation = BACK;
        return apiError(412, "VERSION_MISMATCH", "Changed", false, {
          reason_code: "repository_changed",
          current_generation: BACK,
        });
      },
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "지금 확인" }));
    expect(await screen.findByText(MOVED_ON)).toBeDefined();
    await landed();
    await landed();
    expect(said(MOVED_ON)).toBe(true);
  });

  test("이 화면이 바꾼 ref는 세대를 하나 올리지만, 그 결과는 다시 읽은 뒤에도 남는다", async () => {
    let generation = GENERATION;
    let ref = "main";
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail(ANTHROPIC, { generation, ref })),
      [`PUT ${ONE}/ref`]: () => {
        generation = skillRepositoryGenerationSchema.parse(4);
        ref = "v2";
        return json(200, {
          ...detail(ANTHROPIC, { generation, ref }),
          receipt_id: RECEIPT_ID,
          check: "checked",
        });
      },
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "ref 바꾸기" }));
    const dialog = await screen.findByRole("dialog", { name: "ref 바꾸기" });
    const input = within(dialog).getByLabelText("ref") as HTMLInputElement;
    await user.clear(input);
    await user.type(input, "v2");
    await user.click(within(dialog).getByRole("button", { name: "바꾸기" }));
    expect(
      await screen.findByText("따라가는 ref를 바꿨습니다: v2"),
    ).toBeDefined();
    await landed();
    await landed();
    expect(said("따라가는 ref를 바꿨습니다: v2")).toBe(true);
  });

  test("답이 오지 않은 ref 변경이 적용돼 세대가 하나 올라도, 그렇게 말한 것은 남는다", async () => {
    let generation = GENERATION;
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail(ANTHROPIC, { generation })),
      [`PUT ${ONE}/ref`]: () => {
        generation = skillRepositoryGenerationSchema.parse(4);
        return apiError(503, "BACKEND_UNAVAILABLE", "Ran out of time", true);
      },
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "ref 바꾸기" }));
    const dialog = await screen.findByRole("dialog", { name: "ref 바꾸기" });
    await user.click(within(dialog).getByRole("button", { name: "바꾸기" }));
    expect(await screen.findByText(UNANSWERED)).toBeDefined();
    await landed();
    await landed();
    expect(said(UNANSWERED)).toBe(true);
  });

  test("제거 전에 보낸 지금 확인이 되살아난 저장소를 읽은 채 답해도, 그 답은 말하지 않는다", async () => {
    const LEASE_LOST =
      "다른 확인이 이 저장소를 넘겨받았습니다. 그 확인이 결과를 기록하면 마지막 확인에 보입니다.";
    let generation = GENERATION;
    const held: { answer?: () => void } = {};
    const { services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail(ANTHROPIC, { generation })),
      // Its lease taken by the restore's check, the call reads the
      // repository again: the restored one.
      [`POST ${ONE}/check`]: () =>
        new Promise<Response>((resolve) => {
          held.answer = () =>
            resolve(
              json(200, {
                ...detail(ANTHROPIC, { generation: BACK }),
                outcome: "lease_lost",
              }),
            );
        }),
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "지금 확인" }));
    await waitFor(() => expect(held.answer === undefined).toBe(false));
    generation = BACK;
    void services.queryClient.invalidateQueries({ queryKey: [] });
    expect(
      await screen.findByRole("button", { name: "지금 확인" }),
    ).toBeDefined();
    held.answer?.();
    await landed();
    await landed();
    expect(said(LEASE_LOST)).toBe(false);
  });

  test("제거 전에 보낸 지금 확인의 늦은 답은, 되살아난 저장소에서 보낸 확인이 말한 것을 덮지 않는다", async () => {
    let generation = GENERATION;
    const held: { answer?: () => void } = {};
    let checks = 0;
    const { services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail(ANTHROPIC, { generation })),
      [`POST ${ONE}/check`]: () => {
        checks++;
        if (checks > 1)
          return json(200, {
            ...detail(ANTHROPIC, { generation: BACK }),
            outcome: "queued",
          });
        return new Promise<Response>((resolve) => {
          held.answer = () =>
            resolve(json(200, { ...detail(ANTHROPIC), outcome: "queued" }));
        });
      },
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "지금 확인" }));
    await waitFor(() => expect(held.answer === undefined).toBe(false));
    generation = BACK;
    void services.queryClient.invalidateQueries({ queryKey: [] });
    await user.click(await screen.findByRole("button", { name: "지금 확인" }));
    expect(await screen.findByText(QUEUED)).toBeDefined();
    held.answer?.();
    await landed();
    await landed();
    expect(said(QUEUED)).toBe(true);
  });

  test.each([
    ["세대를 보이는 답", true],
    ["세대 없는 답", false],
  ] as const)(
    "이 화면의 제거가 다른 곳의 ref 변경 뒤 저장소를 제거하면, 늦게 온 %s도 제거를 말한다",
    async (_, numbered) => {
      let state: SkillRepositoryView["state"] = "active";
      let generation = GENERATION;
      const held: { answer?: () => void } = {};
      const current = () =>
        detail(
          ANTHROPIC,
          state === "removed"
            ? { state, removed_by: USER_ID, removed_at: AT, generation }
            : { generation },
        );
      const { services } = renderAt(
        PAGE,
        {
          ...asOwner,
          [`GET ${ONE}`]: () => json(200, current()),
          [`DELETE ${ONE}`]: () => {
            // Pointed at another ref elsewhere first: the removal is the
            // generation after that.
            state = "removed";
            generation = BACK;
            const repository = current().repository;
            if (!numbered)
              delete (repository as { generation?: unknown }).generation;
            return new Promise<Response>((resolve) => {
              held.answer = () =>
                resolve(json(200, { repository, receipt_id: RECEIPT_ID }));
            });
          },
        },
        "ko",
        "warn",
      );
      const user = await setupUser();
      const zone = (
        await screen.findByRole("heading", { name: "위험 구역" })
      ).closest("section") as HTMLElement;
      await user.click(
        within(zone).getByRole("button", { name: "저장소 제거" }),
      );
      const dialog = await screen.findByRole("dialog", { name: "저장소 제거" });
      await user.click(within(dialog).getByRole("button", { name: "제거" }));
      await waitFor(() => expect(held.answer === undefined).toBe(false));
      void services.queryClient.invalidateQueries({ queryKey: [] });
      await waitFor(() =>
        expect(screen.queryByRole("heading", { name: "위험 구역" })).toBeNull(),
      );
      held.answer?.();
      expect(await screen.findByText(/저장소를 제거했습니다/)).toBeDefined();
    },
  );

  test("다른 곳에서 ref가 두 번 바뀐 뒤 한 제거의 답은, 화면이 그 세대를 읽기 전에 와도 제거를 말한다", async () => {
    let state: SkillRepositoryView["state"] = "active";
    let generation = GENERATION;
    const held: { answer?: () => void } = {};
    const current = () =>
      detail(
        ANTHROPIC,
        state === "removed"
          ? { state, removed_by: USER_ID, removed_at: AT, generation }
          : { generation },
      );
    const { services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, current()),
      [`DELETE ${ONE}`]: () =>
        new Promise<Response>((resolve) => {
          held.answer = () => {
            state = "removed";
            generation = skillRepositoryGenerationSchema.parse(6);
            resolve(
              json(200, {
                repository: current().repository,
                receipt_id: RECEIPT_ID,
              }),
            );
          };
        }),
    });
    const user = await setupUser();
    const zone = (
      await screen.findByRole("heading", { name: "위험 구역" })
    ).closest("section") as HTMLElement;
    await user.click(within(zone).getByRole("button", { name: "저장소 제거" }));
    const dialog = await screen.findByRole("dialog", { name: "저장소 제거" });
    await user.click(within(dialog).getByRole("button", { name: "제거" }));
    await waitFor(() => expect(held.answer === undefined).toBe(false));
    // Pointed at other refs twice elsewhere; this page reads that.
    generation = BACK;
    const before = services.queryClient.getQueryCache().find({
      queryKey: [],
      exact: false,
      predicate: (query) =>
        JSON.stringify(query.queryKey).includes(REPOSITORY_ID),
    })?.state.dataUpdatedAt;
    void services.queryClient.invalidateQueries({
      queryKey: [],
      predicate: (query) =>
        JSON.stringify(query.queryKey).includes(REPOSITORY_ID),
    });
    await waitFor(() =>
      expect(
        services.queryClient.getQueryCache().find({
          queryKey: [],
          exact: false,
          predicate: (query) =>
            JSON.stringify(query.queryKey).includes(REPOSITORY_ID),
        })?.state.dataUpdatedAt,
      ).not.toBe(before),
    );
    await landed();
    // The removal removed the generation after those, and answers first.
    held.answer?.();
    expect(await screen.findByText(/저장소를 제거했습니다/)).toBeDefined();
  });

  test("되살아난 뒤 다시 한 제거 옆의 거절은, 처음 제거의 늦은 답이 지우지 않는다", async () => {
    const REFUSED =
      "제거된 저장소입니다. 같은 GitHub 저장소를 다시 추가하면 되살아납니다.";
    let state: SkillRepositoryView["state"] = "active";
    let generation = GENERATION;
    let removals = 0;
    const held: { answer?: () => void; check?: () => void } = {};
    const current = () =>
      detail(
        ANTHROPIC,
        state === "removed"
          ? { state, removed_by: USER_ID, removed_at: AT, generation }
          : { generation },
      );
    const { services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, current()),
      [`DELETE ${ONE}`]: () => {
        removals++;
        state = "removed";
        generation = skillRepositoryGenerationSchema.parse(
          removals === 1 ? 4 : 6,
        );
        const answer = json(200, {
          repository: current().repository,
          receipt_id: RECEIPT_ID,
        });
        if (removals > 1) return answer;
        return new Promise<Response>((resolve) => {
          held.answer = () => resolve(answer);
        });
      },
      [`POST ${ONE}/check`]: () =>
        new Promise<Response>((resolve) => {
          held.check = () =>
            resolve(
              apiError(400, "BAD_REQUEST", "removed", false, {
                reason_code: "repository_removed",
              }),
            );
        }),
    });
    const user = await setupUser();
    const removeHere = async () => {
      const zone = (
        await screen.findByRole("heading", { name: "위험 구역" })
      ).closest("section") as HTMLElement;
      await user.click(
        within(zone).getByRole("button", { name: "저장소 제거" }),
      );
      const dialog = await screen.findByRole("dialog", { name: "저장소 제거" });
      await user.click(within(dialog).getByRole("button", { name: "제거" }));
    };
    await removeHere();
    await waitFor(() => expect(held.answer === undefined).toBe(false));
    void services.queryClient.invalidateQueries({ queryKey: [] });
    await waitFor(() =>
      expect(screen.queryByRole("heading", { name: "위험 구역" })).toBeNull(),
    );
    // Registered again elsewhere; a check goes out from here.
    state = "active";
    generation = BACK;
    void services.queryClient.invalidateQueries({ queryKey: [] });
    await user.click(await screen.findByRole("button", { name: "지금 확인" }));
    await waitFor(() => expect(held.check === undefined).toBe(false));
    // Removed here again before the check answers.
    await removeHere();
    expect(await screen.findByText(/저장소를 제거했습니다/)).toBeDefined();
    held.check?.();
    expect(await screen.findByText(REFUSED)).toBeDefined();
    held.answer?.();
    await landed();
    await landed();
    expect(said(REFUSED)).toBe(true);
  });

  test("제거 전에 보낸 끄기의 늦은 답은, 되살아난 저장소에서 다시 연 끄기 확인창을 닫지 않는다", async () => {
    let generation = GENERATION;
    const held: { answer?: () => void } = {};
    const { services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail([on(1, "pdf")], { generation })),
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () =>
        new Promise<Response>((resolve) => {
          held.answer = () =>
            resolve(
              json(200, {
                ...detail([
                  skill(1, "pdf", { current_version_id: VERSION_ID }),
                ]),
                receipt_id: RECEIPT_ID,
                check: null,
              }),
            );
        }),
    });
    const user = await setupUser();
    const pdf = () => screen.getByRole("switch", { name: "pdf" });
    await user.click(await toggle("pdf"));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "끄기",
      }),
    );
    await waitFor(() => expect(held.answer === undefined).toBe(false));
    generation = BACK;
    void services.queryClient.invalidateQueries({ queryKey: [] });
    // Behind the dialog still open, the switch is let go.
    await waitFor(() =>
      expect(
        heldBy(screen.getByRole("switch", { name: "pdf", hidden: true })),
      ).toBe(false),
    );
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "취소" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await user.click(pdf());
    expect(await screen.findByRole("dialog")).toBeDefined();
    held.answer?.();
    await landed();
    await landed();
    expect(screen.queryByRole("dialog")).not.toBeNull();
  });

  test.each([
    [
      "답",
      () =>
        json(200, {
          ...detail(ANTHROPIC, {
            generation: skillRepositoryGenerationSchema.parse(4),
            ref: "v2",
          }),
          receipt_id: RECEIPT_ID,
          check: "checked",
        }),
      "따라가는 ref를 바꿨습니다: v2",
    ],
    [
      "거절",
      () =>
        apiError(400, "BAD_REQUEST", "No commit", false, {
          reason_code: "ref_not_found",
        }),
      "저장소에서 그 ref를 찾지 못했습니다.",
    ],
    // Refused at the generation the restore left: said on the page, which
    // that read is about, but not by closing the dialog opened since.
    [
      "412 거절",
      () =>
        apiError(412, "VERSION_MISMATCH", "Changed", false, {
          reason_code: "repository_changed",
          current_generation: BACK,
        }),
      null,
    ],
  ] as const)(
    "제거 전에 보낸 ref 바꾸기의 늦은 %s은, 되살아난 저장소에서 다시 연 대화상자를 닫거나 그 안에서 말하지 않는다",
    async (_, answer, text) => {
      let generation = GENERATION;
      const held: { answer?: () => void } = {};
      const { services } = renderAt(PAGE, {
        ...asOwner,
        [`GET ${ONE}`]: () => json(200, detail(ANTHROPIC, { generation })),
        // Sent before the removal, answered after the restore.
        [`PUT ${ONE}/ref`]: () =>
          new Promise<Response>((resolve) => {
            held.answer = () => resolve(answer());
          }),
      });
      const user = await setupUser();
      await user.click(
        await screen.findByRole("button", { name: "ref 바꾸기" }),
      );
      const first = await screen.findByRole("dialog", { name: "ref 바꾸기" });
      const input = within(first).getByLabelText("ref") as HTMLInputElement;
      await user.clear(input);
      await user.type(input, "v2");
      await user.click(within(first).getByRole("button", { name: "바꾸기" }));
      await waitFor(() => expect(held.answer === undefined).toBe(false));
      generation = BACK;
      void services.queryClient.invalidateQueries({ queryKey: [] });
      await waitFor(() =>
        expect(
          within(first)
            .getByRole("button", { name: "취소" })
            .hasAttribute("disabled"),
        ).toBe(false),
      );
      await user.click(within(first).getByRole("button", { name: "취소" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await user.click(screen.getByRole("button", { name: "ref 바꾸기" }));
      expect(
        await screen.findByRole("dialog", { name: "ref 바꾸기" }),
      ).toBeDefined();
      held.answer?.();
      await landed();
      await landed();
      expect(
        screen.queryByRole("dialog", { name: "ref 바꾸기" }),
      ).not.toBeNull();
      if (text !== null) expect(said(text)).toBe(false);
    },
  );

  test("제거 전에 보낸 켜기의 늦은 답은, 되살아난 저장소에서 켠 결과를 덮지 않는다", async () => {
    let generation = GENERATION;
    const held: { answer?: () => void } = {};
    let flips = 0;
    const { services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () =>
        json(200, detail([skill(1, "pdf")], { generation })),
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () => {
        flips++;
        const answer = (at: typeof GENERATION) =>
          json(200, {
            ...detail([on(1, "pdf")], { generation: at }),
            receipt_id: RECEIPT_ID,
            check: "checked",
          });
        if (flips > 1) return answer(BACK);
        return new Promise<Response>((resolve) => {
          held.answer = () => resolve(answer(GENERATION));
        });
      },
    });
    const pdf = () => screen.getByRole("switch", { name: "pdf" });
    const user = await setupUser();
    await user.click(await toggle("pdf"));
    await waitFor(() => expect(held.answer === undefined).toBe(false));
    generation = BACK;
    void services.queryClient.invalidateQueries({ queryKey: [] });
    await waitFor(() => expect(heldBy(pdf())).toBe(false));
    await user.click(pdf());
    expect(await screen.findByText(ON)).toBeDefined();
    held.answer?.();
    await landed();
    await landed();
    expect(said(ON)).toBe(true);
  });

  test("제거 전에 보낸 지금 확인의 늦은 답은, 되살아난 저장소에서 보낸 확인의 기다림을 끝내지 않는다", async () => {
    let generation = GENERATION;
    let reads = 0;
    let checks = 0;
    const held: { answer?: () => void } = {};
    const checkNow = () =>
      screen.queryByRole("button", { name: /^(지금 확인|확인하는 중…)$/ });
    await polling(async (settle) => {
      const { services } = renderAt(PAGE, {
        ...asOwner,
        [`GET ${ONE}`]: () => {
          reads++;
          return json(200, detail(ANTHROPIC, { generation }));
        },
        [`POST ${ONE}/check`]: () => {
          checks++;
          if (checks > 1)
            return json(200, {
              ...detail(ANTHROPIC, { generation: BACK }),
              outcome: "queued",
            });
          return new Promise<Response>((resolve) => {
            held.answer = () =>
              resolve(json(200, { ...detail(ANTHROPIC), outcome: "queued" }));
          });
        },
      });
      await settle(() => checkNow() !== null);
      fireEvent.click(checkNow() as HTMLElement);
      await settle(() => held.answer !== undefined && heldBy(checkNow()));
      generation = BACK;
      void services.queryClient.invalidateQueries({ queryKey: [] });
      await settle(
        () => checkNow()?.textContent === "지금 확인" && !heldBy(checkNow()),
      );
      fireEvent.click(checkNow() as HTMLElement);
      await settle(() => said(QUEUED));
      expect(said(QUEUED)).toBe(true);
      held.answer?.();
      await settle(() => false, STEP_MS, 24);
      // The restored repository's check is still waited on.
      const after = reads;
      await clockTo(settle, Date.now() + 3 * POLL_MS, () => true);
      expect(reads).toBeGreaterThan(after);
    });
  });

  test("끄기 확인창에서 보낸 끄기가 나가 있는 동안 세대가 올라도, 그 확인창은 다시 보내지 않는다", async () => {
    let generation = GENERATION;
    const held: (() => void)[] = [];
    const { services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail([on(1, "pdf")], { generation })),
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () =>
        new Promise<Response>((resolve) => {
          held.push(() =>
            resolve(
              json(200, {
                ...detail([
                  skill(1, "pdf", { current_version_id: VERSION_ID }),
                ]),
                receipt_id: RECEIPT_ID,
                check: null,
              }),
            ),
          );
        }),
    });
    const user = await setupUser();
    await user.click(await toggle("pdf"));
    const dialog = await screen.findByRole("dialog");
    const confirm = () =>
      within(dialog).getByRole("button", { name: "끄기" }) as HTMLButtonElement;
    await user.click(confirm());
    await waitFor(() => expect(held.length).toBe(1));
    // Another manager points it at another ref meanwhile.
    generation = skillRepositoryGenerationSchema.parse(4);
    void services.queryClient.invalidateQueries({ queryKey: [] });
    await waitFor(() =>
      expect(
        heldBy(screen.getByRole("switch", { name: "pdf", hidden: true })),
      ).toBe(false),
    );
    expect(confirm().disabled).toBe(true);
    await user.click(confirm());
    await landed();
    expect(held.length).toBe(1);
    held[0]?.();
    await landed();
  });

  test("제거 전에 보낸 지금 확인의 늦은 답이 세대를 보이지 않아도, 되살아난 저장소에서 보낸 확인이 말한 것을 덮지 않는다", async () => {
    let generation = GENERATION;
    const held: { answer?: () => void } = {};
    let checks = 0;
    const { services } = renderAt(
      PAGE,
      {
        ...asOwner,
        [`GET ${ONE}`]: () => json(200, detail(ANTHROPIC, { generation })),
        [`POST ${ONE}/check`]: () => {
          checks++;
          if (checks > 1)
            return json(200, {
              ...detail(ANTHROPIC, { generation: BACK }),
              outcome: "queued",
            });
          // From a host before generations, saying something else.
          const answer = { ...detail(ANTHROPIC), outcome: "lease_lost" };
          delete (answer.repository as { generation?: unknown }).generation;
          return new Promise<Response>((resolve) => {
            held.answer = () => resolve(json(200, answer));
          });
        },
      },
      "ko",
      // As production takes it: an answer without one is warned of, not
      // refused.
      "warn",
    );
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "지금 확인" }));
    await waitFor(() => expect(held.answer === undefined).toBe(false));
    generation = BACK;
    void services.queryClient.invalidateQueries({ queryKey: [] });
    await user.click(await screen.findByRole("button", { name: "지금 확인" }));
    expect(await screen.findByText(QUEUED)).toBeDefined();
    held.answer?.();
    await landed();
    await landed();
    expect(said(QUEUED)).toBe(true);
  });

  test("제거 전에 보낸 지금 확인이 제거로 거절된 답은, 되살아난 저장소에서 보낸 확인이 말한 것을 지우지 않는다", async () => {
    let generation = GENERATION;
    const held: { answer?: () => void } = {};
    let checks = 0;
    const { services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail(ANTHROPIC, { generation })),
      [`POST ${ONE}/check`]: () => {
        checks++;
        if (checks > 1)
          return json(200, {
            ...detail(ANTHROPIC, { generation: BACK }),
            outcome: "queued",
          });
        return new Promise<Response>((resolve) => {
          held.answer = () =>
            resolve(
              apiError(400, "BAD_REQUEST", "removed", false, {
                reason_code: "repository_removed",
              }),
            );
        });
      },
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "지금 확인" }));
    await waitFor(() => expect(held.answer === undefined).toBe(false));
    generation = BACK;
    void services.queryClient.invalidateQueries({ queryKey: [] });
    await user.click(await screen.findByRole("button", { name: "지금 확인" }));
    expect(await screen.findByText(QUEUED)).toBeDefined();
    held.answer?.();
    await landed();
    await landed();
    expect(said(QUEUED)).toBe(true);
  });

  test("제거로 거절된 스위치는, 그 답보다 먼저 ref 변경과 제거로 오른 세대를 읽은 화면에서도 그 이유를 말한다", async () => {
    let removed = false;
    const held: { answer?: () => void } = {};
    const { services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () =>
        json(
          200,
          removed
            ? detail([skill(1, "pdf")], {
                state: "removed",
                removed_by: USER_ID,
                removed_at: AT,
                generation: BACK,
              })
            : detail([skill(1, "pdf")]),
        ),
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () =>
        new Promise<Response>((resolve) => {
          held.answer = () =>
            resolve(
              apiError(400, "BAD_REQUEST", "removed", false, {
                reason_code: "repository_removed",
              }),
            );
        }),
    });
    const user = await setupUser();
    await user.click(await toggle("pdf"));
    await waitFor(() => expect(held.answer === undefined).toBe(false));
    // Pointed elsewhere (4) and removed (5) elsewhere; this page reads it
    // before the answer lands.
    removed = true;
    void services.queryClient.invalidateQueries({ queryKey: [] });
    expect(await screen.findByText("제거됨")).toBeDefined();
    held.answer?.();
    expect(
      await screen.findByText(
        "제거된 저장소입니다. 같은 GitHub 저장소를 다시 추가하면 되살아납니다.",
      ),
    ).toBeDefined();
  });

  test("세대를 보이지 않는 저장소에서도 끄기 확인창은 처음부터 보낼 수 있다", async () => {
    const legacy = <T extends { repository: object }>(answer: T) => {
      delete (answer.repository as { generation?: unknown }).generation;
      return answer;
    };
    const { api } = renderAt(
      PAGE,
      {
        ...asOwner,
        [`GET ${ONE}`]: () => json(200, legacy(detail([on(1, "pdf")]))),
        [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () =>
          json(
            200,
            legacy({
              ...detail([skill(1, "pdf", { current_version_id: VERSION_ID })]),
              receipt_id: RECEIPT_ID,
              check: null,
            }),
          ),
      },
      "ko",
      "warn",
    );
    const user = await setupUser();
    await user.click(await toggle("pdf"));
    const confirm = within(await screen.findByRole("dialog")).getByRole(
      "button",
      { name: "끄기" },
    ) as HTMLButtonElement;
    expect(confirm.disabled).toBe(false);
    await user.click(confirm);
    expect(await screen.findByText(OFF)).toBeDefined();
    expect(sentGenerations(api.calls)).toEqual([null]);
  });

  test("제거로 거절됐다고 말한 뒤 저장소가 되살아나면, 되살아난 저장소에서 보낸 확인이 말한 것은 보인다", async () => {
    let generation = GENERATION;
    let removed = false;
    let checks = 0;
    let holdLibrary = false;
    const library: (() => void)[] = [];
    const { services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () =>
        json(
          200,
          removed
            ? detail(ANTHROPIC, {
                state: "removed",
                removed_by: USER_ID,
                removed_at: AT,
                generation: skillRepositoryGenerationSchema.parse(4),
              })
            : detail(ANTHROPIC, { generation }),
        ),
      // The refused call's reads are still out when the restored page checks.
      "GET /v1/workspace/skills": () =>
        holdLibrary
          ? new Promise<Response>((resolve) => {
              library.push(() => resolve(json(200, { items: [] })));
            })
          : json(200, { items: [] }),
      [`POST ${ONE}/check`]: () => {
        checks++;
        if (checks > 1)
          return json(200, {
            ...detail(ANTHROPIC, { generation: BACK }),
            outcome: "queued",
          });
        removed = true;
        holdLibrary = true;
        return apiError(400, "BAD_REQUEST", "removed", false, {
          reason_code: "repository_removed",
        });
      },
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "지금 확인" }));
    expect(
      await screen.findByText(
        "제거된 저장소입니다. 같은 GitHub 저장소를 다시 추가하면 되살아납니다.",
      ),
    ).toBeDefined();
    // Registered again elsewhere; this page reads it back.
    removed = false;
    generation = BACK;
    void services.queryClient.invalidateQueries({ queryKey: [] });
    await user.click(await screen.findByRole("button", { name: "지금 확인" }));
    expect(await screen.findByText(QUEUED)).toBeDefined();
    for (const answer of library.splice(0)) answer();
    await landed();
    expect(said(QUEUED)).toBe(true);
  });

  test("제거 전에 보낸 켜기가 세대 없이 제거됐다고 답해도, 되살아난 저장소에서 보낸 확인이 말한 것을 지우지 않는다", async () => {
    let generation = GENERATION;
    const held: { answer?: () => void } = {};
    const { services } = renderAt(
      PAGE,
      {
        ...asOwner,
        [`GET ${ONE}`]: () =>
          json(200, detail([skill(1, "pdf")], { generation })),
        [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () =>
          new Promise<Response>((resolve) => {
            // From a host before generations, read after the removal.
            const answer = {
              ...detail([on(1, "pdf")], {
                state: "removed",
                removed_by: USER_ID,
                removed_at: AT,
              }),
              receipt_id: RECEIPT_ID,
              check: "checked",
            };
            delete (answer.repository as { generation?: unknown }).generation;
            held.answer = () => resolve(json(200, answer));
          }),
        [`POST ${ONE}/check`]: () =>
          json(200, {
            ...detail([skill(1, "pdf")], { generation: BACK }),
            outcome: "queued",
          }),
      },
      "ko",
      "warn",
    );
    const user = await setupUser();
    await user.click(await toggle("pdf"));
    await waitFor(() => expect(held.answer === undefined).toBe(false));
    generation = BACK;
    void services.queryClient.invalidateQueries({ queryKey: [] });
    await user.click(await screen.findByRole("button", { name: "지금 확인" }));
    expect(await screen.findByText(QUEUED)).toBeDefined();
    held.answer?.();
    await landed();
    await landed();
    expect(said(QUEUED)).toBe(true);
  });

  test("이 화면이 제거한 뒤 다른 곳에서 되살아나면, 되살아난 저장소에서 보낸 확인이 말한 것은 보인다", async () => {
    let state: SkillRepositoryView["state"] = "active";
    let generation = GENERATION;
    let holdLibrary = false;
    const library: (() => void)[] = [];
    const current = () =>
      detail(
        ANTHROPIC,
        state === "removed"
          ? { state, removed_by: USER_ID, removed_at: AT, generation }
          : { generation },
      );
    const { services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, current()),
      // The removal's reads are still out when the restored page checks.
      "GET /v1/workspace/skills": () =>
        holdLibrary
          ? new Promise<Response>((resolve) => {
              library.push(() => resolve(json(200, { items: [] })));
            })
          : json(200, { items: [] }),
      [`DELETE ${ONE}`]: () => {
        state = "removed";
        generation = skillRepositoryGenerationSchema.parse(4);
        holdLibrary = true;
        return json(200, {
          repository: current().repository,
          receipt_id: RECEIPT_ID,
        });
      },
      [`POST ${ONE}/check`]: () =>
        json(200, {
          ...detail(ANTHROPIC, { generation: BACK }),
          outcome: "queued",
        }),
    });
    const user = await setupUser();
    const zone = (
      await screen.findByRole("heading", { name: "위험 구역" })
    ).closest("section") as HTMLElement;
    await user.click(within(zone).getByRole("button", { name: "저장소 제거" }));
    const dialog = await screen.findByRole("dialog", { name: "저장소 제거" });
    await user.click(within(dialog).getByRole("button", { name: "제거" }));
    expect(await screen.findByText("제거됨")).toBeDefined();
    // Registered again elsewhere; this page reads it back.
    state = "active";
    generation = BACK;
    void services.queryClient.invalidateQueries({ queryKey: [] });
    await user.click(await screen.findByRole("button", { name: "지금 확인" }));
    expect(await screen.findByText(QUEUED)).toBeDefined();
    for (const answer of library.splice(0)) answer();
    await landed();
    expect(said(QUEUED)).toBe(true);
  });

  test("되살아난 뒤에야 읽은 제거 거절은 그 저장소에서 말하고, 그 뒤 세대가 오르면 지운다", async () => {
    const REFUSED =
      "제거된 저장소입니다. 같은 GitHub 저장소를 다시 추가하면 되살아납니다.";
    let generation = GENERATION;
    const { services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () =>
        json(200, detail([skill(1, "pdf")], { generation })),
      // Removed and registered again elsewhere before this page reads it.
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () => {
        generation = BACK;
        return apiError(400, "BAD_REQUEST", "removed", false, {
          reason_code: "repository_removed",
        });
      },
    });
    const user = await setupUser();
    await user.click(await toggle("pdf"));
    expect(await screen.findByText(REFUSED)).toBeDefined();
    // Pointed at another ref elsewhere.
    generation = skillRepositoryGenerationSchema.parse(6);
    void services.queryClient.invalidateQueries({ queryKey: [] });
    await waitFor(() => expect(said(REFUSED)).toBe(false));
  });

  test.each([
    ["답", true],
    ["세대 없는 답", false],
    ["거절", null],
  ] as const)(
    "이 화면의 제거 %s이 제거된 것과 되살아난 저장소를 읽은 뒤 오면, 되살아난 저장소에서 보낸 확인이 말한 것을 지우지 않는다",
    async (_, numbered) => {
      let state: SkillRepositoryView["state"] = "active";
      let generation = GENERATION;
      const held: { answer?: () => void } = {};
      const current = () =>
        detail(
          ANTHROPIC,
          state === "removed"
            ? { state, removed_by: USER_ID, removed_at: AT, generation }
            : { generation },
        );
      const { services } = renderAt(
        PAGE,
        {
          ...asOwner,
          [`GET ${ONE}`]: () => json(200, current()),
          [`DELETE ${ONE}`]: () => {
            state = "removed";
            generation = skillRepositoryGenerationSchema.parse(4);
            const repository = current().repository;
            if (numbered === false)
              delete (repository as { generation?: unknown }).generation;
            return new Promise<Response>((resolve) => {
              held.answer = () =>
                resolve(
                  numbered === null
                    ? apiError(
                        503,
                        "BACKEND_UNAVAILABLE",
                        "Ran out of time",
                        true,
                      )
                    : json(200, { repository, receipt_id: RECEIPT_ID }),
                );
            });
          },
          [`POST ${ONE}/check`]: () =>
            json(200, {
              ...detail(ANTHROPIC, { generation: BACK }),
              outcome: "queued",
            }),
        },
        "ko",
        // As production takes it: an answer without one is warned of, not
        // refused.
        "warn",
      );
      const user = await setupUser();
      const zone = (
        await screen.findByRole("heading", { name: "위험 구역" })
      ).closest("section") as HTMLElement;
      await user.click(
        within(zone).getByRole("button", { name: "저장소 제거" }),
      );
      const dialog = await screen.findByRole("dialog", { name: "저장소 제거" });
      await user.click(within(dialog).getByRole("button", { name: "제거" }));
      await waitFor(() => expect(held.answer === undefined).toBe(false));
      // This page reads it removed, and its removal goes from the page.
      void services.queryClient.invalidateQueries({ queryKey: [] });
      await waitFor(() =>
        expect(screen.queryByRole("heading", { name: "위험 구역" })).toBeNull(),
      );
      // Registered again elsewhere; this page reads it back.
      state = "active";
      generation = BACK;
      void services.queryClient.invalidateQueries({ queryKey: [] });
      await user.click(
        await screen.findByRole("button", { name: "지금 확인" }),
      );
      expect(await screen.findByText(QUEUED)).toBeDefined();
      held.answer?.();
      await landed();
      await landed();
      expect(said(QUEUED)).toBe(true);
    },
  );

  test("세대를 보이지 않는 응답으로 되살아남을 읽은 제거 거절도, 이미 읽은 세대까지만 말한다", async () => {
    const REFUSED =
      "제거된 저장소입니다. 같은 GitHub 저장소를 다시 추가하면 되살아납니다.";
    let generation: typeof GENERATION | undefined = GENERATION;
    let reads = 0;
    let holdLibrary = false;
    const library: (() => void)[] = [];
    const { services } = renderAt(
      PAGE,
      {
        ...asOwner,
        [`GET ${ONE}`]: () => {
          reads++;
          const read = detail([skill(1, "pdf")], {
            generation: generation ?? GENERATION,
          });
          if (generation === undefined)
            delete (read.repository as { generation?: unknown }).generation;
          return json(200, read);
        },
        // The refused call's reads are still out meanwhile.
        "GET /v1/workspace/skills": () =>
          holdLibrary
            ? new Promise<Response>((resolve) => {
                library.push(() => resolve(json(200, { items: [] })));
              })
            : json(200, { items: [] }),
        [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () => {
          holdLibrary = true;
          return apiError(400, "BAD_REQUEST", "removed", false, {
            reason_code: "repository_removed",
          });
        },
      },
      "ko",
      "warn",
    );
    const user = await setupUser();
    await user.click(await toggle("pdf"));
    await waitFor(() => expect(library.length).toBeGreaterThan(0));
    // Removed and registered again elsewhere: read back at 5.
    generation = BACK;
    let before = reads;
    // The page alone: the refused call's own reads stay out.
    void services.queryClient.invalidateQueries({
      queryKey: [],
      predicate: (query) =>
        JSON.stringify(query.queryKey).includes(REPOSITORY_ID),
    });
    await waitFor(() => expect(reads).toBeGreaterThan(before));
    await landed();
    // Then a host from before generations answers.
    generation = undefined;
    before = reads;
    // The page alone: the refused call's own reads stay out.
    void services.queryClient.invalidateQueries({
      queryKey: [],
      predicate: (query) =>
        JSON.stringify(query.queryKey).includes(REPOSITORY_ID),
    });
    await waitFor(() => expect(reads).toBeGreaterThan(before));
    await landed();
    holdLibrary = false;
    for (const answer of library.splice(0)) answer();
    expect(await screen.findByText(REFUSED)).toBeDefined();
    // Pointed at another ref elsewhere.
    generation = skillRepositoryGenerationSchema.parse(6);
    void services.queryClient.invalidateQueries({ queryKey: [] });
    await waitFor(() => expect(said(REFUSED)).toBe(false));
  });

  test("되살아난 저장소를 읽은 뒤 세대를 보이지 않는 응답을 읽어도, 지운 결과는 돌아오지 않는다", async () => {
    let generation: typeof GENERATION | undefined = GENERATION;
    let reads = 0;
    const { services } = renderAt(
      PAGE,
      {
        ...asOwner,
        [`GET ${ONE}`]: () => {
          reads++;
          const read = detail([on(1, "pdf")], {
            generation: generation ?? GENERATION,
          });
          if (generation === undefined)
            delete (read.repository as { generation?: unknown }).generation;
          return json(200, read);
        },
        [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () =>
          json(200, {
            ...detail([skill(1, "pdf", { current_version_id: VERSION_ID })]),
            receipt_id: RECEIPT_ID,
            check: null,
          }),
      },
      "ko",
      // As production takes it: an answer without one is warned of, not
      // refused.
      "warn",
    );
    const user = await setupUser();
    await user.click(await toggle("pdf"));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "끄기",
      }),
    );
    expect(await screen.findByText(OFF)).toBeDefined();
    generation = BACK;
    void services.queryClient.invalidateQueries({ queryKey: [] });
    await waitFor(() => expect(said(OFF)).toBe(false));
    // A replica from before generations answers the next read.
    generation = undefined;
    const before = reads;
    void services.queryClient.invalidateQueries({ queryKey: [] });
    await waitFor(() => expect(reads).toBeGreaterThan(before));
    await landed();
    await landed();
    expect(said(OFF)).toBe(false);
  });
});

describe("한 곳에서 정한 이름과 남는 초점", () => {
  const CHANGED =
    "그사이 저장소가 바뀌었습니다(제거, 되살리기, ref 변경). 화면을 다시 읽은 뒤 다시 시도합니다.";
  const UNANSWERED =
    "요청이 끝까지 처리됐는지 알 수 없습니다. 적용됐을 수 있으니, 화면에 보이는 상태를 확인한 뒤 필요하면 다시 시도합니다.";
  const mismatch = () =>
    apiError(412, "VERSION_MISMATCH", "Changed", false, {
      reason_code: "repository_changed",
      current_generation: GENERATION,
    });
  const mismatch4 = () =>
    apiError(412, "VERSION_MISMATCH", "Changed", false, {
      reason_code: "repository_changed",
      current_generation: 4,
    });
  const offAnswer = (skills: SkillRepositorySkillView[]) =>
    json(200, { ...detail(skills), receipt_id: RECEIPT_ID, check: null });

  test("라이브러리를 읽지 못하면, 이름이 바뀐 디렉터리의 알림·대화상자·결과는 새 이름 대신 디렉터리로 부른다", async () => {
    const unread = "skills/pdf 디렉터리(등록 이름 확인 전)";
    let skills: SkillRepositorySkillView[] = [
      { ...noticed(1, "pdf"), name: "docx" },
    ];
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail(skills)),
      "GET /v1/workspace/skills": () =>
        apiError(403, "FORBIDDEN", "Not for this test"),
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () => {
        skills = [
          {
            ...skill(1, "docx"),
            path: "skills/pdf",
            current_version_id: VERSION_ID,
          },
        ];
        return offAnswer(skills);
      },
    });
    expect(
      await screen.findByRole("button", { name: `${unread} 알림 확인함` }),
    ).toBeDefined();
    const user = await setupUser();
    await user.click(await toggle("docx"));
    const open = await screen.findByRole("dialog", { name: "스킬 끄기" });
    expect(open.textContent?.includes(unread)).toBe(true);
    expect(open.textContent?.includes("docx")).toBe(false);
    await user.click(within(open).getByRole("button", { name: "끄기" }));
    expect(
      await screen.findByText(
        `${unread} 스킬을 껐습니다. 새 세션은 이 스킬 없이 시작합니다.`,
      ),
    ).toBeDefined();
  });

  test("이 화면의 제거가 답 없이 실패하고 다시 읽기가 제거를 보면, 제거된 화면에도 그 실패를 보인다", async () => {
    let state: SkillRepositoryView["state"] = "active";
    const { api } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () =>
        json(
          200,
          detail(
            ANTHROPIC,
            state === "removed"
              ? { state, removed_by: USER_ID, removed_at: AT }
              : {},
          ),
        ),
      // It landed; its answer did not.
      [`DELETE ${ONE}`]: () => {
        state = "removed";
        throw new TypeError("fetch failed");
      },
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "저장소 제거" }),
    );
    await user.click(
      within(await dialog()).getByRole("button", { name: "제거" }),
    );
    await waitFor(() =>
      expect(api.calls.some((call) => call.method === "DELETE")).toBe(true),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "저장소 제거" }) === null,
      ).toBe(true),
    );
    expect(await screen.findByText(UNANSWERED)).toBeDefined();
  });

  test("끄기를 확인한 뒤 그 버전이 거절되어 라이브러리에서 빠져도, 결과는 대화상자의 이름으로 부른다", async () => {
    let skills: SkillRepositorySkillView[] = [
      { ...on(1, "pdf"), name: "docx" },
    ];
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail(skills)),
      "GET /v1/workspace/skills": () =>
        json(200, {
          items: skills[0]?.current_version_id ? [librarySkill("pdf")] : [],
        }),
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () => {
        // Another manager rejected its last approved version meanwhile.
        skills = [{ ...skill(1, "docx"), path: "skills/pdf" }];
        return offAnswer(skills);
      },
    });
    const user = await setupUser();
    const row = await rowOf("docx");
    await waitFor(() =>
      expect(within(row).queryByRole("link") === null).toBe(false),
    );
    await user.click(await toggle("docx"));
    const open = await screen.findByRole("dialog", { name: "스킬 끄기" });
    expect(open.textContent?.includes("pdf")).toBe(true);
    await user.click(within(open).getByRole("button", { name: "끄기" }));
    expect(
      await screen.findByText(
        "pdf 스킬을 껐습니다. 새 세션은 이 스킬 없이 시작합니다.",
      ),
    ).toBeDefined();
  });

  test("포커스할 수 없는 곳을 눌러 스위치에서 초점을 뺀 뒤 그 스위치가 잠겨도, 초점을 스킬 섹션으로 옮기지 않는다", async () => {
    let skills = [skill(1, "pdf")];
    const held: { answer?: () => void } = {};
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail(skills)),
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () =>
        new Promise<Response>((resolve) => {
          held.answer = () => {
            // Another repository's skill took the name meanwhile.
            skills = [skill(1, "pdf", { status: "conflict" })];
            resolve(
              json(200, {
                ...detail(skills),
                receipt_id: RECEIPT_ID,
                check: "checked",
              }),
            );
          };
        }),
    });
    await screen.findByText("지정된 에이전트 0개 · 끝나지 않은 세션 0개");
    const user = await setupUser();
    (await toggle("pdf")).focus();
    await user.keyboard(" ");
    await waitFor(() => expect(held.answer === undefined).toBe(false));
    // As a click on what takes no focus: the switch blurs with nowhere to go.
    act(() => (document.activeElement as HTMLElement).blur());
    expect(document.activeElement === document.body).toBe(true);
    held.answer?.();
    await waitFor(async () =>
      expect((await toggle("pdf")).hasAttribute("disabled")).toBe(true),
    );
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    const section = screen
      .getByRole("heading", { name: "스킬" })
      .closest("section");
    expect(document.activeElement === section).toBe(false);
  });

  const five = () => [
    noticed(1, "pdf"),
    noticed(2, "docx"),
    noticed(3, "xlsx"),
    noticed(4, "pptx"),
    noticed(5, "csv"),
  ];
  const acknowledgedOf = (skills: SkillRepositorySkillView[], n: number) =>
    skills.map((s) => (s.id === skillId(n) ? acknowledged(s) : s));

  test("알림 목록이 거듭 바뀌어도, 초점이 있던 알림이 사라지면 바로 다음 알림으로 간다", async () => {
    // md has no notice yet; it gets one after the page first reads.
    let skills: SkillRepositorySkillView[] = five();
    skills.splice(3, 0, on(6, "md"));
    const { services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail(skills)),
    });
    (await screen.findByRole("button", { name: "xlsx 알림 확인함" })).focus();
    const readWithout = async (gone: string) => {
      void services.queryClient.invalidateQueries({ queryKey: [] });
      await waitFor(() =>
        expect(screen.queryByText(`${gone} v3 → v4 반영됨`) === null).toBe(
          true,
        ),
      );
    };
    // Another manager acknowledges one before it while md gets a notice
    // after it, then acknowledges the one in focus.
    skills = acknowledgedOf(skills, 1).map((s) =>
      s.id === skillId(6) ? noticed(6, "md") : s,
    );
    await readWithout("pdf");
    expect(screen.getByText("md v3 → v4 반영됨")).toBeDefined();
    skills = acknowledgedOf(skills, 3);
    await readWithout("xlsx");
    await waitFor(() =>
      expect(
        document.activeElement ===
          screen.getByRole("button", { name: "md 알림 확인함" }),
      ).toBe(true),
    );
  });

  test("확인함을 누른 사이 앞의 알림이 사라져도, 답 뒤 초점은 바로 다음 알림으로 간다", async () => {
    let skills: SkillRepositorySkillView[] = five();
    const held: { answer?: () => void } = {};
    const { services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail(skills)),
      [`POST ${ONE}/skills/${skillId(3)}/acknowledge`]: () =>
        new Promise<Response>((resolve) => {
          held.answer = () => {
            skills = acknowledgedOf(skills, 3);
            resolve(json(200, { ...detail(skills), receipt_id: RECEIPT_ID }));
          };
        }),
    });
    const user = await setupUser();
    (await screen.findByRole("button", { name: "xlsx 알림 확인함" })).focus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(held.answer === undefined).toBe(false));
    skills = acknowledgedOf(skills, 1);
    void services.queryClient.invalidateQueries({ queryKey: [] });
    await waitFor(() =>
      expect(screen.queryByText("pdf v3 → v4 반영됨") === null).toBe(true),
    );
    held.answer?.();
    expect(
      await screen.findByText("xlsx 스킬의 업데이트 알림을 확인했습니다."),
    ).toBeDefined();
    await waitFor(() =>
      expect(
        document.activeElement ===
          screen.getByRole("button", { name: "pptx 알림 확인함" }),
      ).toBe(true),
    );
  });

  test("알림이 있는 스킬을 끄면 그 알림은 업데이트 알림에서 사라진다", async () => {
    let skills: SkillRepositorySkillView[] = [
      noticed(1, "pdf"),
      noticed(2, "docx"),
    ];
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail(skills)),
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () => {
        // Off, its notice stays unacknowledged on the server.
        skills = [
          { ...noticed(1, "pdf"), status: "off", enabled: false },
          noticed(2, "docx"),
        ];
        return offAnswer(skills);
      },
    });
    expect(await screen.findByText("pdf v3 → v4 반영됨")).toBeDefined();
    const user = await setupUser();
    await user.click(await toggle("pdf"));
    await user.click(
      within(
        await screen.findByRole("dialog", { name: "스킬 끄기" }),
      ).getByRole("button", { name: "끄기" }),
    );
    await waitFor(() =>
      expect(screen.queryByText("pdf v3 → v4 반영됨") === null).toBe(true),
    );
    expect(screen.getByText("docx v3 → v4 반영됨")).toBeDefined();
  });

  test("ref 대화상자는 그사이 화면이 더 새 세대를 읽었어도, 제 요청의 답이 오면 닫힌다", async () => {
    let generation = GENERATION;
    let reads = 0;
    const held: { answer?: () => void } = {};
    const { services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => {
        reads += 1;
        return json(200, detail(ANTHROPIC, { generation }));
      },
      [`PUT ${ONE}/ref`]: () =>
        new Promise<Response>((resolve) => {
          held.answer = () =>
            resolve(
              json(200, {
                ...detail(ANTHROPIC, {
                  generation: skillRepositoryGenerationSchema.parse(4),
                  ref: "v2",
                }),
                receipt_id: RECEIPT_ID,
                check: "checked",
              }),
            );
        }),
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "ref 바꾸기" }));
    const open = await screen.findByRole("dialog", { name: "ref 바꾸기" });
    const input = within(open).getByLabelText("ref") as HTMLInputElement;
    await user.clear(input);
    await user.type(input, "v2");
    await user.click(within(open).getByRole("button", { name: "바꾸기" }));
    await waitFor(() => expect(held.answer === undefined).toBe(false));
    // Another change after this one: the page reads past the answer.
    generation = skillRepositoryGenerationSchema.parse(5);
    const before = reads;
    void services.queryClient.invalidateQueries({ queryKey: [] });
    await waitFor(() => expect(reads).toBeGreaterThan(before));
    await waitFor(() => expect(services.queryClient.isFetching()).toBe(0));
    held.answer?.();
    await waitFor(() =>
      expect(screen.queryByRole("dialog") === null).toBe(true),
    );
  });

  test("다른 변경을 읽은 뒤 온 ref의 답은 대화상자만 닫고, 끝난 다시 읽기를 새로 열지 않는다", async () => {
    await polling(async (settle) => {
      let generation = GENERATION;
      let checking = false;
      let reads = 0;
      const held: { answer?: () => void } = {};
      const { services } = renderAt(PAGE, {
        ...asOwner,
        [`GET ${ONE}`]: () => {
          reads += 1;
          return json(
            200,
            detail(
              [
                checking
                  ? skill(1, "pdf", { status: "checking", enabled: true })
                  : on(1, "pdf"),
              ],
              { generation },
            ),
          );
        },
        [`PUT ${ONE}/ref`]: () =>
          new Promise<Response>((resolve) => {
            held.answer = () =>
              resolve(
                json(200, {
                  ...detail([on(1, "pdf")], {
                    generation: skillRepositoryGenerationSchema.parse(4),
                    ref: "v2",
                  }),
                  receipt_id: RECEIPT_ID,
                  check: "checked",
                }),
              );
          }),
      });
      const opener = () => screen.queryByRole("button", { name: "ref 바꾸기" });
      const open = () => screen.queryByRole("dialog", { name: "ref 바꾸기" });
      await settle(() => opener() !== null);
      // The reading the page opened with is over.
      await settle(() => false, POLL_MS, Math.ceil(WINDOW_MS / POLL_MS) + 1);
      fireEvent.click(opener() as HTMLElement);
      await settle(() => open() !== null);
      fireEvent.change(within(open() as HTMLElement).getByLabelText("ref"), {
        target: { value: "v2" },
      });
      fireEvent.click(
        within(open() as HTMLElement).getByRole("button", { name: "바꾸기" }),
      );
      await settle(() => held.answer !== undefined);
      // Another manager's change is read first; a check of its runs.
      generation = skillRepositoryGenerationSchema.parse(5);
      checking = true;
      const before = reads;
      void services.queryClient.invalidateQueries({ queryKey: [] });
      await settle(
        () => reads > before && services.queryClient.isFetching() === 0,
      );
      held.answer?.();
      await settle(() => open() === null);
      expect(open() === null).toBe(true);
      await settle(() => services.queryClient.isFetching() === 0);
      const answered = reads;
      // Not this page's to wait on: it reads no more for the late answer.
      await settle(() => false, POLL_MS, 5);
      expect(reads).toBe(answered);
    });
  });

  test.each([
    ["초점이 없던", false],
    ["다른 단추에 초점이 있던", true],
  ] as const)(
    "누를 때 초점을 받지 않은 스위치도, %s 화면에서 끄기 대화상자가 세대로 거절되면 초점은 그 스위치로 돌아간다",
    async (_where, elsewhere) => {
      renderAt(PAGE, {
        ...asOwner,
        [`GET ${ONE}`]: () => json(200, detail([on(1, "pdf")])),
        [`PUT ${ONE}/skills/${skillId(1)}/switch`]: mismatch,
      });
      const pdf = await toggle("pdf");
      if (elsewhere) screen.getByRole("button", { name: "지금 확인" }).focus();
      // Safari's click, and a script's, do not focus what they press.
      fireEvent.click(pdf);
      const open = await screen.findByRole("dialog", { name: "스킬 끄기" });
      const user = await setupUser();
      await user.click(within(open).getByRole("button", { name: "끄기" }));
      expect(await screen.findByText(CHANGED)).toBeDefined();
      await waitFor(() =>
        expect(screen.queryByRole("dialog") === null).toBe(true),
      );
      await waitFor(async () =>
        expect(document.activeElement === (await toggle("pdf"))).toBe(true),
      );
    },
  );

  test("다른 관리자가 ref를 바꾼 뒤 이 화면의 제거가 적용되고, 화면이 제거를 먼저 읽은 다음에 연결 오류가 와도 그 실패를 보인다", async () => {
    let read: Partial<SkillRepositoryView> = {};
    const held: { fail?: () => void } = {};
    const { services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail(ANTHROPIC, read)),
      // Sent at 3; the ref moved to 4 meanwhile and the removal made 5.
      [`DELETE ${ONE}`]: () =>
        new Promise<Response>((_resolve, reject) => {
          read = {
            state: "removed",
            removed_by: USER_ID,
            removed_at: AT,
            generation: skillRepositoryGenerationSchema.parse(5),
          };
          held.fail = () => reject(new TypeError("fetch failed"));
        }),
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "저장소 제거" }),
    );
    await user.click(
      within(await dialog()).getByRole("button", { name: "제거" }),
    );
    await waitFor(() => expect(held.fail === undefined).toBe(false));
    // Another read shows it removed before the connection error lands.
    void services.queryClient.invalidateQueries({ queryKey: [] });
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "저장소 제거" }) === null,
      ).toBe(true),
    );
    held.fail?.();
    expect(await screen.findByText(UNANSWERED)).toBeDefined();
    // Registered again elsewhere: that removal is over.
    read = { generation: skillRepositoryGenerationSchema.parse(6) };
    void services.queryClient.invalidateQueries({ queryKey: [] });
    await waitFor(() =>
      expect(screen.queryByText(UNANSWERED) === null).toBe(true),
    );
  });

  test("세대로 거절된 스위치를 다시 읽은 뒤 켜면, 거절의 까닭은 지워지고 켠 결과만 보인다", async () => {
    let skills = [skill(1, "pdf")];
    let refused = false;
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail(skills)),
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () => {
        if (!refused) {
          refused = true;
          return mismatch();
        }
        skills = [on(1, "pdf")];
        return json(200, {
          ...detail(skills),
          receipt_id: RECEIPT_ID,
          check: "checked",
        });
      },
    });
    await screen.findByText("지정된 에이전트 0개 · 끝나지 않은 세션 0개");
    const user = await setupUser();
    await user.click(await toggle("pdf"));
    expect(await screen.findByText(CHANGED)).toBeDefined();
    await waitFor(async () =>
      expect((await toggle("pdf")).getAttribute("aria-disabled")).toBe(null),
    );
    await user.click(await toggle("pdf"));
    expect(
      await screen.findByText(
        "pdf 스킬을 켰습니다. 자동 검사를 통과해 에이전트 설정 화면에 보입니다.",
      ),
    ).toBeDefined();
    expect(screen.queryByText(CHANGED) === null).toBe(true);
  });

  test("스위치의 412가 그 뒤에 보낸 지금 확인의 결과보다 늦게 와도, 그 결과를 덮지 않는다", async () => {
    let generation = GENERATION;
    const held: { refuse?: () => void } = {};
    const { services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () =>
        json(200, detail([skill(1, "pdf")], { generation })),
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () =>
        new Promise<Response>((resolve) => {
          held.refuse = () => resolve(mismatch4());
        }),
      [`POST ${ONE}/check`]: () =>
        json(200, {
          ...detail([skill(1, "pdf")], { generation }),
          outcome: "checked",
        }),
    });
    await screen.findByText("지정된 에이전트 0개 · 끝나지 않은 세션 0개");
    const user = await setupUser();
    await user.click(await toggle("pdf"));
    await waitFor(() => expect(held.refuse === undefined).toBe(false));
    // The ref moved elsewhere; the page reads 4 and checks there.
    generation = skillRepositoryGenerationSchema.parse(4);
    void services.queryClient.invalidateQueries({ queryKey: [] });
    await waitFor(() => expect(services.queryClient.isFetching()).toBe(0));
    await user.click(screen.getByRole("button", { name: "지금 확인" }));
    expect(
      await screen.findByText("확인이 끝났습니다. 결과: 목록을 읽음"),
    ).toBeDefined();
    held.refuse?.();
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(
      screen.queryByText("확인이 끝났습니다. 결과: 목록을 읽음") === null,
    ).toBe(false);
    expect(screen.queryByText(CHANGED) === null).toBe(true);
  });

  test("지금 확인의 412도 다음 쓰기가 시작되면 지워진다", async () => {
    let skills = [skill(1, "pdf")];
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail(skills)),
      [`POST ${ONE}/check`]: mismatch,
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () => {
        skills = [on(1, "pdf")];
        return json(200, {
          ...detail(skills),
          receipt_id: RECEIPT_ID,
          check: "checked",
        });
      },
    });
    await screen.findByText("지정된 에이전트 0개 · 끝나지 않은 세션 0개");
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "지금 확인" }));
    expect(await screen.findByText(CHANGED)).toBeDefined();
    await user.click(await toggle("pdf"));
    expect(
      await screen.findByText(
        "pdf 스킬을 켰습니다. 자동 검사를 통과해 에이전트 설정 화면에 보입니다.",
      ),
    ).toBeDefined();
    expect(screen.queryByText(CHANGED) === null).toBe(true);
  });

  test("끄기 대화상자가 열린 사이 그 버전이 거절되면, 대화상자와 결과는 같은 이름으로 부른다", async () => {
    let skills: SkillRepositorySkillView[] = [
      { ...on(1, "pdf"), name: "docx" },
    ];
    const { services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail(skills)),
      "GET /v1/workspace/skills": () =>
        json(200, {
          items: skills[0]?.current_version_id ? [librarySkill("pdf")] : [],
        }),
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () => {
        skills = [{ ...skill(1, "docx"), path: "skills/pdf" }];
        return offAnswer(skills);
      },
    });
    const user = await setupUser();
    const row = await rowOf("docx");
    await waitFor(() =>
      expect(within(row).queryByRole("link") === null).toBe(false),
    );
    await user.click(await toggle("docx"));
    const open = await screen.findByRole("dialog", { name: "스킬 끄기" });
    expect(open.textContent?.includes("pdf")).toBe(true);
    // Another manager rejects its last approved version; the page reads the
    // repository again before the library.
    skills = [
      {
        ...skill(1, "docx"),
        path: "skills/pdf",
        status: "failed",
        enabled: true,
      },
    ];
    void services.queryClient.invalidateQueries({
      predicate: (query) =>
        JSON.stringify(query.queryKey).includes(REPOSITORY_ID),
    });
    await waitFor(() =>
      expect(within(open).queryByText("docx") === null).toBe(false),
    );
    await user.click(within(open).getByRole("button", { name: "끄기" }));
    expect(await screen.findByText(/^docx 스킬을 껐습니다/)).toBeDefined();
  });

  test("세대로 거절된 쓰기가 잇따라도 그 까닭은 화면 한 곳에만 보인다", async () => {
    const { api } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () =>
        json(200, detail([skill(1, "pdf"), noticed(2, "docx")])),
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: mismatch,
      [`POST ${ONE}/check`]: mismatch,
      [`POST ${ONE}/skills/${skillId(2)}/acknowledge`]: mismatch,
    });
    await screen.findByText("지정된 에이전트 0개 · 끝나지 않은 세션 0개");
    const user = await setupUser();
    await user.click(await toggle("pdf"));
    expect(await screen.findByText(CHANGED)).toBeDefined();
    await user.click(screen.getByRole("button", { name: "지금 확인" }));
    await waitFor(() => expect(writes(api.calls).length).toBe(2));
    await user.click(
      await screen.findByRole("button", { name: "docx 알림 확인함" }),
    );
    await waitFor(() => expect(writes(api.calls).length).toBe(3));
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(screen.getAllByText(CHANGED)).toHaveLength(1);
  });

  test("앞서 보낸 스위치의 412가 더 나중 세대로 늦게 오면, 뒤에 보낸 스위치의 412가 지나간 뒤에도 그 까닭이 남는다", async () => {
    let generation = GENERATION;
    const held: { refuse?: () => void } = {};
    const { services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () =>
        json(200, detail([skill(1, "pdf"), skill(2, "docx")], { generation })),
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () =>
        new Promise<Response>((resolve) => {
          held.refuse = () =>
            resolve(
              apiError(412, "VERSION_MISMATCH", "Changed", false, {
                reason_code: "repository_changed",
                current_generation: 5,
              }),
            );
        }),
      [`PUT ${ONE}/skills/${skillId(2)}/switch`]: mismatch4,
    });
    await screen.findByText("지정된 에이전트 0개 · 끝나지 않은 세션 0개");
    const user = await setupUser();
    await user.click(await toggle("pdf"));
    await waitFor(() => expect(held.refuse === undefined).toBe(false));
    // The ref moved elsewhere; the switch sent after it is refused at 4.
    generation = skillRepositoryGenerationSchema.parse(4);
    await user.click(await toggle("docx"));
    expect(await screen.findByText(CHANGED)).toBeDefined();
    await waitFor(() => expect(services.queryClient.isFetching()).toBe(0));
    // Moved again; the first switch is refused at 5 and the page reads 5.
    generation = skillRepositoryGenerationSchema.parse(5);
    held.refuse?.();
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    await waitFor(() => expect(services.queryClient.isFetching()).toBe(0));
    expect(screen.getAllByText(CHANGED)).toHaveLength(1);
  });

  test("켜는 대화상자가 열린 사이 SKILL.md 이름이 바뀌면, 대화상자도 결과도 누른 때의 이름으로 부른다", async () => {
    const path = skill(1, "pdf").path;
    let skills = [{ ...skill(1, "pdf"), current_version_id: VERSION_ID }];
    const { api, services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail(skills)),
      [`GET ${ONE}/usage`]: () =>
        json(200, {
          agents: 2,
          sessions: 0,
          skills: [{ skill_id: skillId(1), agents: 2, sessions: 0 }],
        }),
    });
    const user = await setupUser();
    await screen.findByText("지정된 에이전트 2개 · 끝나지 않은 세션 0개");
    await user.click(await toggle("pdf"));
    const open = await dialog();
    skills = [{ ...skill(1, "docx"), path, current_version_id: VERSION_ID }];
    void services.queryClient.invalidateQueries({ queryKey: [] });
    await waitFor(() =>
      expect(screen.queryAllByText("docx").length > 0).toBe(true),
    );
    expect(open.textContent?.includes("docx")).toBe(false);
    expect(open.textContent?.includes("pdf")).toBe(true);
    await user.click(within(open).getByRole("button", { name: "켜기" }));
    expect(
      await screen.findByText(
        "그사이 pdf 스킬이 바뀌어 스위치를 바꾸지 않았습니다. 지금의 행을 확인한 뒤 다시 고릅니다.",
      ),
    ).toBeDefined();
    expect(writes(api.calls)).toEqual([]);
  });

  test("끄는 대화상자가 열린 사이 SKILL.md 이름이 바뀌면, 보내지 않았다는 결과는 대화상자의 등록 이름으로 부른다", async () => {
    let skills: SkillRepositorySkillView[] = [
      { ...on(1, "pdf"), name: "docx" },
    ];
    const { api, services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail(skills)),
      "GET /v1/workspace/skills": () =>
        json(200, { items: [librarySkill("pdf")] }),
    });
    const user = await setupUser();
    const row = await rowOf("docx");
    await waitFor(() =>
      expect(within(row).queryByRole("link") === null).toBe(false),
    );
    await user.click(await toggle("docx"));
    const open = await screen.findByRole("dialog", { name: "스킬 끄기" });
    expect(open.textContent?.includes("pdf")).toBe(true);
    skills = [{ ...on(1, "pdf"), name: "docx2" }];
    void services.queryClient.invalidateQueries({ queryKey: [] });
    await waitFor(() =>
      expect(screen.queryAllByText(/docx2/).length > 0).toBe(true),
    );
    expect(open.textContent?.includes("pdf")).toBe(true);
    await user.click(within(open).getByRole("button", { name: "끄기" }));
    expect(
      await screen.findByText(
        "그사이 pdf 스킬이 바뀌어 스위치를 바꾸지 않았습니다. 지금의 행을 확인한 뒤 다시 고릅니다.",
      ),
    ).toBeDefined();
    expect(writes(api.calls)).toEqual([]);
  });

  test("세대를 보이지 않는 화면의 제거가 답 없이 실패해도, 그 전에 제거와 되살아남을 읽었으면 그 실패를 보이지 않는다", async () => {
    let read: Partial<SkillRepositoryView> = {};
    let reads = 0;
    const held: { fail?: () => void } = {};
    const { services } = renderAt(
      PAGE,
      {
        ...asOwner,
        [`GET ${ONE}`]: () => {
          reads++;
          const body = detail(ANTHROPIC, read);
          delete (body.repository as { generation?: unknown }).generation;
          return json(200, body);
        },
        [`DELETE ${ONE}`]: () =>
          new Promise<Response>((_resolve, reject) => {
            read = { state: "removed", removed_by: USER_ID, removed_at: AT };
            held.fail = () => reject(new TypeError("fetch failed"));
          }),
      },
      "ko",
      "warn",
    );
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "저장소 제거" }),
    );
    await user.click(
      within(await dialog()).getByRole("button", { name: "제거" }),
    );
    await waitFor(() => expect(held.fail === undefined).toBe(false));
    void services.queryClient.invalidateQueries({ queryKey: [] });
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "저장소 제거" }) === null,
      ).toBe(true),
    );
    // Registered again elsewhere before the connection error lands.
    read = {};
    const before = reads;
    void services.queryClient.invalidateQueries({ queryKey: [] });
    await waitFor(() => expect(reads).toBeGreaterThan(before));
    await waitFor(() => expect(services.queryClient.isFetching()).toBe(0));
    held.fail?.();
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(screen.queryByText(UNANSWERED) === null).toBe(true);
  });

  test("뒤에 보낸 스위치의 412가 더 이른 세대로 늦게 와도, 앞서 온 더 나중 세대의 412를 덮지 않는다", async () => {
    let generation = GENERATION;
    let holdReads = false;
    const reads: (() => void)[] = [];
    const held: { a?: () => void; b?: () => void } = {};
    const refusedAt = (at: number) =>
      apiError(412, "VERSION_MISMATCH", "Changed", false, {
        reason_code: "repository_changed",
        current_generation: at,
      });
    const { services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => {
        const answer = () =>
          json(
            200,
            detail([skill(1, "pdf"), skill(2, "docx")], { generation }),
          );
        if (!holdReads) return answer();
        return new Promise<Response>((resolve) => {
          reads.push(() => resolve(answer()));
        });
      },
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () =>
        new Promise<Response>((resolve) => {
          held.a = () => resolve(refusedAt(5));
        }),
      [`PUT ${ONE}/skills/${skillId(2)}/switch`]: () =>
        new Promise<Response>((resolve) => {
          held.b = () => resolve(refusedAt(4));
        }),
    });
    await screen.findByText("지정된 에이전트 0개 · 끝나지 않은 세션 0개");
    const user = await setupUser();
    await user.click(await toggle("pdf"));
    await user.click(await toggle("docx"));
    await waitFor(() => expect(held.b === undefined).toBe(false));
    // The first is refused at 5; the page's read of it is still out when
    // the second is refused at 4.
    holdReads = true;
    held.a?.();
    expect(await screen.findByText(CHANGED)).toBeDefined();
    held.b?.();
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    generation = skillRepositoryGenerationSchema.parse(5);
    holdReads = false;
    for (const read of reads.splice(0)) read();
    await waitFor(() => expect(services.queryClient.isFetching()).toBe(0));
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(screen.getAllByText(CHANGED)).toHaveLength(1);
  });

  test("끄는 대화상자가 열린 사이 그 버전이 거절되고 꺼지면, 보내지 않았다는 결과는 대화상자와 같은 이름으로 부른다", async () => {
    let skills: SkillRepositorySkillView[] = [
      { ...on(1, "pdf"), name: "docx" },
    ];
    const { api, services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail(skills)),
      "GET /v1/workspace/skills": () =>
        json(200, { items: [librarySkill("pdf")] }),
    });
    const user = await setupUser();
    const row = await rowOf("docx");
    await waitFor(() =>
      expect(within(row).queryByRole("link") === null).toBe(false),
    );
    await user.click(await toggle("docx"));
    const open = await screen.findByRole("dialog", { name: "스킬 끄기" });
    expect(open.textContent?.includes("pdf")).toBe(true);
    // Another manager rejects the version and switches the skill off; the
    // page reads the repository again before the library.
    skills = [{ ...skill(1, "docx"), path: "skills/pdf" }];
    void services.queryClient.invalidateQueries({
      predicate: (query) =>
        JSON.stringify(query.queryKey).includes(REPOSITORY_ID),
    });
    await waitFor(() =>
      expect(within(open).queryByText("docx") === null).toBe(false),
    );
    await user.click(within(open).getByRole("button", { name: "끄기" }));
    expect(
      await screen.findByText(
        "그사이 docx 스킬이 바뀌어 스위치를 바꾸지 않았습니다. 지금의 행을 확인한 뒤 다시 고릅니다.",
      ),
    ).toBeDefined();
    expect(writes(api.calls)).toEqual([]);
  });

  test("세대를 보이지 않는 화면에서 되살아난 뒤 다시 보낸 제거가 남아 있어도, 앞선 제거의 실패는 보이지 않는다", async () => {
    let read: Partial<SkillRepositoryView> = {};
    let reads = 0;
    let deletes = 0;
    const held: { fail?: () => void } = {};
    const { services } = renderAt(
      PAGE,
      {
        ...asOwner,
        [`GET ${ONE}`]: () => {
          reads++;
          const body = detail(ANTHROPIC, read);
          delete (body.repository as { generation?: unknown }).generation;
          return json(200, body);
        },
        [`DELETE ${ONE}`]: () => {
          deletes++;
          if (deletes > 1) return new Promise<Response>(() => {});
          return new Promise<Response>((_resolve, reject) => {
            read = { state: "removed", removed_by: USER_ID, removed_at: AT };
            held.fail = () => reject(new TypeError("fetch failed"));
          });
        },
      },
      "ko",
      "warn",
    );
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "저장소 제거" }),
    );
    await user.click(
      within(await dialog()).getByRole("button", { name: "제거" }),
    );
    await waitFor(() => expect(held.fail === undefined).toBe(false));
    void services.queryClient.invalidateQueries({ queryKey: [] });
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "저장소 제거" }) === null,
      ).toBe(true),
    );
    // Registered again elsewhere; this page removes it again.
    read = {};
    const before = reads;
    void services.queryClient.invalidateQueries({ queryKey: [] });
    await waitFor(() => expect(reads).toBeGreaterThan(before));
    await user.click(
      await screen.findByRole("button", { name: "저장소 제거" }),
    );
    await user.click(
      within(await dialog()).getByRole("button", { name: "제거" }),
    );
    await waitFor(() => expect(deletes).toBe(2));
    held.fail?.();
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(screen.queryByText(UNANSWERED) === null).toBe(true);
  });

  test("스위치가 412를 받은 뒤 같은 읽기에서 보낸 지금 확인이 이른 세대로 성공해도, 그 412의 까닭이 남는다", async () => {
    let generation = GENERATION;
    let holdReads = false;
    const reads: (() => void)[] = [];
    const held: { a?: () => void; b?: () => void } = {};
    const { services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => {
        const answer = () =>
          json(200, detail([skill(1, "pdf")], { generation }));
        if (!holdReads) return answer();
        return new Promise<Response>((resolve) => {
          reads.push(() => resolve(answer()));
        });
      },
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () =>
        new Promise<Response>((resolve) => {
          held.a = () => resolve(mismatch4());
        }),
      [`POST ${ONE}/check`]: () =>
        new Promise<Response>((resolve) => {
          held.b = () =>
            resolve(
              json(200, {
                ...detail([skill(1, "pdf")], { generation: GENERATION }),
                outcome: "checked",
              }),
            );
        }),
    });
    await screen.findByText("지정된 에이전트 0개 · 끝나지 않은 세션 0개");
    const user = await setupUser();
    await user.click(await toggle("pdf"));
    await user.click(screen.getByRole("button", { name: "지금 확인" }));
    await waitFor(() => expect(held.b === undefined).toBe(false));
    // The ref moved elsewhere: the switch is refused at 4 and the page's read
    // of it is still out when the check answers from 3.
    holdReads = true;
    held.a?.();
    expect(await screen.findByText(CHANGED)).toBeDefined();
    held.b?.();
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    generation = skillRepositoryGenerationSchema.parse(4);
    holdReads = false;
    for (const read of reads.splice(0)) read();
    await waitFor(() => expect(services.queryClient.isFetching()).toBe(0));
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(screen.getAllByText(CHANGED)).toHaveLength(1);
  });

  test("다시 읽은 뒤 같은 스위치를 다시 눌러 켰으면, 처음 누른 것의 늦은 412는 말하지 않는다", async () => {
    let generation = GENERATION;
    let skills = [skill(1, "pdf")];
    let switches = 0;
    const held: { refuse?: () => void } = {};
    const { services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail(skills, { generation })),
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () => {
        switches++;
        if (switches === 1)
          return new Promise<Response>((resolve) => {
            held.refuse = () => resolve(mismatch4());
          });
        skills = [on(1, "pdf")];
        return json(200, {
          ...detail(skills, { generation }),
          receipt_id: RECEIPT_ID,
          check: "checked",
        });
      },
    });
    await screen.findByText("지정된 에이전트 0개 · 끝나지 않은 세션 0개");
    const user = await setupUser();
    await user.click(await toggle("pdf"));
    await waitFor(() => expect(held.refuse === undefined).toBe(false));
    // The ref moved elsewhere; the page reads 4 and lets go of the switch.
    generation = skillRepositoryGenerationSchema.parse(4);
    void services.queryClient.invalidateQueries({ queryKey: [] });
    await waitFor(async () =>
      expect((await toggle("pdf")).getAttribute("aria-disabled")).toBe(null),
    );
    await user.click(await toggle("pdf"));
    const done =
      "pdf 스킬을 켰습니다. 자동 검사를 통과해 에이전트 설정 화면에 보입니다.";
    expect(await screen.findByText(done)).toBeDefined();
    held.refuse?.();
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(screen.queryByText(CHANGED) === null).toBe(true);
    expect(screen.queryByText(done) === null).toBe(false);
  });

  test("끄는 대화상자를 확인하기 전, 캐시에만 든 읽기에서 그 행이 꺼져 있어도 결과는 대화상자가 보인 이름으로 부른다", async () => {
    const skills: SkillRepositorySkillView[] = [
      { ...on(1, "pdf"), name: "docx" },
    ];
    const { api, services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail(skills)),
      "GET /v1/workspace/skills": () =>
        json(200, { items: [librarySkill("pdf")] }),
    });
    const user = await setupUser();
    const row = await rowOf("docx");
    await waitFor(() =>
      expect(within(row).queryByRole("link") === null).toBe(false),
    );
    await user.click(await toggle("docx"));
    const open = await screen.findByRole("dialog", { name: "스킬 끄기" });
    expect(open.textContent?.includes("pdf")).toBe(true);
    const confirm = within(open).getByRole("button", { name: "끄기" });
    const query = services.queryClient
      .getQueryCache()
      .findAll()
      .find((entry) => {
        const data = entry.state.data as { skills?: unknown } | undefined;
        return (
          entry.queryKey.includes("skill-repositories") &&
          !entry.queryKey.includes("usage") &&
          data?.skills !== undefined
        );
      });
    expect(query === undefined).toBe(false);
    // Withdrawn and switched off: in the cache, not yet rendered.
    services.queryClient.setQueryData(
      query?.queryKey ?? [],
      detail([{ ...skill(1, "docx"), path: "skills/pdf" }]),
    );
    fireEvent.click(confirm);
    expect(
      await screen.findByText(
        "그사이 pdf 스킬이 바뀌어 스위치를 바꾸지 않았습니다. 지금의 행을 확인한 뒤 다시 고릅니다.",
      ),
    ).toBeDefined();
    expect(writes(api.calls)).toEqual([]);
  });

  test("세대를 보이지 않는 화면에서 되살아난 뒤 다시 한 제거가 실패하면, 앞선 제거의 늦은 성공이 그 실패를 덮지 않는다", async () => {
    let read: Partial<SkillRepositoryView> = {};
    let reads = 0;
    let deletes = 0;
    const held: { done?: () => void } = {};
    const { services } = renderAt(
      PAGE,
      {
        ...asOwner,
        [`GET ${ONE}`]: () => {
          reads++;
          const body = detail(ANTHROPIC, read);
          delete (body.repository as { generation?: unknown }).generation;
          return json(200, body);
        },
        [`DELETE ${ONE}`]: () => {
          deletes++;
          if (deletes > 1) return Promise.reject(new TypeError("fetch failed"));
          read = { state: "removed", removed_by: USER_ID, removed_at: AT };
          const body = detail(ANTHROPIC, read);
          delete (body.repository as { generation?: unknown }).generation;
          return new Promise<Response>((resolve) => {
            held.done = () =>
              resolve(
                json(200, {
                  repository: body.repository,
                  receipt_id: RECEIPT_ID,
                }),
              );
          });
        },
      },
      "ko",
      "warn",
    );
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "저장소 제거" }),
    );
    await user.click(
      within(await dialog()).getByRole("button", { name: "제거" }),
    );
    await waitFor(() => expect(held.done === undefined).toBe(false));
    void services.queryClient.invalidateQueries({ queryKey: [] });
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "저장소 제거" }) === null,
      ).toBe(true),
    );
    // Registered again elsewhere; this page removes it again and that fails.
    read = {};
    const before = reads;
    void services.queryClient.invalidateQueries({ queryKey: [] });
    await waitFor(() => expect(reads).toBeGreaterThan(before));
    await user.click(
      await screen.findByRole("button", { name: "저장소 제거" }),
    );
    await user.click(
      within(await dialog()).getByRole("button", { name: "제거" }),
    );
    expect(await screen.findByText(UNANSWERED)).toBeDefined();
    held.done?.();
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    await waitFor(() => expect(services.queryClient.isFetching()).toBe(0));
    expect(screen.queryByText(UNANSWERED) === null).toBe(false);
  });

  test("뒤에 보낸 지금 확인이 바뀐 뒤의 목록으로 답해도, 그 답이 말할 수 없는 세대의 스위치 412는 숨기지 않는다", async () => {
    let generation = GENERATION;
    const held: { a?: () => void; b?: () => void } = {};
    const { services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () =>
        json(200, detail([skill(1, "pdf")], { generation })),
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () =>
        new Promise<Response>((resolve) => {
          held.a = () => resolve(mismatch4());
        }),
      [`POST ${ONE}/check`]: () =>
        new Promise<Response>((resolve) => {
          held.b = () =>
            resolve(
              json(200, {
                ...detail([skill(1, "pdf")], { generation }),
                outcome: "checked",
              }),
            );
        }),
    });
    await screen.findByText("지정된 에이전트 0개 · 끝나지 않은 세션 0개");
    const user = await setupUser();
    await user.click(await toggle("pdf"));
    await user.click(screen.getByRole("button", { name: "지금 확인" }));
    await waitFor(() => expect(held.b === undefined).toBe(false));
    // The ref moved elsewhere; the page reads 4, then the check answers
    // from a list read after the move.
    generation = skillRepositoryGenerationSchema.parse(4);
    void services.queryClient.invalidateQueries({ queryKey: [] });
    await waitFor(() => expect(services.queryClient.isFetching()).toBe(0));
    held.b?.();
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    held.a?.();
    expect(await screen.findByText(CHANGED)).toBeDefined();
    await waitFor(() => expect(services.queryClient.isFetching()).toBe(0));
    expect(screen.getAllByText(CHANGED)).toHaveLength(1);
  });

  test("다시 누른 스위치가 아직 답하지 않았을 때 처음 것의 412가 보여도, 다시 누른 것이 켜지면 그 412는 거둔다", async () => {
    let generation = GENERATION;
    let skills = [skill(1, "pdf")];
    let switches = 0;
    const held: { refuse?: () => void; turn?: () => void } = {};
    const { services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail(skills, { generation })),
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () => {
        switches++;
        if (switches === 1)
          return new Promise<Response>((resolve) => {
            held.refuse = () => resolve(mismatch4());
          });
        return new Promise<Response>((resolve) => {
          held.turn = () => {
            skills = [on(1, "pdf")];
            resolve(
              json(200, {
                ...detail(skills, { generation }),
                receipt_id: RECEIPT_ID,
                check: "checked",
              }),
            );
          };
        });
      },
    });
    await screen.findByText("지정된 에이전트 0개 · 끝나지 않은 세션 0개");
    const user = await setupUser();
    await user.click(await toggle("pdf"));
    await waitFor(() => expect(held.refuse === undefined).toBe(false));
    generation = skillRepositoryGenerationSchema.parse(4);
    void services.queryClient.invalidateQueries({ queryKey: [] });
    await waitFor(async () =>
      expect((await toggle("pdf")).getAttribute("aria-disabled")).toBe(null),
    );
    await user.click(await toggle("pdf"));
    await waitFor(() => expect(held.turn === undefined).toBe(false));
    held.refuse?.();
    expect(await screen.findByText(CHANGED)).toBeDefined();
    held.turn?.();
    expect(
      await screen.findByText(
        "pdf 스킬을 켰습니다. 자동 검사를 통과해 에이전트 설정 화면에 보입니다.",
      ),
    ).toBeDefined();
    await waitFor(() =>
      expect(screen.queryByText(CHANGED) === null).toBe(true),
    );
  });

  test("스위치가 나중 세대의 412를 받은 뒤 온 이른 세대의 제거 성공은, 그 412를 지우지 않는다", async () => {
    let read: Partial<SkillRepositoryView> = {};
    let holdReads = false;
    const reads: (() => void)[] = [];
    const held: { refuse?: () => void; removed?: () => void } = {};
    const { services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => {
        const answer = () => json(200, detail(ANTHROPIC, read));
        if (!holdReads) return answer();
        return new Promise<Response>((resolve) => {
          reads.push(() => resolve(answer()));
        });
      },
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () =>
        new Promise<Response>((resolve) => {
          held.refuse = () =>
            resolve(
              apiError(412, "VERSION_MISMATCH", "Changed", false, {
                reason_code: "repository_changed",
                current_generation: 5,
              }),
            );
        }),
      [`DELETE ${ONE}`]: () =>
        new Promise<Response>((resolve) => {
          held.removed = () =>
            resolve(
              json(200, {
                repository: detail(ANTHROPIC, {
                  state: "removed",
                  removed_by: USER_ID,
                  removed_at: AT,
                  generation: skillRepositoryGenerationSchema.parse(4),
                }).repository,
                receipt_id: RECEIPT_ID,
              }),
            );
        }),
    });
    const user = await setupUser();
    await user.click(await toggle(ANTHROPIC[0]?.name ?? ""));
    await waitFor(() => expect(held.refuse === undefined).toBe(false));
    await user.click(
      await screen.findByRole("button", { name: "저장소 제거" }),
    );
    await user.click(
      within(await dialog()).getByRole("button", { name: "제거" }),
    );
    await waitFor(() => expect(held.removed === undefined).toBe(false));
    // Removed at 4 and registered again elsewhere at 5; the page's reads
    // are still out when the switch is refused at 5 and the removal answers.
    holdReads = true;
    read = { generation: skillRepositoryGenerationSchema.parse(5) };
    held.refuse?.();
    expect(await screen.findByText(CHANGED)).toBeDefined();
    held.removed?.();
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    holdReads = false;
    for (const answer of reads.splice(0)) answer();
    await waitFor(() => expect(services.queryClient.isFetching()).toBe(0));
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(screen.queryByText(CHANGED) === null).toBe(false);
  });

  test("스위치가 나중 세대의 412를 받은 뒤 온 지금 확인의 제거 거절은, 화면이 되살아난 저장소를 읽으면 그 412를 남긴다", async () => {
    let generation = GENERATION;
    let holdReads = false;
    const reads: (() => void)[] = [];
    const held: { a?: () => void; b?: () => void } = {};
    const { services } = renderAt(
      PAGE,
      {
        ...asOwner,
        [`GET ${ONE}`]: () => {
          const answer = () =>
            json(200, detail([skill(1, "pdf")], { generation }));
          if (!holdReads) return answer();
          return new Promise<Response>((resolve) => {
            reads.push(() => resolve(answer()));
          });
        },
        [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () =>
          new Promise<Response>((resolve) => {
            held.a = () =>
              resolve(
                apiError(412, "VERSION_MISMATCH", "Changed", false, {
                  reason_code: "repository_changed",
                  current_generation: 5,
                }),
              );
          }),
        [`POST ${ONE}/check`]: () =>
          new Promise<Response>((resolve) => {
            held.b = () =>
              resolve(
                apiError(400, "BAD_REQUEST", "removed", false, {
                  reason_code: "repository_removed",
                }),
              );
          }),
      },
      "ko",
      "warn",
    );
    await screen.findByText("지정된 에이전트 0개 · 끝나지 않은 세션 0개");
    const user = await setupUser();
    await user.click(await toggle("pdf"));
    await user.click(screen.getByRole("button", { name: "지금 확인" }));
    await waitFor(() => expect(held.b === undefined).toBe(false));
    // Removed at 4 and registered again at 5 elsewhere; the page's reads are
    // out when the switch's 412 and then the check's refusal land.
    holdReads = true;
    generation = skillRepositoryGenerationSchema.parse(5);
    held.a?.();
    expect(await screen.findByText(CHANGED)).toBeDefined();
    held.b?.();
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    holdReads = false;
    for (const read of reads.splice(0)) read();
    await waitFor(() => expect(services.queryClient.isFetching()).toBe(0));
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(screen.queryByText(CHANGED) === null).toBe(false);
  });

  test("제거를 읽은 화면에 온 더 나중 세대의 412는, 화면이 되살아난 저장소를 읽으면 보인다", async () => {
    let read: Partial<SkillRepositoryView> = {};
    let holdReads = false;
    const reads: (() => void)[] = [];
    const held: { refuse?: () => void } = {};
    const { services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => {
        const answer = () => json(200, detail(ANTHROPIC, read));
        if (!holdReads) return answer();
        return new Promise<Response>((resolve) => {
          reads.push(() => resolve(answer()));
        });
      },
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () =>
        new Promise<Response>((resolve) => {
          held.refuse = () =>
            resolve(
              apiError(412, "VERSION_MISMATCH", "Changed", false, {
                reason_code: "repository_changed",
                current_generation: 5,
              }),
            );
        }),
    });
    const user = await setupUser();
    await user.click(await toggle(ANTHROPIC[0]?.name ?? ""));
    await waitFor(() => expect(held.refuse === undefined).toBe(false));
    // Removed elsewhere at 4; the page reads it.
    read = {
      state: "removed",
      removed_by: USER_ID,
      removed_at: AT,
      generation: skillRepositoryGenerationSchema.parse(4),
    };
    void services.queryClient.invalidateQueries({ queryKey: [] });
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "저장소 제거" }) === null,
      ).toBe(true),
    );
    // Registered again at 5; the switch's 412 lands before the page reads it.
    holdReads = true;
    read = { generation: skillRepositoryGenerationSchema.parse(5) };
    held.refuse?.();
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    holdReads = false;
    for (const answer of reads.splice(0)) answer();
    expect(
      await screen.findByRole("button", { name: "저장소 제거" }),
    ).toBeDefined();
    expect(await screen.findByText(CHANGED)).toBeDefined();
  });

  test("이 화면이 ref를 바꿔 올린 세대에서 그 앞의 스위치가 412를 받으면, ref를 바꿨다는 결과를 덮지 않는다", async () => {
    let ref = "main";
    let generation = GENERATION;
    const held: { refuse?: () => void } = {};
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail(ANTHROPIC, { ref, generation })),
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () =>
        new Promise<Response>((resolve) => {
          held.refuse = () => resolve(mismatch4());
        }),
      [`PUT ${ONE}/ref`]: async (request) => {
        ref = ((await request.json()) as { ref: string }).ref;
        generation = skillRepositoryGenerationSchema.parse(4);
        return json(200, {
          ...detail(ANTHROPIC, { ref, generation }),
          receipt_id: RECEIPT_ID,
          check: "checked",
        });
      },
    });
    const user = await setupUser();
    await user.click(await toggle(ANTHROPIC[0]?.name ?? ""));
    await waitFor(() => expect(held.refuse === undefined).toBe(false));
    await user.click(await screen.findByRole("button", { name: "ref 바꾸기" }));
    const open = await screen.findByRole("dialog", { name: "ref 바꾸기" });
    const input = within(open).getByLabelText("ref") as HTMLInputElement;
    await user.clear(input);
    await user.type(input, "v2");
    await user.click(within(open).getByRole("button", { name: "바꾸기" }));
    const changed = "따라가는 ref를 바꿨습니다: v2";
    expect(await screen.findByText(changed)).toBeDefined();
    held.refuse?.();
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(screen.queryByText(CHANGED) === null).toBe(true);
    expect(screen.queryByText(changed) === null).toBe(false);
  });

  test("스위치가 나중 세대의 412를 받은 뒤 먼저 나간 읽기가 제거를 보여도, 되살아난 저장소를 읽으면 그 412가 보인다", async () => {
    let read: Partial<SkillRepositoryView> = {};
    let holdReads = false;
    const reads: (() => void)[] = [];
    const held: { refuse?: () => void } = {};
    const { services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => {
        const answer = () => json(200, detail(ANTHROPIC, read));
        if (!holdReads) return answer();
        return new Promise<Response>((resolve) => {
          reads.push(() => resolve(answer()));
        });
      },
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () =>
        new Promise<Response>((resolve) => {
          held.refuse = () =>
            resolve(
              apiError(412, "VERSION_MISMATCH", "Changed", false, {
                reason_code: "repository_changed",
                current_generation: 5,
              }),
            );
        }),
    });
    const user = await setupUser();
    await user.click(await toggle(ANTHROPIC[0]?.name ?? ""));
    await waitFor(() => expect(held.refuse === undefined).toBe(false));
    // A read goes out while the repository is removed at 4.
    holdReads = true;
    void services.queryClient.invalidateQueries({ queryKey: [] });
    await waitFor(() => expect(reads.length).toBeGreaterThan(0));
    // Registered again at 5; the switch's 412 lands before that read.
    held.refuse?.();
    expect(await screen.findByText(CHANGED)).toBeDefined();
    read = {
      state: "removed",
      removed_by: USER_ID,
      removed_at: AT,
      generation: skillRepositoryGenerationSchema.parse(4),
    };
    for (const answer of reads.splice(0)) answer();
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "저장소 제거" }) === null,
      ).toBe(true),
    );
    holdReads = false;
    read = { generation: skillRepositoryGenerationSchema.parse(5) };
    for (const answer of reads.splice(0)) answer();
    void services.queryClient.invalidateQueries({ queryKey: [] });
    expect(
      await screen.findByRole("button", { name: "저장소 제거" }),
    ).toBeDefined();
    expect(await screen.findByText(CHANGED)).toBeDefined();
  });

  test("제거를 읽은 화면에 412가 둘 오면, 늦게 온 이른 세대의 것이 나중 세대의 것을 덮지 않는다", async () => {
    let read: Partial<SkillRepositoryView> = {};
    let holdReads = false;
    const reads: (() => void)[] = [];
    const held: { a?: () => void; b?: () => void } = {};
    const refusedAt = (at: number) =>
      apiError(412, "VERSION_MISMATCH", "Changed", false, {
        reason_code: "repository_changed",
        current_generation: at,
      });
    const { services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => {
        const answer = () =>
          json(200, detail([skill(1, "pdf"), skill(2, "docx")], read));
        if (!holdReads) return answer();
        return new Promise<Response>((resolve) => {
          reads.push(() => resolve(answer()));
        });
      },
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () =>
        new Promise<Response>((resolve) => {
          held.a = () => resolve(refusedAt(6));
        }),
      [`PUT ${ONE}/skills/${skillId(2)}/switch`]: () =>
        new Promise<Response>((resolve) => {
          held.b = () => resolve(refusedAt(5));
        }),
    });
    await screen.findByText("지정된 에이전트 0개 · 끝나지 않은 세션 0개");
    const user = await setupUser();
    await user.click(await toggle("pdf"));
    await user.click(await toggle("docx"));
    await waitFor(() => expect(held.b === undefined).toBe(false));
    read = {
      state: "removed",
      removed_by: USER_ID,
      removed_at: AT,
      generation: skillRepositoryGenerationSchema.parse(4),
    };
    void services.queryClient.invalidateQueries({ queryKey: [] });
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "저장소 제거" }) === null,
      ).toBe(true),
    );
    // Registered again at 5 and its ref changed at 6; the reads are out.
    holdReads = true;
    read = { generation: skillRepositoryGenerationSchema.parse(6) };
    held.a?.();
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    held.b?.();
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    holdReads = false;
    for (const answer of reads.splice(0)) answer();
    expect(
      await screen.findByRole("button", { name: "저장소 제거" }),
    ).toBeDefined();
    await waitFor(() => expect(services.queryClient.isFetching()).toBe(0));
    expect(screen.getAllByText(CHANGED)).toHaveLength(1);
  });

  test("다시 읽기를 멈췄다는 안내가 나와도, 스위치가 받은 412의 까닭은 남는다", async () => {
    const STOPPED =
      "화면이 다시 읽기를 멈췄습니다. 확인이나 검사가 아직 끝나지 않았을 수 있습니다. 지금 보이는 것은 마지막으로 읽은 상태이고, 화면을 다시 열면 새로 읽습니다.";
    const said = (text: string) => screen.queryByText(text) !== null;
    let generation = GENERATION;
    await polling(async (settle) => {
      renderAt(PAGE, {
        ...asOwner,
        [`GET ${ONE}`]: () =>
          json(
            200,
            detail(
              [
                skill(1, "pdf"),
                skill(2, "docx", { status: "checking", enabled: true }),
              ],
              { generation },
            ),
          ),
        [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () => {
          generation = skillRepositoryGenerationSchema.parse(4);
          return mismatch4();
        },
      });
      await settle(
        () => said("지정된 에이전트 0개 · 끝나지 않은 세션 0개"),
        STEP_MS,
      );
      const pdf = screen.getByRole("switch", { name: "pdf" });
      fireEvent.click(pdf);
      await settle(() => said(CHANGED), STEP_MS);
      expect(said(CHANGED)).toBe(true);
      await settle(
        () => said(STOPPED),
        POLL_MS,
        Math.ceil(WINDOW_MS / POLL_MS) + 4,
      );
      expect(said(STOPPED)).toBe(true);
      expect(said(CHANGED)).toBe(true);
    });
  });

  test("지금 확인의 412는 다음 쓰기를 보내는 즉시 지워지고, 그 답을 기다리지 않는다", async () => {
    const held: { answer?: () => void } = {};
    let skills = [skill(1, "pdf")];
    renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail(skills)),
      [`POST ${ONE}/check`]: mismatch,
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () =>
        new Promise<Response>((resolve) => {
          held.answer = () => {
            skills = [on(1, "pdf")];
            resolve(
              json(200, {
                ...detail(skills),
                receipt_id: RECEIPT_ID,
                check: "checked",
              }),
            );
          };
        }),
    });
    await screen.findByText("지정된 에이전트 0개 · 끝나지 않은 세션 0개");
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "지금 확인" }));
    expect(await screen.findByText(CHANGED)).toBeDefined();
    await user.click(await toggle("pdf"));
    await waitFor(() => expect(held.answer === undefined).toBe(false));
    await waitFor(() =>
      expect(screen.queryByText(CHANGED) === null).toBe(true),
    );
    held.answer?.();
    expect(
      await screen.findByText(
        "pdf 스킬을 켰습니다. 자동 검사를 통과해 에이전트 설정 화면에 보입니다.",
      ),
    ).toBeDefined();
  });

  test("알림 확인함의 412 뒤에 보낸 스위치도 412를 받으면, 그 까닭은 화면 한 곳에만 보인다", async () => {
    const { api } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () =>
        json(200, detail([skill(1, "pdf"), noticed(2, "docx")])),
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: mismatch,
      [`POST ${ONE}/skills/${skillId(2)}/acknowledge`]: mismatch,
    });
    await screen.findByText("지정된 에이전트 0개 · 끝나지 않은 세션 0개");
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "docx 알림 확인함" }),
    );
    expect(await screen.findByText(CHANGED)).toBeDefined();
    await user.click(await toggle("pdf"));
    await waitFor(() => expect(writes(api.calls).length).toBe(2));
    await waitFor(() => expect(screen.getAllByText(CHANGED)).toHaveLength(1));
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(screen.getAllByText(CHANGED)).toHaveLength(1);
  });

  test("끄는 대화상자를 확인하기 전, 캐시에만 든 읽기에서 그 행의 버전이 빠져 있어도 끈 결과는 대화상자가 보인 이름으로 부른다", async () => {
    const skills: SkillRepositorySkillView[] = [
      { ...on(1, "pdf"), name: "docx" },
    ];
    const { api, services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () => json(200, detail(skills)),
      "GET /v1/workspace/skills": () =>
        json(200, { items: [librarySkill("pdf")] }),
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: () =>
        offAnswer([{ ...skill(1, "docx"), path: "skills/pdf" }]),
    });
    const user = await setupUser();
    const row = await rowOf("docx");
    await waitFor(() =>
      expect(within(row).queryByRole("link") === null).toBe(false),
    );
    await user.click(await toggle("docx"));
    const open = await screen.findByRole("dialog", { name: "스킬 끄기" });
    expect(open.textContent?.includes("pdf")).toBe(true);
    const confirm = within(open).getByRole("button", { name: "끄기" });
    const query = services.queryClient
      .getQueryCache()
      .findAll()
      .find((entry) => {
        const data = entry.state.data as { skills?: unknown } | undefined;
        return (
          entry.queryKey.includes("skill-repositories") &&
          !entry.queryKey.includes("usage") &&
          data?.skills !== undefined
        );
      });
    expect(query === undefined).toBe(false);
    // Its version withdrawn but still on: in the cache, not yet rendered.
    services.queryClient.setQueryData(
      query?.queryKey ?? [],
      detail([{ ...on(1, "pdf"), name: "docx", current_version_id: null }]),
    );
    fireEvent.click(confirm);
    expect(
      await screen.findByText(
        "pdf 스킬을 껐습니다. 새 세션은 이 스킬 없이 시작합니다.",
      ),
    ).toBeDefined();
    expect(writes(api.calls)).toHaveLength(1);
  });

  test("저장소가 바뀌었다는 412가 보이는 사이 제거를 읽으면, 그 까닭은 감추고 제거만 말한다", async () => {
    let removed = false;
    const { services } = renderAt(PAGE, {
      ...asOwner,
      [`GET ${ONE}`]: () =>
        json(
          200,
          detail(
            [skill(1, "pdf")],
            removed
              ? { state: "removed", removed_by: USER_ID, removed_at: AT }
              : {},
          ),
        ),
      [`PUT ${ONE}/skills/${skillId(1)}/switch`]: mismatch,
    });
    await screen.findByText("지정된 에이전트 0개 · 끝나지 않은 세션 0개");
    const user = await setupUser();
    await user.click(await toggle("pdf"));
    expect(await screen.findByText(CHANGED)).toBeDefined();
    await waitFor(() => expect(services.queryClient.isFetching()).toBe(0));
    removed = true;
    await act(() => services.queryClient.invalidateQueries({ queryKey: [] }));
    expect(
      await screen.findByText(/제거된 저장소입니다\. 스킬은 모두 회수되어/),
    ).toBeDefined();
    expect(screen.queryByText(CHANGED) === null).toBe(true);
  });
});
