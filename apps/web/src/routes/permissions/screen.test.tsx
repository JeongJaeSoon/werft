import { expect, test } from "bun:test";
import { focusManager } from "@tanstack/react-query";
import type {
  PermissionPolicySnapshot,
  WorkspacePermissions,
} from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import {
  apiError,
  json,
  me,
  memberMe,
  USER_ID,
  WORKSPACE_ID,
} from "../../test-support/fake-api.ts";
import { appHarness } from "../../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within, act, cleanup } = await appHarness();
const page = "/settings/workspace/permissions";
const endpoint = "/v1/workspace/permissions";
const current: WorkspacePermissions = {
  revision: 0,
  policy: {
    version: 1,
    workspace_id: WORKSPACE_ID,
    groups: [],
    roles: [],
    assignments: [],
  },
  matrix: [
    {
      action: "session.submit",
      roles: ["admin", "member"],
      scope: "sessions:write",
      check: "scope",
      assignable: true,
      primary_owner: false,
      outside_share: false,
      agent_admin: false,
    },
  ],
  users: [{ id: USER_ID, name: "Ada", role: "member" }],
  teams: [],
};
const routes = {
  "GET /v1/auth/me": () => json(200, me()),
  [`GET ${endpoint}`]: () => json(200, current),
};

test("a member following a direct link never requests the directory", async () => {
  const { api } = renderAt(page, {
    ...routes,
    "GET /v1/auth/me": () => json(200, memberMe()),
  });
  await screen.findByText("찾을 수 없는 화면입니다");
  expect(screen.queryByRole("link", { name: "역할과 권한" })).toBeNull();
  expect(api.calls.some((c) => c.path === endpoint)).toBe(false);
});

test("what a team member may do inside their agent is conditional in the table, not unset", async () => {
  const read = (action: "usage.agent_read" | "usage.people_read") => ({
    action,
    roles: ["admin" as const],
    scope: null,
    check: "role" as const,
    assignable: false,
    primary_owner: false,
    outside_share: false,
    agent_admin: false,
    agent_inside: action === "usage.agent_read",
  });
  renderAt(page, {
    ...routes,
    [`GET ${endpoint}`]: () =>
      json(200, {
        ...current,
        matrix: [read("usage.agent_read"), read("usage.people_read")],
      }),
  });
  const cells = async (name: RegExp) =>
    within(await screen.findByRole("row", { name }))
      .getAllByRole("cell")
      .slice(1)
      // A stacked phone row writes the column name from data-label.
      .map((cell) => `${cell.getAttribute("data-label")}${cell.textContent}`);
  expect(await cells(/usage\.agent_read/)).toEqual([
    "어드민허용",
    "구성원대상 확인",
    "에이전트 관리자대상 확인",
    "할당고정",
  ]);
  expect(await cells(/usage\.people_read/)).toEqual([
    "어드민허용",
    "구성원미지정",
    "에이전트 관리자—",
    "할당고정",
  ]);
});

test("each member's agent usage reads as the table does, whatever their place by an agent", async () => {
  const user = await setupUser();
  const users = ["Agent admin", "Team member", "Bystander"].map((name) => ({
    id: crypto.randomUUID(),
    name,
    role: "member" as const,
  }));
  renderAt(page, {
    ...routes,
    [`GET ${endpoint}`]: () => json(200, { ...current, users }),
    ...Object.fromEntries(
      users.map(({ id }) => [
        `GET /v1/members/${id}/permissions`,
        () =>
          json(200, {
            user_id: id,
            role: "member",
            revision: current.revision,
            permissions: [
              {
                action: "usage.agent_read",
                result: "conditional",
                sources: [],
              },
              { action: "usage.people_read", result: "unset", sources: [] },
            ],
          }),
      ]),
    ),
  });
  await user.click(await screen.findByRole("tab", { name: "구성원별 권한" }));
  for (const { id } of users) {
    await user.selectOptions(
      await screen.findByRole("combobox", { name: "구성원" }),
      id,
    );
    const shown = async (title: string) =>
      (await screen.findByText(title)).closest('[data-slot="setting-row"]')
        ?.textContent;
    expect(await shown("에이전트 사용량 보기")).toContain("대상 확인");
    expect(await shown("사용자별 사용량 보기")).toContain("미지정");
  }
});

test("an administrator reviews a personal denial before saving only the reviewed document and revision", async () => {
  const user = await setupUser();
  let saved: PermissionPolicySnapshot | null = null;
  const { api } = renderAt(page, {
    ...routes,
    [`GET ${endpoint}`]: () => json(200, { ...current, ...saved }),
    [`POST ${endpoint}/preview`]: async (request) => {
      const { document, revision } = (await request.json()) as {
        document: PermissionPolicySnapshot["policy"];
        revision: number;
      };
      return json(200, {
        revision,
        policy: document,
        changes: [
          { section: "assignments", change: "add", id: `user:${USER_ID}` },
        ],
      });
    },
    [`PUT ${endpoint}`]: async (request) => {
      const body = (await request.json()) as PermissionPolicySnapshot;
      saved = { ...body, revision: 1 };
      return json(200, saved);
    },
  });
  await user.click(await screen.findByRole("tab", { name: "할당" }));
  await user.selectOptions(
    await screen.findByRole("combobox", { name: "세션에 글 보내기" }),
    "deny",
  );
  await user.click(await screen.findByRole("button", { name: "변경 검토" }));
  const save = await screen.findByRole("button", { name: "저장" });
  expect(api.calls.some((c) => c.method === "PUT")).toBe(false);
  await user.click(await screen.findByText(/구성원 · Ada/));
  await screen.findByText("세션에 글 보내기 · 거부");
  await user.click(save);
  await screen.findByText("권한을 저장했습니다.");
  expect(api.calls.find((c) => c.method === "PUT")?.body).toEqual({
    revision: 0,
    policy: {
      ...current.policy,
      assignments: [
        {
          target: { kind: "user", id: USER_ID },
          groups: [],
          roles: [],
          permissions: [{ action: "session.submit", effect: "deny" }],
        },
      ],
    },
  });
  await waitFor(() =>
    expect(
      api.calls.filter((c) => c.path === "/v1/auth/me").length,
    ).toBeGreaterThan(1),
  );
});

test("a team assignment keeps multiple roles and groups and removes deleted references before review", async () => {
  const user = await setupUser();
  const team = { id: crypto.randomUUID(), name: "Reviewers" };
  const groups = ["Readers", "Writers"].map((name) => ({
    id: crypto.randomUUID(),
    name,
    permissions: [],
  }));
  const roles = ["Operations", "Support"].map((name) => ({
    id: crypto.randomUUID(),
    name,
    groups: groups.map((g) => g.id),
    permissions: [],
  }));
  const { api } = renderAt(page, {
    ...routes,
    [`GET ${endpoint}`]: () =>
      json(200, {
        ...current,
        teams: [team],
        policy: { ...current.policy, roles, groups },
      }),
    [`POST ${endpoint}/preview`]: async (request) => {
      const { document } = (await request.json()) as {
        document: PermissionPolicySnapshot["policy"];
      };
      return json(200, {
        revision: 0,
        policy: document,
        changes: [
          { section: "assignments", id: `team:${team.id}`, change: "add" },
        ],
      });
    },
  });
  await user.click(await screen.findByRole("tab", { name: "할당" }));
  await user.selectOptions(
    screen.getByRole("combobox", { name: "대상" }),
    `team:${team.id}`,
  );
  for (const { name } of [...roles, ...groups])
    await user.click(screen.getByRole("checkbox", { name }));
  await user.click(screen.getByRole("tab", { name: "역할과 그룹" }));
  await user.selectOptions(
    screen.getByRole("combobox", { name: "역할과 그룹" }),
    "groups",
  );
  await user.click(screen.getByRole("button", { name: "삭제" }));
  await user.click(screen.getByRole("button", { name: "변경 검토" }));
  await user.click(await screen.findByText(/팀 · Reviewers/));
  expect(
    api.calls.find((c) => c.path.endsWith("/preview"))?.body,
  ).toMatchObject({
    document: {
      groups: groups.slice(1),
      roles: roles.map((r) => ({ ...r, groups: [groups[1]?.id] })),
      assignments: [
        {
          target: { kind: "team", id: team.id },
          roles: roles.map((r) => r.id),
          groups: [groups[1]?.id],
        },
      ],
    },
  });
  expect(screen.queryByText("Readers")).toBeNull();
  await screen.findByText("Support");
  await screen.findByText("Writers");
});

test("a denial of the primary owner is refused in its own words", async () => {
  const user = await setupUser();
  renderAt(page, {
    ...routes,
    [`POST ${endpoint}/preview`]: () =>
      apiError(400, "BAD_REQUEST", "Refused", false, {
        reason_code: "primary_owner_denied",
      }),
  });
  await user.click(await screen.findByRole("tab", { name: "할당" }));
  await user.selectOptions(
    await screen.findByRole("combobox", { name: "세션에 글 보내기" }),
    "deny",
  );
  await user.click(await screen.findByRole("button", { name: "변경 검토" }));
  await screen.findByText(
    /프라이머리 오너에게는 거부를 직접 지정할 수 없습니다/,
  );
});

const submitChoice = () =>
  screen.findByRole<HTMLSelectElement>("combobox", {
    name: "세션에 글 보내기",
  });

test("a failed read again leaves the draft on screen under an alert; a failed first read has nothing to keep", async () => {
  const user = await setupUser();
  let failing = false;
  const read = () =>
    failing
      ? apiError(503, "DEPENDENCY_UNAVAILABLE", "down", true)
      : json(200, current);
  renderAt(page, { ...routes, [`GET ${endpoint}`]: read });
  await user.click(await screen.findByRole("tab", { name: "할당" }));
  await user.selectOptions(await submitChoice(), "deny");
  failing = true;
  focusManager.setFocused(false);
  focusManager.setFocused(true);
  await screen.findByText("불러오지 못했습니다");
  expect(screen.queryByText(/DEPENDENCY_UNAVAILABLE/)).toBeNull();
  focusManager.setFocused(undefined);
  expect((await submitChoice()).value).toBe("deny");
  screen.getByText("저장하지 않은 변경이 있습니다.");
  cleanup();

  renderAt(page, { ...routes, [`GET ${endpoint}`]: read });
  await screen.findByText(/DEPENDENCY_UNAVAILABLE/);
  expect(screen.queryByRole("tab", { name: "할당" })).toBeNull();
});

test("leaving asks only while an edit or an import is unsaved, and staying keeps it", async () => {
  const user = await setupUser();
  const { history } = renderAt(page, {
    ...routes,
    [`POST ${endpoint}/preview`]: async (request) => {
      const { document, revision } = (await request.json()) as {
        document: PermissionPolicySnapshot["policy"];
        revision: number;
      };
      return json(200, {
        revision,
        policy: document,
        changes: [
          { section: "assignments", change: "add", id: `user:${USER_ID}` },
        ],
      });
    },
    [`PUT ${endpoint}`]: async (request) =>
      json(200, {
        ...((await request.json()) as PermissionPolicySnapshot),
        revision: 1,
      }),
  });
  const leave = () => act(async () => history.push("/settings"));
  const asked = () => screen.queryByRole("dialog");
  const answer = async (name: string) =>
    user.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name }),
    );
  const at = () => history.location.pathname;
  const comeBack = () => act(async () => history.push(page));

  await screen.findByRole("tab", { name: "할당" });
  await leave();
  expect(at()).not.toBe(page);

  await comeBack();
  await user.click(await screen.findByRole("button", { name: "가져오기" }));
  await leave();
  expect(at()).not.toBe(page);

  await comeBack();
  await user.click(await screen.findByRole("button", { name: "가져오기" }));
  await user.type(
    await screen.findByRole("textbox", { name: /JSON/ }),
    "version: 1",
  );
  await leave();
  await answer("나가기");
  await waitFor(() => expect(at()).not.toBe(page));

  await comeBack();
  await user.click(await screen.findByRole("tab", { name: "할당" }));
  await user.selectOptions(await submitChoice(), "deny");
  await leave();
  await answer("계속 쓰기");
  await waitFor(() => expect(asked()).toBeNull());
  expect(at()).toBe(page);
  expect((await submitChoice()).value).toBe("deny");

  await user.click(screen.getByRole("button", { name: "변경 검토" }));
  await user.click(await screen.findByRole("button", { name: "저장" }));
  await screen.findByText("권한을 저장했습니다.");
  await leave();
  expect(asked()).toBeNull();
  expect(at()).not.toBe(page);
});

test("a stale import never sends a replacement", async () => {
  const user = await setupUser();
  const { api } = renderAt(page, {
    ...routes,
    [`POST ${endpoint}/preview`]: () =>
      apiError(409, "REVISION_CONFLICT", "Review again"),
  });
  await user.click(await screen.findByRole("button", { name: "가져오기" }));
  await user.type(
    await screen.findByRole("textbox", { name: /JSON/ }),
    "version: 1",
  );
  await user.click(screen.getByRole("button", { name: "변경 검토" }));
  await screen.findByText(/다른 곳에서 권한이 바뀌었습니다/);
  expect(api.calls.some((c) => c.method === "PUT")).toBe(false);
});
