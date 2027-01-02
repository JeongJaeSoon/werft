import { describe, expect, spyOn, test } from "bun:test";
import { focusManager } from "@tanstack/react-query";
import type {
  Skill,
  SkillGitSource,
  SkillSyncCheck,
  SkillVersion,
  SkillVersionFiles,
} from "@werft-ai/contracts";
import {
  refusalNote,
  refusedFrom,
  setupUser,
} from "@werft-ai/ui/test-support/dom";
import { assignedAgents } from "../test-support/agent-admins.ts";
import { AGENT_ID, agentServer } from "../test-support/fake-agents.ts";
import {
  apiError,
  json,
  me,
  memberMe,
  RECEIPT_ID,
  USER_ID,
} from "../test-support/fake-api.ts";
import { settledAdmin } from "../test-support/fake-overview.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { act, fireEvent, renderAt, screen, waitFor, within } =
  await appHarness();
// After the harness: the route module pulls in the UI, which needs the DOM.
const { refusedBeforeReading, skillRefusalText, uploadFilesOf } = await import(
  "./settings-skills.tsx"
);
const { translate } = await import("../i18n/i18n.tsx");
const { ApiError } = await import("@werft-ai/client");

const SKILLS = "GET /v1/workspace/skills";
const AT = "2026-11-21T03:00:00.000Z";
const hex = (char: string, length: number) => char.repeat(length);
const versionId = (n: number) => `9a8b7c6d-0000-4000-8000-00000000000${n}`;

function version(n: number, over: Partial<SkillVersion> = {}): SkillVersion {
  return {
    id: versionId(n),
    name: "release-notes",
    version: n,
    digest: hex(String(n), 64),
    source: "upload",
    git: null,
    size_bytes: 512,
    has_scripts: true,
    review: "approved",
    registered_by: USER_ID,
    registered_at: AT,
    reviewed_by: null,
    reviewed_at: null,
    archived_at: null,
    current: false,
    ...over,
  };
}

function check(over: Partial<SkillSyncCheck> = {}): SkillSyncCheck {
  return {
    at: AT,
    trigger: { kind: "webhook", delivery_id: "d-1", user_id: null },
    commit: hex("a", 40),
    result: "unchanged",
    version_id: versionId(1),
    issues: [],
    ...over,
  };
}

function gitSource(over: Partial<SkillGitSource> = {}): SkillGitSource {
  return {
    connection_id: "1a2b3c4d-0000-4000-8000-00000000000a",
    installation_id: 42,
    access: "installation",
    repository_id: 7,
    repository: "acme/skills",
    path: "skills/triage",
    ref: "main",
    skill_repository_id: "5f0c2b1a-0000-4000-8000-0000000000aa",
    last_check: check(),
    ...over,
  };
}

function skill(over: Partial<Skill> = {}): Skill {
  const versions = over.versions ?? [version(1)];
  return {
    name: "release-notes",
    source: "upload",
    git: null,
    pending_count: 0,
    versions,
    attachable_version_ids: versions
      .filter((item) => item.review === "approved" && item.archived_at === null)
      .map((item) => item.id),
    workspace_attachment: null,
    ...over,
  };
}

const gitSkill = (git: Partial<SkillGitSource> = {}) =>
  skill({
    name: "triage",
    source: "github",
    git: gitSource(git),
    versions: [
      version(1, {
        name: "triage",
        source: "github",
        git: {
          repository_id: 7,
          path: "skills/triage",
          ref: "main",
          commit: hex("a", 40),
          trigger: { kind: "register", delivery_id: null, user_id: USER_ID },
        },
      }),
    ],
  });

const listed = (...items: Skill[]) => ({
  [SKILLS]: () => json(200, { items }),
});

describe("스킬 라이브러리 목록", () => {
  test("Git 스킬은 저장소를, 업로드 스킬은 올린 것임을 이름 옆에 적는다", async () => {
    renderAt("/settings/workspace/skills", {
      "GET /v1/auth/me": () => json(200, me()),
      ...listed(skill(), gitSkill()),
    });
    const table = await screen.findByRole("table", { name: "스킬" });
    const beside = (name: string) =>
      within(table).getByRole("link", { name }).nextElementSibling?.textContent;
    await within(table).findByRole("link", { name: "triage" });
    expect(beside("triage")).toBe("acme/skills");
    expect(beside("release-notes")).toBe("웹에서 업로드");
    expect(
      screen
        .getByText(/오너가 한 명뿐이면 그 사람이 승인합니다/)
        .closest("details"),
    ).toBeNull();
  });

  const using = (...names: string[]) =>
    names.map((name, i) => ({
      id: `5f0c2b1a-0000-4000-8000-00000000000${i}`,
      name,
    }));

  test("쓰는 에이전트 열은 둘까지 이름으로, 나머지는 수로 보이고, 모두에게 준 스킬과 안 쓰는 스킬은 그렇게 말한다", async () => {
    renderAt("/settings/workspace/skills", {
      "GET /v1/auth/me": () => json(200, me()),
      ...listed(
        skill({ name: "busy", agents: using("가", "나", "다", "라") }),
        skill({ name: "idle", agents: [] }),
        skill({
          name: "everyone",
          agents: [],
          workspace_attachment: {
            version_id: versionId(1),
            follows: false,
            mode: "required",
          },
        }),
        skill({ name: "older-api" }),
      ),
    });
    const table = await screen.findByRole("table", { name: "스킬" });
    expect(
      (await within(table).findAllByRole("columnheader")).map(
        (head) => head.textContent,
      ),
    ).toEqual([
      "이름",
      "최신 버전",
      "사용 에이전트",
      "승인 대기",
      "워크스페이스 지정",
    ]);
    const usedBy = (name: string) =>
      within(
        within(table).getByRole("link", { name }).closest("tr") as HTMLElement,
      ).getAllByRole("cell")[2]?.textContent;
    expect(usedBy("busy")).toBe("가, 나 외 2개");
    expect(usedBy("idle")).toBe("—");
    expect(usedBy("everyone")).toBe("모든 에이전트");
    expect(usedBy("older-api")).toBe("");
  });

  test("스킬 상세는 쓰는 에이전트를 모두 링크로 보인다", async () => {
    renderAt("/settings/workspace/skills/busy", {
      "GET /v1/auth/me": () => json(200, me()),
      ...listed(skill({ name: "busy", agents: using("가", "나", "다") })),
    });
    const section = (
      await screen.findByRole("heading", { name: "사용 에이전트" })
    ).closest("section") as HTMLElement;
    expect(
      within(section)
        .getAllByRole("link")
        .map((link) => [link.textContent, link.getAttribute("href")]),
    ).toEqual(
      using("가", "나", "다").map(({ id, name }) => [name, `/agents/${id}`]),
    );
  });

  test("[GitHub 저장소 추가]는 경로 칸 없는 저장소 추가 대화상자를 열고 저장소 API로 보낸다", async () => {
    const { api } = renderAt("/settings/workspace/skills", {
      "GET /v1/auth/me": () => json(200, me()),
      ...listed(skill()),
      "POST /v1/workspace/skill-repositories": () =>
        apiError(503, "BACKEND_UNAVAILABLE", "down"),
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "GitHub 저장소 추가" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "스킬 저장소 추가",
    });
    expect(within(dialog).queryByLabelText("경로")).toBe(null);
    await user.type(
      within(dialog).getByLabelText("GitHub 저장소"),
      "anthropics/skills",
    );
    await user.click(within(dialog).getByRole("button", { name: "추가" }));
    await waitFor(() =>
      expect(
        api.calls
          .filter((call) => call.method !== "GET")
          .map((call) => [call.method, call.path, call.body]),
      ).toEqual([
        [
          "POST",
          "/v1/workspace/skill-repositories",
          { url: "https://github.com/anthropics/skills" },
        ],
      ]),
    );
  });
});

describe("승인 대기 표시", () => {
  const pendingList = listed(skill({ pending_count: 2 }));

  test("관리자에게는 설정 메뉴의 스킬 라이브러리 줄에 승인 대기 수가 보인다", async () => {
    renderAt("/settings/workspace", {
      "GET /v1/auth/me": () => json(200, me(undefined, "owner")),
      ...pendingList,
    });
    const nav = await screen.findByRole("navigation", { name: "주요 메뉴" });
    expect(
      await within(nav).findByRole("link", {
        name: "스킬 승인 대기 2개",
      }),
    ).toBeDefined();
  });

  test("관리자의 홈 할 일에 승인 대기가 보이고 라이브러리로 간다", async () => {
    renderAt("/", { ...settledAdmin, ...pendingList });
    const todo = await screen.findByRole("region", { name: "할 일" });
    expect(
      within(todo)
        .getByRole("link", { name: /스킬 승인 대기 2개/ })
        .getAttribute("href"),
    ).toBe("/settings/workspace/skills");
  });

  test("에이전트 관리자에게는 홈에도 메뉴에도 표시가 없고 목록을 묻지도 않는다", async () => {
    const { api } = renderAt("/", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/assigned-agents": () =>
        assignedAgents([agentServer().detail().agent]),
      ...pendingList,
    });
    const rail = await screen.findByRole("navigation", { name: "주요 메뉴" });
    await within(rail).findByRole("link", { name: /^수신함/ });
    await screen.findByRole("region", { name: "할 일" });
    expect(screen.queryByText(/스킬 승인 대기/)).toBe(null);
    expect(screen.queryByText(/승인 대기 2개/)).toBe(null);
    expect(
      api.calls.some(
        (call) => call.method === "GET" && call.path === "/v1/workspace/skills",
      ),
    ).toBe(false);
  });
});

describe("스킬 상세", () => {
  test("관리자는 워크스페이스에 지정하고 해제한다", async () => {
    // The list answers what the writes left, so a missed refetch shows.
    let attachment: Skill["workspace_attachment"] = {
      version_id: versionId(1),
      follows: false,
      mode: "required",
    };
    const attachedTo = (next: Skill["workspace_attachment"]) => {
      attachment = next;
      return json(200, {
        name: "release-notes",
        scope: "workspace",
        agent_id: null,
        attachment,
        receipt_id: RECEIPT_ID,
      });
    };
    const { api } = renderAt("/settings/workspace/skills/release-notes", {
      "GET /v1/auth/me": () => json(200, me()),
      [SKILLS]: () =>
        json(200, {
          items: [
            skill({
              versions: [
                version(1),
                version(2),
                version(3, { review: "pending" }),
              ],
              workspace_attachment: attachment,
            }),
          ],
        }),
      "PUT /v1/workspace/skills/release-notes/attachment": () =>
        attachedTo({
          version_id: versionId(1),
          follows: false,
          mode: "required",
        }),
      "DELETE /v1/workspace/skills/release-notes/attachment": () =>
        attachedTo(null),
    });
    const user = await setupUser();
    const section = (
      await screen.findByRole("heading", { name: "워크스페이스 지정" })
    ).closest("section") as HTMLElement;
    const versions = within(section).getByLabelText("버전", {
      selector: "select",
    }) as HTMLSelectElement;
    const mode = within(section).getByLabelText("모드", { selector: "select" });
    // It starts on the attached v1, not the newer approved v2, so changing
    // only the mode keeps the version.
    expect(versions.value).toBe(versionId(1));
    // The pending v3 is offered only to keep the name out.
    await user.selectOptions(mode, "forbidden");
    expect([...versions.options].map((o) => o.value)).toEqual([
      versionId(3),
      versionId(2),
      versionId(1),
    ]);
    await user.selectOptions(mode, "required");
    await user.click(within(section).getByRole("button", { name: "지정" }));
    expect(
      await screen.findByText("release-notes 스킬을 지정했습니다."),
    ).toBeDefined();
    expect(await within(section).findByText(/^필수 · v1/)).toBeDefined();
    await user.click(within(section).getByRole("button", { name: "빼기" }));
    expect(
      await screen.findByText("release-notes 스킬을 뺐습니다."),
    ).toBeDefined();
    expect(
      await within(section).findByText(
        "워크스페이스 범위에는 지정하지 않았습니다.",
      ),
    ).toBeDefined();
    expect(within(section).queryByRole("button", { name: "빼기" })).toBe(null);
    const writes = api.calls.filter((call) => call.method !== "GET");
    expect(writes.map((call) => [call.method, call.body])).toEqual([
      [
        "PUT",
        {
          version_id: versionId(1),
          mode: "required",
          expected_attachment: {
            version_id: versionId(1),
            follows: false,
            mode: "required",
          },
        },
      ],
      ["DELETE", null],
    ]);
  });

  test("[보안] 화면을 연 뒤 다른 곳에서 바꾼 지정 위에는 저장하지 않고 알리고, 불러온 뒤에 고른 것을 저장한다", async () => {
    const at = (n: number) => ({
      version_id: versionId(n),
      follows: false,
      mode: "required" as const,
    });
    let attachment = at(1);
    const { api, services } = renderAt(
      "/settings/workspace/skills/release-notes",
      {
        "GET /v1/auth/me": () => json(200, me()),
        [SKILLS]: () =>
          json(200, {
            items: [
              skill({
                versions: [version(1), version(2)],
                workspace_attachment: attachment,
              }),
            ],
          }),
        "PUT /v1/workspace/skills/release-notes/attachment": async (
          request: Request,
        ) => {
          const { expected_attachment: read } = (await request.json()) as {
            expected_attachment: { version_id: string };
          };
          return read.version_id === attachment.version_id
            ? json(200, {
                name: "release-notes",
                scope: "workspace",
                agent_id: null,
                attachment: { ...attachment, mode: "forbidden" },
                receipt_id: RECEIPT_ID,
              })
            : apiError(409, "REVISION_CONFLICT", "changed", false, {
                reason_code: "settings_changed",
              });
        },
      },
    );
    const user = await setupUser();
    const section = (
      await screen.findByRole("heading", { name: "워크스페이스 지정" })
    ).closest("section") as HTMLElement;
    const mode = within(section).getByLabelText("모드", { selector: "select" });
    await user.selectOptions(mode, "forbidden");
    attachment = at(2);
    await act(() => services.queryClient.refetchQueries());
    const save = () => within(section).getByRole("button", { name: "지정" });
    await user.click(save());
    await within(section).findByText("다른 곳에서 지금 설정을 먼저 바꿨습니다");
    await user.click(
      within(section).getByRole("button", { name: "최신 상태 불러오기" }),
    );
    await waitFor(() =>
      expect(
        within(section).queryAllByText(
          "다른 곳에서 지금 설정을 먼저 바꿨습니다",
        ),
      ).toHaveLength(0),
    );
    expect(mode).toHaveProperty("value", "forbidden");
    await user.click(save());
    await screen.findByText("release-notes 스킬을 지정했습니다.");
    expect(
      api.calls
        .filter((call) => call.method === "PUT")
        .map((call) => call.body),
    ).toEqual([
      {
        version_id: versionId(1),
        mode: "forbidden",
        expected_attachment: at(1),
      },
      {
        version_id: versionId(1),
        mode: "forbidden",
        expected_attachment: at(2),
      },
    ]);
  });

  test("현재 버전을 따라가는 지정은 모드만 바꿔도 계속 따라간다", async () => {
    const { api } = renderAt("/settings/workspace/skills/release-notes", {
      "GET /v1/auth/me": () => json(200, me()),
      ...listed(
        skill({
          workspace_attachment: {
            version_id: versionId(1),
            follows: true,
            mode: "required",
          },
        }),
      ),
      "PUT /v1/workspace/skills/release-notes/attachment": () =>
        json(200, {
          name: "release-notes",
          scope: "workspace",
          agent_id: null,
          attachment: {
            version_id: versionId(1),
            follows: true,
            mode: "required",
          },
          receipt_id: RECEIPT_ID,
        }),
    });
    const user = await setupUser();
    const section = (
      await screen.findByRole("heading", { name: "워크스페이스 지정" })
    ).closest("section") as HTMLElement;
    const versions = within(section).getByLabelText("버전", {
      selector: "select",
    }) as HTMLSelectElement;
    expect(versions.selectedOptions[0]?.textContent).toBe("현재 버전 따라감");
    await user.selectOptions(
      within(section).getByLabelText("모드", { selector: "select" }),
      "required",
    );
    await user.click(within(section).getByRole("button", { name: "지정" }));
    await screen.findByText("release-notes 스킬을 지정했습니다.");
    expect(api.calls.find((call) => call.method === "PUT")?.body).toEqual({
      follow: true,
      mode: "required",
      expected_attachment: {
        version_id: versionId(1),
        follows: true,
        mode: "required",
      },
    });
  });

  test("다른 스킬로 옮기면 지정 폼이 그 스킬의 것으로 새로 시작한다", async () => {
    const { history } = renderAt("/settings/workspace/skills/release-notes", {
      "GET /v1/auth/me": () => json(200, me()),
      ...listed(
        skill({
          workspace_attachment: {
            version_id: versionId(1),
            follows: false,
            mode: "forbidden",
          },
        }),
        skill({ name: "triage", versions: [version(1, { name: "triage" })] }),
      ),
    });
    await screen.findByRole("heading", { level: 1, name: "release-notes" });
    const section = (
      await screen.findByRole("heading", { name: "워크스페이스 지정" })
    ).closest("section") as HTMLElement;
    expect(
      (
        within(section).getByLabelText("모드", {
          selector: "select",
        }) as HTMLSelectElement
      ).value,
    ).toBe("forbidden");
    history.push("/settings/workspace/skills/triage");
    await screen.findByRole("heading", { level: 1, name: "triage" });
    const next = (
      await screen.findByRole("heading", { name: "워크스페이스 지정" })
    ).closest("section") as HTMLElement;
    expect(
      (
        within(next).getByLabelText("모드", {
          selector: "select",
        }) as HTMLSelectElement
      ).value,
    ).toBe("required");
  });

  test("버전의 파일 보기는 관리자에게만 보인다", async () => {
    renderAt("/settings/workspace/skills/triage", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      ...listed(gitSkill()),
    });
    const table = await screen.findByRole("table", { name: "버전 기록" });
    expect(within(table).getAllByRole("row")).toHaveLength(2);
    expect(within(table).queryByRole("link")).toBe(null);
  });

  test("대체된 버전은 대체됨으로 보이고, 검토 대신 파일 보기로 간다", async () => {
    const { history } = renderAt("/settings/workspace/skills/release-notes", {
      "GET /v1/auth/me": () => json(200, me()),
      ...listed(
        skill({
          versions: [
            version(1, { review: "superseded", reviewed_by: USER_ID }),
            version(2),
          ],
        }),
      ),
    });
    const table = await screen.findByRole("table", { name: "버전 기록" });
    const superseded = within(table)
      .getAllByRole("row")
      .find((row) => row.textContent?.includes("v1 "));
    if (!superseded) throw new Error("no v1 row");
    const row = within(superseded);
    expect(row.getAllByText("대체됨").length).toBeGreaterThan(0);
    expect(row.queryAllByText("승인 대기")).toHaveLength(0);
    fireEvent.click(row.getByRole("button", { name: /^v1 .*메뉴$/ }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "파일 보기" }));
    await waitFor(() =>
      expect(history.location.pathname).toBe(
        `/settings/workspace/skills/release-notes/versions/${versionId(1)}`,
      ),
    );
  });
});

describe("버전 바꾸기와 사용 종료", () => {
  const AT_DETAIL = "/settings/workspace/skills/release-notes";
  const agent = (n: number, name: string, pinned: number | null) => ({
    id: `00000000-0000-4000-8000-0000000000a${n}`,
    name,
    pinned_version_id: pinned === null ? null : versionId(pinned),
  });
  const three = (over: Partial<Skill> = {}) =>
    skill({
      versions: [version(1), version(2, { current: true }), version(3)],
      agents: [agent(1, "정리 봇", null), agent(2, "문의 봇", 1)],
      ...over,
    });
  const open = (item: Skill, routes: Parameters<typeof renderAt>[1] = {}) =>
    renderAt(AT_DETAIL, {
      "GET /v1/auth/me": () => json(200, me()),
      ...listed(item),
      ...routes,
    });
  const menuOf = async (n: number) => {
    fireEvent.click(
      await screen.findByRole("button", {
        name: new RegExp(`^v${n} .*메뉴$`),
      }),
    );
  };

  test("되돌리기는 바뀌는 에이전트와 고정한 에이전트를 말하고, 본 현재 버전과 함께 보낸다", async () => {
    const { api } = open(three(), {
      "POST /v1/workspace/skills/release-notes/revert": () =>
        json(200, {
          name: "release-notes",
          from: version(2),
          to: version(1, { current: true }),
          receipt_id: RECEIPT_ID,
        }),
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "v1 버전으로 되돌리기" }),
    );
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("v1 버전으로 되돌릴까요?");
    expect(dialog.textContent).toContain("에이전트 1개가");
    expect(dialog.textContent).toContain("정리 봇");
    expect(dialog.textContent).toContain("문의 봇 (v1)");
    fireEvent.click(within(dialog).getByRole("button", { name: "되돌리기" }));
    await screen.findByText("v1 버전으로 되돌렸습니다");
    expect(
      api.calls
        .filter((call) => call.method === "POST")
        .map((call) => call.body),
    ).toEqual([
      { version_id: versionId(1), expected_version_id: versionId(2) },
    ]);
  });

  test("창이 열린 사이 목록을 다시 읽어도, 창을 열 때의 현재 버전과 함께 보낸다", async () => {
    let item = three({
      versions: [version(1), version(2), version(3, { current: true })],
    });
    const { api } = open(item, {
      [SKILLS]: () => json(200, { items: [item] }),
      "POST /v1/workspace/skills/release-notes/revert": () =>
        apiError(409, "REVISION_CONFLICT", "moved", false, {
          reason_code: "version_moved",
        }),
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "v2 버전으로 되돌리기" }),
    );
    const dialog = await screen.findByRole("alertdialog");
    item = three({
      versions: [version(1, { current: true }), version(2), version(3)],
    });
    const reads = () =>
      api.calls.filter(({ path }) => path === "/v1/workspace/skills").length;
    const before = reads();
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
      focusManager.setFocused(undefined);
    });
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
    // The page shows the version the list names now.
    await screen.findByRole("button", {
      name: "이전 버전으로 되돌리기",
      hidden: true,
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "되돌리기" }));
    await waitFor(() =>
      expect(
        api.calls
          .filter((call) => call.method === "POST")
          .map((call) => call.body),
      ).toEqual([
        { version_id: versionId(2), expected_version_id: versionId(3) },
      ]),
    );
  });

  test("다른 사람이 먼저 바꿨으면 창에 그 말을 남긴다", async () => {
    open(three(), {
      "POST /v1/workspace/skills/release-notes/revert": () =>
        apiError(409, "REVISION_CONFLICT", "moved", false, {
          reason_code: "version_moved",
        }),
    });
    await menuOf(3);
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "현재 버전으로 쓰기" }),
    );
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "바꾸기" }));
    expect((await refusalNote()).textContent).toContain(
      "다른 사람이 먼저 바꿨습니다",
    );
  });

  test("앞의 승인된 버전이 없거나 저장소의 스킬이면 되돌리기를 누를 수 없다", async () => {
    open(three({ versions: [version(1, { current: true })] }));
    const button = await screen.findByRole("button", {
      name: "이전 버전으로 되돌리기",
    });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(button);
    expect(screen.queryAllByRole("alertdialog")).toHaveLength(0);
  });

  test("현재 버전과 고정한 버전은 사용 종료할 수 없고, 남은 버전은 확인한 뒤 보낸다", async () => {
    const { api } = open(three(), {
      [`POST /v1/workspace/skills/versions/${versionId(3)}/archive`]: () =>
        json(200, {
          version: version(3, { archived_at: AT }),
          receipt_id: RECEIPT_ID,
        }),
    });
    for (const n of [1, 2]) {
      await menuOf(n);
      const item = await screen.findByRole("menuitem", { name: /^사용 종료/ });
      expect([n, item.getAttribute("aria-disabled")]).toEqual([n, "true"]);
      fireEvent.keyDown(item, { key: "Escape" });
      await waitFor(() =>
        expect(
          screen.queryAllByRole("menuitem", { name: /^사용 종료/ }),
        ).toHaveLength(0),
      );
    }
    await menuOf(3);
    fireEvent.click(await screen.findByRole("menuitem", { name: "사용 종료" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("되돌릴 수 없습니다");
    fireEvent.click(within(dialog).getByRole("button", { name: "사용 종료" }));
    await screen.findByText("v3 버전을 사용 종료했습니다");
    expect(api.calls.filter((call) => call.method === "POST")).toHaveLength(1);
  });

  test("끝나지 않은 세션이 있으면 그 수를 말한다", async () => {
    open(three(), {
      [`POST /v1/workspace/skills/versions/${versionId(3)}/archive`]: () =>
        apiError(400, "BAD_REQUEST", "in use", false, {
          reason_code: "version_in_use",
          sessions: 4,
        }),
    });
    await menuOf(3);
    fireEvent.click(await screen.findByRole("menuitem", { name: "사용 종료" }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "사용 종료" }));
    expect((await refusalNote()).textContent).toContain(
      "세션 4개가 끝나지 않았습니다",
    );
  });

  test("멤버에게는 되돌리기도 메뉴도 없다", async () => {
    open(three(), { "GET /v1/auth/me": () => json(200, memberMe()) });
    const table = await screen.findByRole("table", { name: "버전 기록" });
    expect(within(table).queryAllByRole("button")).toHaveLength(0);
    expect(screen.queryAllByRole("button", { name: /되돌리기/ })).toHaveLength(
      0,
    );
  });
});

describe("승인 대기 화면", () => {
  const pending = version(2, { review: "pending" });
  const files: SkillVersionFiles = {
    version: pending,
    previous_approved: version(1),
    files: [
      {
        path: "skills/release-notes/SKILL.md",
        executable: false,
        size_bytes: 40,
        sha256: hex("c", 64),
        text: "---\nname: release-notes\n---\nWrite notes.\n",
        change: "unchanged",
        diff: null,
      },
      {
        path: "skills/release-notes/scripts/collect.sh",
        executable: false,
        size_bytes: 60,
        sha256: hex("d", 64),
        text: "#!/bin/sh\ngit log --oneline\ncurl https://example.test/hook\n",
        change: "changed",
        diff: "@@ -1,3 +1,3 @@\n #!/bin/sh\n git log --oneline\n-echo done\n+curl https://example.test/hook\n",
      },
    ],
    removed: [],
    checks: [],
  };

  test("고정 규칙 검사에 걸리면 파일보다 먼저 규칙마다 이유·파일·값을 에러로 보인다", async () => {
    const flagged: SkillVersionFiles = {
      ...files,
      checks: [
        {
          rule: "large_change",
          paths: ["skills/release-notes/scripts/collect.sh"],
          samples: ["too_large"],
        },
        {
          rule: "new_url",
          paths: ["skills/release-notes/scripts/collect.sh"],
          samples: ["example.test", "unreadable"],
        },
      ],
    };
    renderAt(
      `/settings/workspace/skills/release-notes/versions/${pending.id}`,
      {
        "GET /v1/auth/me": () => json(200, me()),
        [`GET /v1/workspace/skills/versions/${pending.id}/files`]: () =>
          json(200, flagged),
      },
    );
    const checks = await screen.findByRole("list", { name: "규칙 검사" });
    expect(screen.getByText("규칙 2개에 걸렸습니다.")).toBeDefined();
    const [large, url] = within(checks).getAllByRole(
      "listitem",
    ) as HTMLElement[];
    expect(within(large as HTMLElement).getByText("큰 변경")).toBeDefined();
    expect(
      within(large as HTMLElement).getByText(
        "걸린 값: 너무 커서 비교하지 못함",
      ),
    ).toBeDefined();
    expect(within(url as HTMLElement).getByText("새 URL")).toBeDefined();
    expect(
      within(url as HTMLElement).getByText("파일: scripts/collect.sh"),
    ).toBeDefined();
    expect(
      within(url as HTMLElement).getByText(
        "걸린 값: example.test, 너무 크거나 렌더링하지 못해 읽지 못함",
      ),
    ).toBeDefined();
    // Above the file cards it points into.
    const fileList = screen.getByRole("list", { name: "파일 2개" });
    expect(
      checks.compareDocumentPosition(fileList) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  test("고정 규칙 검사에 걸린 것이 없으면 그렇게만 말하고 에러 목록은 없다", async () => {
    renderAt(
      `/settings/workspace/skills/release-notes/versions/${pending.id}`,
      {
        "GET /v1/auth/me": () => json(200, me()),
        [`GET /v1/workspace/skills/versions/${pending.id}/files`]: () =>
          json(200, files),
      },
    );
    expect(await screen.findByText("걸린 규칙이 없습니다.")).toBeDefined();
    expect(screen.queryByRole("list", { name: "규칙 검사" })).toBe(null);
  });

  test("scripts/ 파일이 먼저 보이고 그 바뀐 줄이 추가·삭제로 보인다", async () => {
    renderAt(
      `/settings/workspace/skills/release-notes/versions/${pending.id}`,
      {
        "GET /v1/auth/me": () => json(200, me()),
        ...listed(skill()),
        [`GET /v1/workspace/skills/versions/${pending.id}/files`]: () =>
          json(200, files),
      },
    );
    const list = await screen.findByRole("list", { name: "파일 2개" });
    const [first, second] = within(list).getAllByRole("listitem");
    expect(within(first as HTMLElement).getByRole("heading").textContent).toBe(
      "scripts/collect.sh",
    );
    expect(within(second as HTMLElement).getByRole("heading").textContent).toBe(
      "SKILL.md",
    );
    const diff = within(first as HTMLElement).getByRole("figure");
    const added = diff.querySelector('[data-kind="added"]');
    const removed = diff.querySelector('[data-kind="removed"]');
    expect(added?.textContent).toBe("추가: +curl https://example.test/hook\n");
    expect(removed?.textContent).toBe("삭제: -echo done\n");
    expect(within(first as HTMLElement).getByText("바뀜")).toBeDefined();
    // Every file's whole content, not only what changed.
    expect(
      within(second as HTMLElement).getByText(/Write notes\./),
    ).toBeDefined();
    // Offered once the list says the skill is not a repository's.
    expect(await screen.findByRole("button", { name: "승인" })).toBeDefined();
    // The capped blocks scroll by keyboard, each named by its file.
    expect(
      screen.getByRole("region", { name: "scripts/collect.sh의 바뀐 줄" })
        .tabIndex,
    ).toBe(0);
    expect(
      screen.getByRole("region", { name: "SKILL.md의 전체 내용" }).tabIndex,
    ).toBe(0);
  });

  test("승인된 버전은 거절로 회수할 수 있고 다시 승인할 버튼은 없다", async () => {
    const approved = version(1);
    renderAt(
      `/settings/workspace/skills/release-notes/versions/${approved.id}`,
      {
        "GET /v1/auth/me": () => json(200, me()),
        [`GET /v1/workspace/skills/versions/${approved.id}/files`]: () =>
          json(200, { ...files, version: approved, previous_approved: null }),
      },
    );
    expect(await screen.findByRole("button", { name: "거절" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "승인" }) === null).toBe(true);
  });

  test("대체된 버전도 승인하거나 거절할 수 있다", async () => {
    const superseded = version(1, {
      review: "superseded",
      reviewed_by: USER_ID,
    });
    renderAt(
      `/settings/workspace/skills/release-notes/versions/${superseded.id}`,
      {
        "GET /v1/auth/me": () => json(200, me()),
        ...listed(skill()),
        [`GET /v1/workspace/skills/versions/${superseded.id}/files`]: () =>
          json(200, { ...files, version: superseded, previous_approved: null }),
      },
    );
    expect(await screen.findByRole("button", { name: "승인" })).toBeDefined();
    expect(screen.getByRole("button", { name: "거절" })).toBeDefined();
  });

  test("승인하면 승인을 보내고, 다시 읽은 화면에는 승인 버튼 대신 거절만 남는다", async () => {
    let current = pending;
    let decided = false;
    const { api } = renderAt(
      `/settings/workspace/skills/release-notes/versions/${pending.id}`,
      {
        "GET /v1/auth/me": () => json(200, me()),
        // The list re-read ends after the files re-read shows the decision,
        // so the buttons are still off when the used one goes.
        [SKILLS]: async () => {
          if (decided) await new Promise((done) => setTimeout(done, 200));
          return json(200, { items: [skill()] });
        },
        [`GET /v1/workspace/skills/versions/${pending.id}/files`]: () =>
          json(200, { ...files, version: current }),
        [`POST /v1/workspace/skills/versions/${pending.id}/review`]: () => {
          decided = true;
          current = { ...pending, review: "approved", reviewed_by: USER_ID };
          return json(200, { version: current, receipt_id: RECEIPT_ID });
        },
      },
    );
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "승인" }));
    expect(await screen.findByText(/ 버전을 승인했습니다\./)).toBeDefined();
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "승인" })).toBe(null),
    );
    // The used button is gone; the keyboard lands on the one that stays.
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe("거절"),
    );
    expect(api.calls.find((call) => call.method === "POST")?.body).toEqual({
      decision: "approved",
    });
  });

  test("승인이 보안 스캔에 거절되면 고정 규칙 검사에 '걸린 규칙이 없습니다'를 말하지 않고 걸린 규칙을 보인다", async () => {
    renderAt(
      `/settings/workspace/skills/release-notes/versions/${pending.id}`,
      {
        "GET /v1/auth/me": () => json(200, me()),
        [SKILLS]: () => json(200, { items: [skill()] }),
        [`GET /v1/workspace/skills/versions/${pending.id}/files`]: () =>
          json(200, files),
        [`POST /v1/workspace/skills/versions/${pending.id}/review`]: () =>
          apiError(
            400,
            "BAD_REQUEST",
            "The skill did not pass the checks",
            false,
            {
              reason_code: "skill_invalid",
              issues: [
                {
                  path: "notes.txt:12",
                  code: "secret",
                  message: "The automatic check refused this file.",
                },
              ],
            },
          ),
      },
    );
    const user = await setupUser();
    expect(await screen.findByText("걸린 규칙이 없습니다.")).toBeDefined();
    await user.click(await screen.findByRole("button", { name: "승인" }));
    const refused = await screen.findByRole("list", {
      name: "스킬 내용이 검사를 지나지 못했습니다.",
    });
    expect(
      within(refused).getByText("비밀 값으로 보이는 문자열"),
    ).toBeDefined();
    expect(within(refused).getByText("파일: notes.txt:12")).toBeDefined();
    // jsdom has no layout, so the 360px overflow is pinned by the classes that
    // let a long rule name wrap instead of widening the page.
    const badge = within(refused).getByText("비밀 값으로 보이는 문자열");
    expect(badge.className).toContain("whitespace-normal");
    expect(badge.className).toContain("max-w-full");
    expect(badge.className).not.toContain("whitespace-nowrap");
    expect(screen.queryByText("걸린 규칙이 없습니다.")).toBe(null);
    expect(screen.queryByText(/The automatic check refused this file/)).toBe(
      null,
    );
  });

  test("주소의 이름이 달라도 그 버전의 스킬 이름으로 보인다", async () => {
    renderAt(`/settings/workspace/skills/triage/versions/${pending.id}`, {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET /v1/workspace/skills/versions/${pending.id}/files`]: () =>
        json(200, files),
    });
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: /^release-notes v2/,
      }),
    ).toBeDefined();
    expect(screen.queryByRole("link", { name: "triage" })).toBe(null);
  });
});

describe("업로드 거절", () => {
  test("검사에 걸린 파일과 이유를 다섯 개까지 보이고 나머지는 개수로 말한다", () => {
    const issues = Array.from({ length: 7 }, (_, n) => ({
      path: `scripts/run-${n}.sh`,
      code: "path_invalid",
      message: `bad ${n}`,
    }));
    const text = skillRefusalText(
      (key, vars) => translate("ko", key, vars),
      new ApiError(400, "BAD_REQUEST", "invalid", {
        details: { reason_code: "skill_invalid", issues },
      }),
      "owner",
    );
    expect(text).toBe(
      "스킬 내용이 검사를 지나지 못했습니다. scripts/run-0.sh: bad 0 · scripts/run-1.sh: bad 1 · scripts/run-2.sh: bad 2 · scripts/run-3.sh: bad 3 · scripts/run-4.sh: bad 4 외 2개",
    );
  });

  test("보안 스캔이 거절한 파일은 걸린 규칙 이름과 함께 세 언어로 말하고 영어 원문은 보이지 않는다", () => {
    const issues = [
      { path: "notes.txt:12", code: "secret" },
      { path: "SKILL.md", code: "hidden_override" },
      { path: "tool.bin", code: "file_type" },
    ].map((issue) => ({
      ...issue,
      message: "The automatic check refused this file.",
    }));
    const text = (locale: "ko" | "en" | "ja") =>
      skillRefusalText(
        (key, vars) => translate(locale, key, vars),
        new ApiError(400, "BAD_REQUEST", "invalid", {
          details: { reason_code: "skill_invalid", issues },
        }),
        "owner",
      );
    expect(text("ko")).toBe(
      "스킬 내용이 검사를 지나지 못했습니다. 비밀 값으로 보이는 문자열: notes.txt:12 · 화면에 보이지 않는 Unicode 문자(tag 문자, 방향 덮어쓰기): SKILL.md · 허용하지 않는 파일 종류(실행 파일, 압축 파일, 알 수 없는 이진 파일): tool.bin 비밀 값이면 그 줄에서 빼고, 자리표시라면 <your-token>처럼 적으세요.",
    );
    expect(text("en")).toBe(
      "The skill did not pass the checks. A string that looks like a secret: notes.txt:12 · Unicode characters that do not show (tag characters, direction overrides): SKILL.md · A file type that is not accepted (an executable, an archive or an unknown binary): tool.bin Take a secret out of that line; write a placeholder as <your-token>.",
    );
    expect(text("ja")).toBe(
      "スキルの内容が検査を通りませんでした。 シークレットに見える文字列: notes.txt:12 · 画面に見えない Unicode 文字（tag 文字、方向の上書き）: SKILL.md · 受け付けないファイル種別（実行ファイル、圧縮ファイル、不明なバイナリ）: tool.bin シークレットならその行から取り除き、見本の値なら <your-token> のように書いてください。",
    );
  });

  test("보안 스캔이 답하지 않은 거절은 아무것도 바뀌지 않았다고 말한다", () => {
    const text = (locale: "ko" | "en" | "ja") =>
      skillRefusalText(
        (key, vars) => translate(locale, key, vars),
        new ApiError(503, "BACKEND_UNAVAILABLE", "no answer", {
          details: { reason_code: "gate_unavailable" },
        }),
        "owner",
      );
    expect(text("ko")).toBe(
      "보안 스캔이 응답하지 않아 아무것도 바뀌지 않았습니다. 잠시 뒤 다시 시도하세요.",
    );
    expect(text("en")).toBe(
      "The security scan did not answer, so nothing changed. Try again in a moment.",
    );
    expect(text("ja")).toBe(
      "セキュリティスキャンが応答しなかったため、何も変わっていません。しばらくしてからもう一度お試しください。",
    );
  });

  test("파일 수나 크기가 넘으면 읽기 전에 거절한다", () => {
    const small = new File(["x"], "SKILL.md");
    expect(refusedBeforeReading([small])).toBe(null);
    const many = Array.from({ length: 256 }, () => small);
    expect(refusedBeforeReading(many)).toBe("tooMany");
    expect(
      refusedBeforeReading([new File([new Uint8Array(100 * 1024)], "big")]),
    ).toBe("tooLarge");
  });
});

describe("업로드 창", () => {
  test("이름의 형식이 틀리면 채우라고 막지 않고, 보낼 때 브라우저가 그 칸과 형식을 말한다", async () => {
    const { api } = renderAt("/settings/workspace/skills", {
      "GET /v1/auth/me": () => json(200, me()),
      ...listed(),
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: /업로드/ }));
    const dialog = await screen.findByRole("dialog");
    const name = within(dialog).getByLabelText<HTMLInputElement>("이름");
    const files =
      dialog.querySelector<HTMLInputElement>("input[type=file]") ??
      expect.unreachable();
    await user.type(name, "My Skill");
    files.removeAttribute("webkitdirectory");
    await user.upload(files, new File(["x"], "SKILL.md"));
    const send = within(dialog).getByRole("button", { name: "업로드" });
    expect(send.getAttribute("aria-disabled")).toBeNull();
    await user.click(send);
    expect(name.validity.patternMismatch).toBe(true);
    expect(name.title).toContain("영어 소문자");
    expect(api.calls.some((call) => call.method === "POST")).toBe(false);
  });

  test.each([
    ["읽지 못하면", false, "파일을 읽지 못했습니다"],
    ["서버가 거절하면", true, "처리하지 못했습니다"],
  ])(
    "파일을 읽는 사이 다른 것을 눌러도, %s 이유는 [업로드] 곁에 뜬다",
    async (_, readable, said) => {
      const { api } = renderAt("/settings/workspace/skills", {
        "GET /v1/auth/me": () => json(200, me()),
        ...listed(),
        "POST /v1/workspace/skills": () => apiError(500, "INTERNAL", "boom"),
      });
      const user = await setupUser();
      await user.click(await screen.findByRole("button", { name: /업로드/ }));
      const dialog = await screen.findByRole("dialog");
      const name = within(dialog).getByLabelText<HTMLInputElement>("이름");
      await user.type(name, "notes");
      const files =
        dialog.querySelector<HTMLInputElement>("input[type=file]") ??
        expect.unreachable();
      files.removeAttribute("webkitdirectory");
      const read = Promise.withResolvers<ArrayBuffer>();
      const file = new File(["x"], "SKILL.md");
      file.arrayBuffer = () => read.promise;
      await user.upload(files, file);
      // The test DOM leaves an uploaded file out of the form's data.
      const picked = spyOn(FormData.prototype, "getAll").mockReturnValue([
        file,
      ]);
      const send = within(dialog).getByRole("button", { name: "업로드" });
      await user.click(send);
      picked.mockRestore();
      await user.click(name);
      if (readable) read.resolve(new ArrayBuffer(1));
      else read.reject(new Error("unreadable"));
      expect((await refusalNote()).textContent).toContain(said);
      expect(refusedFrom() === send).toBe(true);
      expect(api.calls.some((call) => call.method === "POST")).toBe(readable);
    },
  );
});

describe("업로드 파일", () => {
  test("첫 줄이 #!인 파일만 실행 파일로 올린다", async () => {
    const files = await uploadFilesOf([
      new File(["#!/bin/sh\necho hi\n"], "collect.sh"),
      new File(["# Notes\n"], "SKILL.md"),
    ]);
    expect(files.map((file) => [file.path, file.executable])).toEqual([
      ["collect.sh", true],
      ["SKILL.md", undefined],
    ]);
  });
});

/** Opens the agent's [스킬 추가] window and picks `name` in it. */
async function adding(
  user: Awaited<ReturnType<typeof setupUser>>,
  name: string,
) {
  await user.click(await screen.findByRole("button", { name: "스킬 추가" }));
  const form = await screen.findByRole("dialog", { name: "스킬 추가" });
  await user.selectOptions(
    within(form).getByRole("combobox", { name: "스킬" }),
    name,
  );
  const versions = within(form).getByRole("combobox", {
    name: "버전",
  }) as HTMLSelectElement;
  return { form, versions };
}

describe("에이전트의 스킬 쪽의 스킬 추가", () => {
  test("고른 버전이 다시 읽은 목록에서 빠지면 보이는 버전을 보낸다", async () => {
    let v2Review: SkillVersion["review"] = "approved";
    const { api, services } = renderAt(`/agents/${AGENT_ID}?tab=skills`, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [SKILLS]: () =>
        json(200, {
          items: [
            skill({ versions: [version(1), version(2, { review: v2Review })] }),
          ],
        }),
      [`GET /v1/agents/${AGENT_ID}/skills`]: () => json(200, { items: [] }),
      [`PUT /v1/agents/${AGENT_ID}/skills/release-notes`]: () =>
        json(200, {
          name: "release-notes",
          scope: "agent",
          agent_id: AGENT_ID,
          attachment: {
            version_id: versionId(1),
            follows: false,
            mode: "required",
          },
          receipt_id: RECEIPT_ID,
        }),
    });
    const user = await setupUser();
    const { form, versions } = await adding(user, "release-notes");
    expect(versions.value).toBe(versionId(2));
    v2Review = "rejected";
    await services.queryClient.refetchQueries({ type: "active" });
    await waitFor(() => expect(versions.options).toHaveLength(1));
    expect(versions.value).toBe(versionId(1));
    await user.click(within(form).getByRole("button", { name: "추가" }));
    await screen.findByText("release-notes 스킬을 추가했습니다.");
    expect(api.calls.find((call) => call.method === "PUT")?.body).toEqual({
      version_id: versionId(1),
      mode: "required",
      expected_attachment: null,
    });
  });

  test("라이브러리를 읽지 못하면 이유와 다시 시도가 보이고, 다시 읽으면 추가할 수 있다", async () => {
    let failing = true;
    renderAt(`/agents/${AGENT_ID}?tab=skills`, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [SKILLS]: () =>
        failing
          ? apiError(500, "INTERNAL", "boom")
          : json(200, { items: [skill()] }),
      [`GET /v1/agents/${AGENT_ID}/skills`]: () => json(200, { items: [] }),
    });
    const user = await setupUser();
    const section = (
      await screen.findByRole("heading", { level: 2, name: "스킬" })
    ).closest("section") as HTMLElement;
    const retry = await within(section).findByRole(
      "button",
      { name: "다시 시도" },
      { timeout: 15000 },
    );
    // Not an empty choice, which would read as "nothing to add".
    expect(screen.queryByRole("button", { name: "스킬 추가" }) === null).toBe(
      true,
    );
    failing = false;
    await user.click(retry);
    expect(
      await screen.findByRole("button", { name: "스킬 추가" }),
    ).toBeDefined();
  }, 20000);

  test("승인됐어도 서버가 내주지 않는 판은 추가할 버전에 없다", async () => {
    renderAt(`/agents/${AGENT_ID}?tab=skills`, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      ...listed(
        skill({
          versions: [version(1), version(2)],
          attachable_version_ids: [versionId(1)],
        }),
      ),
      [`GET /v1/agents/${AGENT_ID}/skills`]: () => json(200, { items: [] }),
    });
    const { versions } = await adding(await setupUser(), "release-notes");
    expect([...versions.options].map((option) => option.value)).toEqual([
      versionId(1),
    ]);
  });

  test("추가할 수 있는 판이 없는 스킬은 고를 수 없고, 하나도 없으면 그 까닭을 말한다", async () => {
    renderAt(`/agents/${AGENT_ID}?tab=skills`, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      ...listed(
        skill({
          versions: [version(1), version(2, { review: "pending" })],
          attachable_version_ids: [],
        }),
      ),
      [`GET /v1/agents/${AGENT_ID}/skills`]: () => json(200, { items: [] }),
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "스킬 추가" }));
    const form = await screen.findByRole("dialog", { name: "스킬 추가" });
    expect(
      within(form)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["고르세요"]);
    expect(form.textContent).toContain("추가할 수 있는 스킬이 없습니다.");
  });

  test("워크스페이스가 준 스킬은 바꿀 수 없고, 승인된 버전을 골라 이 에이전트에 추가한다", async () => {
    // The attached list answers what the write left.
    let saved = false;
    const { api } = renderAt(`/agents/${AGENT_ID}?tab=skills`, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      ...listed(
        skill({
          versions: [version(1), version(2, { review: "pending" })],
        }),
      ),
      [`GET /v1/agents/${AGENT_ID}/skills`]: () =>
        json(200, {
          items: [
            {
              name: "triage",
              scope: "workspace",
              mode: "required",
              follows: false,
              availability: "ok",
              version: version(1, { name: "triage", source: "github" }),
            },
            ...(saved
              ? [
                  {
                    name: "release-notes",
                    scope: "agent" as const,
                    mode: "required" as const,
                    follows: false,
                    availability: "ok",
                    version: version(1),
                  },
                ]
              : []),
          ],
        }),
      [`PUT /v1/agents/${AGENT_ID}/skills/release-notes`]: () => {
        saved = true;
        return json(200, {
          name: "release-notes",
          scope: "agent",
          agent_id: AGENT_ID,
          attachment: {
            version_id: versionId(1),
            follows: false,
            mode: "required",
          },
          receipt_id: RECEIPT_ID,
        });
      },
    });
    const user = await setupUser();
    const table = await screen.findByRole("table", { name: "스킬" });
    const row = within(table).getAllByRole("row")[1] as HTMLElement;
    expect(
      within(row).getByText(
        "워크스페이스가 정한 것이라 여기서 바꿀 수 없습니다.",
      ),
    ).toBeDefined();
    expect(within(row).queryByRole("button") === null).toBe(true);
    expect(within(row).queryByRole("combobox") === null).toBe(true);
    expect(
      within(row).getByRole("switch", { name: "triage 사용" }),
    ).toHaveProperty("disabled", true);
    const { form } = await adding(user, "release-notes");
    await user.click(within(form).getByRole("button", { name: "추가" }));
    expect(
      await screen.findByText("release-notes 스킬을 추가했습니다."),
    ).toBeDefined();
    expect(api.calls.find((call) => call.method === "PUT")?.body).toEqual({
      version_id: versionId(1),
      mode: "required",
      expected_attachment: null,
    });
    await waitFor(() =>
      expect(within(table).getAllByRole("row")).toHaveLength(3),
    );
  });
});

const SKILL_REPOSITORY_ID = "5f0c2b1a-0000-4000-8000-0000000000aa";
const repositorySkill = () =>
  gitSkill({ skill_repository_id: SKILL_REPOSITORY_ID });

describe("저장소 스킬", () => {
  const filesOf = (shown: SkillVersion): SkillVersionFiles => ({
    version: shown,
    previous_approved: null,
    files: [
      {
        path: "skills/triage/SKILL.md",
        executable: false,
        size_bytes: 32,
        sha256: hex("c", 64),
        text: "---\nname: triage\n---\nTriage.\n",
        change: "added",
        diff: null,
      },
    ],
    removed: [],
    checks: [],
  });

  test("상세는 동기화와 워크스페이스 지정 대신 출처와 저장소 화면으로 가는 링크를 보인다", async () => {
    const { api } = renderAt("/settings/workspace/skills/triage", {
      "GET /v1/auth/me": () => json(200, me()),
      ...listed(repositorySkill()),
    });
    expect(
      await screen.findByRole("heading", { name: "스킬 저장소" }),
    ).toBeDefined();
    expect(
      screen
        .getByRole("link", { name: "저장소 화면 열기" })
        .getAttribute("href"),
    ).toBe(`/settings/workspace/skills/repositories/${SKILL_REPOSITORY_ID}`);
    expect(screen.getByText("skills/triage")).toBeDefined();
    expect(
      screen.getByText(
        "저장소 스킬은 워크스페이스 범위에 지정하지 않습니다. 에이전트의 스킬 화면에서 에이전트마다 지정합니다.",
      ),
    ).toBeDefined();
    expect(
      screen.queryByRole("heading", { name: "GitHub 동기화" }) === null,
    ).toBe(true);
    expect(screen.queryByRole("button", { name: "지정" }) === null).toBe(true);
    // The versions stay, each opening its files, where the current one is
    // rejected.
    expect(screen.getByRole("table", { name: "버전 기록" })).toBeDefined();
    expect(api.calls.some(({ method }) => method !== "GET")).toBe(false);
  });

  test("멤버에게는 저장소 화면으로 가는 링크를 보이지 않는다", async () => {
    renderAt("/settings/workspace/skills/triage", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      ...listed(repositorySkill()),
    });
    expect(
      await screen.findByRole("heading", { name: "스킬 저장소" }),
    ).toBeDefined();
    expect(
      screen.queryByRole("link", { name: "저장소 화면 열기" }) === null,
    ).toBe(true);
  });

  test("승인된 버전 화면은 거절만 두고, 보안 스캔이 알린 변화는 저장소 화면에서 본다고 말한다", async () => {
    const current = version(1, {
      name: "triage",
      source: "github",
      current: true,
      git: repositorySkill().versions[0]?.git ?? null,
    });
    renderAt(`/settings/workspace/skills/triage/versions/${current.id}`, {
      "GET /v1/auth/me": () => json(200, me()),
      ...listed(repositorySkill()),
      [`GET /v1/workspace/skills/versions/${current.id}/files`]: () =>
        json(200, filesOf(current)),
    });
    expect(
      await screen.findByText(
        "저장소 스킬의 버전입니다. 보안 스캔이 알린 변화를 보고 승인하는 일은 저장소 화면의 승인 대기에서 합니다.",
      ),
    ).toBeDefined();
    expect(screen.getByRole("button", { name: "거절" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "승인" }) === null).toBe(true);
    expect(
      screen
        .getByRole("link", { name: "저장소 화면 열기" })
        .getAttribute("href"),
    ).toBe(`/settings/workspace/skills/repositories/${SKILL_REPOSITORY_ID}`);
  });

  test("승인된 버전을 키보드로 거절하면 남는 단추가 없어 초점은 저장소 링크로 간다", async () => {
    let current = version(1, {
      name: "triage",
      source: "github",
      current: true,
      git: repositorySkill().versions[0]?.git ?? null,
    });
    renderAt(`/settings/workspace/skills/triage/versions/${current.id}`, {
      "GET /v1/auth/me": () => json(200, me()),
      ...listed(repositorySkill()),
      [`GET /v1/workspace/skills/versions/${current.id}/files`]: () =>
        json(200, filesOf(current)),
      [`POST /v1/workspace/skills/versions/${current.id}/review`]: () => {
        current = { ...current, review: "rejected", reviewed_by: USER_ID };
        return json(200, { version: current, receipt_id: RECEIPT_ID });
      },
    });
    const user = await setupUser();
    (await screen.findByRole("button", { name: "거절" })).focus();
    await user.keyboard("{Enter}");
    within(await screen.findByRole("dialog"))
      .getByRole("button", { name: "거절" })
      .focus();
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "거절" }) === null).toBe(
        true,
      ),
    );
    const link = screen.getByRole("link", { name: "저장소 화면 열기" });
    await waitFor(() => expect(document.activeElement === link).toBe(true));
  });

  test("목록에 없는 저장소 스킬의 승인된 버전을 키보드로 거절하면 초점은 제목으로 간다", async () => {
    let current = version(1, {
      name: "triage",
      source: "github",
      current: true,
      git: repositorySkill().versions[0]?.git ?? null,
    });
    renderAt(`/settings/workspace/skills/triage/versions/${current.id}`, {
      "GET /v1/auth/me": () => json(200, me()),
      ...listed(),
      [`GET /v1/workspace/skills/versions/${current.id}/files`]: () =>
        json(200, filesOf(current)),
      [`POST /v1/workspace/skills/versions/${current.id}/review`]: () => {
        current = { ...current, review: "rejected", reviewed_by: USER_ID };
        return json(200, { version: current, receipt_id: RECEIPT_ID });
      },
    });
    const user = await setupUser();
    (await screen.findByRole("button", { name: "거절" })).focus();
    await user.keyboard("{Enter}");
    within(await screen.findByRole("dialog"))
      .getByRole("button", { name: "거절" })
      .focus();
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "거절" }) === null).toBe(
        true,
      ),
    );
    expect(
      screen.queryByRole("link", { name: "저장소 화면 열기" }) === null,
    ).toBe(true);
    const title = screen.getByRole("heading", { level: 1 });
    await waitFor(() => expect(document.activeElement === title).toBe(true));
  });

  test("거절을 다시 읽는 사이 다른 곳으로 옮긴 초점은 그대로 둔다", async () => {
    let current = version(1, {
      name: "triage",
      source: "github",
      current: true,
      git: repositorySkill().versions[0]?.git ?? null,
    });
    let posted = false;
    const held: { answer?: () => void } = {};
    renderAt(`/settings/workspace/skills/triage/versions/${current.id}`, {
      "GET /v1/auth/me": () => json(200, me()),
      ...listed(repositorySkill()),
      [`GET /v1/workspace/skills/versions/${current.id}/files`]: () => {
        if (!posted) return json(200, filesOf(current));
        return new Promise<Response>((resolve) => {
          held.answer = () => resolve(json(200, filesOf(current)));
        });
      },
      [`POST /v1/workspace/skills/versions/${current.id}/review`]: () => {
        posted = true;
        current = { ...current, review: "rejected", reviewed_by: USER_ID };
        return json(200, { version: current, receipt_id: RECEIPT_ID });
      },
    });
    const user = await setupUser();
    (await screen.findByRole("button", { name: "거절" })).focus();
    await user.keyboard("{Enter}");
    within(await screen.findByRole("dialog"))
      .getByRole("button", { name: "거절" })
      .focus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(held.answer === undefined).toBe(false));
    await waitFor(() =>
      expect(screen.queryByRole("dialog") === null).toBe(true),
    );
    const crumb = screen.getByRole("link", { name: "triage" });
    crumb.focus();
    held.answer?.();
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "거절" }) === null).toBe(
        true,
      ),
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(document.activeElement === crumb).toBe(true);
  });

  test("목록에 없는 스킬(꺼졌거나 회수된 저장소 스킬)의 거절된 버전에는 승인 단추가 없다", async () => {
    const rejected = version(2, {
      name: "triage",
      source: "github",
      review: "rejected",
      git: repositorySkill().versions[0]?.git ?? null,
    });
    const { api } = renderAt(
      `/settings/workspace/skills/triage/versions/${rejected.id}`,
      {
        "GET /v1/auth/me": () => json(200, me()),
        ...listed(),
        [`GET /v1/workspace/skills/versions/${rejected.id}/files`]: () =>
          json(200, filesOf(rejected)),
      },
    );
    await waitFor(() =>
      expect(
        api.calls.filter(
          ({ path }) =>
            path === "/v1/workspace/skills" ||
            path === `/v1/workspace/skills/versions/${rejected.id}/files`,
        ).length,
      ).toBe(2),
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(screen.queryByRole("button", { name: "승인" }) === null).toBe(true);
  });

  test("목록을 읽지 못하면 승인 단추 대신 읽지 못했다고 말한다", async () => {
    const waiting = version(2, { name: "triage", review: "pending" });
    renderAt(`/settings/workspace/skills/triage/versions/${waiting.id}`, {
      "GET /v1/auth/me": () => json(200, me()),
      [SKILLS]: () => apiError(500, "INTERNAL", "boom"),
      [`GET /v1/workspace/skills/versions/${waiting.id}/files`]: () =>
        json(200, filesOf(waiting)),
    });
    expect(
      await screen.findByRole("button", { name: "다시 시도" }),
    ).toBeDefined();
    expect(screen.queryByRole("button", { name: "승인" }) === null).toBe(true);
    expect(screen.getByRole("button", { name: "거절" })).toBeDefined();
  });

  test("대기 중인 저장소 스킬 버전은 판 화면에서 승인하지 않고, 보안 스캔 결과와 함께 저장소 화면에서 승인한다고 말한다", async () => {
    const waiting = version(2, {
      name: "triage",
      source: "github",
      review: "pending",
      git: repositorySkill().versions[0]?.git ?? null,
    });
    const { api } = renderAt(
      `/settings/workspace/skills/triage/versions/${waiting.id}`,
      {
        "GET /v1/auth/me": () => json(200, me()),
        ...listed(repositorySkill()),
        [`GET /v1/workspace/skills/versions/${waiting.id}/files`]: () =>
          json(200, filesOf(waiting)),
      },
    );
    expect(await screen.findByRole("button", { name: "거절" })).toBeDefined();
    expect(
      screen.getByText(
        "저장소 스킬의 버전입니다. 보안 스캔이 알린 변화를 보고 승인하는 일은 저장소 화면의 승인 대기에서 합니다.",
      ),
    ).toBeDefined();
    await expect(
      screen.findByRole("button", { name: "승인" }, { timeout: 500 }),
    ).rejects.toThrow();
    expect(api.calls.filter(({ method }) => method !== "GET")).toEqual([]);
  });
});

describe("승인 단추와 라이브러리 목록", () => {
  test("목록을 다시 읽다 실패하면 남은 목록으로 승인하지 않고, 다시 읽으면 돌아온다", async () => {
    const waiting = version(2, { review: "pending" });
    let fail = false;
    const { services } = renderAt(
      `/settings/workspace/skills/release-notes/versions/${waiting.id}`,
      {
        "GET /v1/auth/me": () => json(200, me()),
        [SKILLS]: () =>
          fail
            ? apiError(500, "INTERNAL", "boom")
            : json(200, { items: [skill()] }),
        [`GET /v1/workspace/skills/versions/${waiting.id}/files`]: () =>
          json(200, {
            version: waiting,
            previous_approved: version(1),
            files: [],
            removed: [],
            checks: [],
          }),
      },
    );
    expect(await screen.findByRole("button", { name: "승인" })).toBeDefined();
    fail = true;
    void services.queryClient.invalidateQueries({ queryKey: [] });
    const user = await setupUser();
    const retry = await screen.findByRole("button", { name: "다시 시도" });
    expect(screen.queryByRole("button", { name: "승인" }) === null).toBe(true);
    fail = false;
    await user.click(retry);
    expect(await screen.findByRole("button", { name: "승인" })).toBeDefined();
  });
});
