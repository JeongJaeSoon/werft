import { expect, test } from "bun:test";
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

const { renderAt, screen, waitFor } = await appHarness();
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
