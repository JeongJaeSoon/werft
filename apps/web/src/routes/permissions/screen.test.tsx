import { expect, test } from "bun:test";
import { focusManager } from "@tanstack/react-query";
import type {
  EffectivePermissions,
  PermissionPolicy,
  PermissionPolicySnapshot,
  PermissionPreview,
  WorkspacePermissions,
} from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { atWidth } from "../../test-support/at-width.ts";
import {
  apiError,
  json,
  me,
  memberMe,
  USER_ID,
  WORKSPACE_ID,
} from "../../test-support/fake-api.ts";
import { appHarness } from "../../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within, act } = await appHarness();
const page = "/settings/workspace/permissions";
const endpoint = "/v1/workspace/permissions";
const uuid = () => crypto.randomUUID();
const OWNER_ID = uuid();
const LEFT_ID = uuid();
const TEAM_ID = uuid();

type Row = WorkspacePermissions["matrix"][number];
const row = (over: Partial<Row>): Row => ({
  action: "session.submit",
  roles: ["admin", "member"],
  scope: null,
  check: "role",
  assignable: false,
  primary_owner: false,
  outside_share: false,
  agent_admin: false,
  ...over,
});
const empty: PermissionPolicy = {
  version: 1,
  workspace_id: WORKSPACE_ID,
  groups: [],
  roles: [],
  assignments: [],
};
const current: WorkspacePermissions = {
  revision: 0,
  policy: empty,
  matrix: [
    row({ scope: "sessions:write", check: "scope", assignable: true }),
    row({ action: "agent.create", assignable: true }),
    row({ action: "member.manage", roles: ["admin"] }),
  ],
  users: [
    { id: USER_ID, name: "Ada", email: "ada@example.com", role: "member" },
    {
      id: OWNER_ID,
      name: "Olive",
      email: "olive@example.com",
      role: "admin",
      primary_owner: true,
    },
  ],
  teams: [{ id: TEAM_ID, name: "Reviewers" }],
};

type Group = PermissionPolicy["groups"][number];
type Assignment = PermissionPolicy["assignments"][number];
const assigned = (
  target: Assignment["target"],
  over: Partial<Assignment> = {},
): Assignment => ({ target, roles: [], groups: [], permissions: [], ...over });
const ada = { kind: "user", id: USER_ID } as const;
const deny = [{ action: "session.submit", effect: "deny" }] as const;

/** What the server answers a review with: the entries that differ. */
function changes(from: PermissionPolicy, to: PermissionPolicy) {
  return (["groups", "roles", "assignments"] as const).flatMap((section) => {
    const byId = (policy: PermissionPolicy) =>
      new Map(
        policy[section].map((entry) => [
          "target" in entry
            ? `${entry.target.kind}:${entry.target.id}`
            : entry.id,
          JSON.stringify(entry),
        ]),
      );
    const [before, after] = [byId(from), byId(to)];
    return [...new Set([...before.keys(), ...after.keys()])]
      .filter((id) => before.get(id) !== after.get(id))
      .map((id) => ({
        section,
        id,
        change: !before.has(id)
          ? ("add" as const)
          : after.has(id)
            ? ("edit" as const)
            : ("remove" as const),
      }));
  });
}

type Handlers = Parameters<typeof renderAt>[1];

/** A workspace whose saved policy moves with each save. */
function serve(over: Partial<WorkspacePermissions> = {}, handlers = {}) {
  let state: WorkspacePermissions = { ...current, ...over };
  return {
    "GET /v1/auth/me": () => json(200, me()),
    [`GET ${endpoint}`]: () => json(200, state),
    [`POST ${endpoint}/preview`]: async (request: Request) => {
      const { document, revision } = (await request.json()) as {
        document: PermissionPolicy | string;
        revision: number;
      };
      const policy =
        typeof document === "string"
          ? (JSON.parse(document) as PermissionPolicy)
          : document;
      return json(200, {
        revision,
        policy,
        changes: changes(state.policy, policy),
      } satisfies PermissionPreview);
    },
    [`PUT ${endpoint}`]: async (request: Request) => {
      const body = (await request.json()) as PermissionPolicySnapshot;
      state = { ...state, ...body, revision: state.revision + 1 };
      return json(200, { revision: state.revision, policy: state.policy });
    },
    ...handlers,
  } satisfies Handlers;
}

const tab = async (name: string) =>
  (await setupUser()).click(await screen.findByRole("tab", { name }));
const press = async (name: string | RegExp, inside?: HTMLElement) =>
  (await setupUser()).click(
    await (inside ? within(inside) : screen).findByRole("button", { name }),
  );
const effect = (name: string) => screen.findByRole("group", { name });
const denied = async () =>
  within(await effect("세션에 글 보내기"))
    .getByRole("button", { name: "거부" })
    .getAttribute("aria-pressed");
const saves = (api: { calls: { method: string; body?: unknown }[] }) =>
  api.calls.filter(({ method }) => method === "PUT");
const wide = (run: () => Promise<void>) => () => atWidth(1200, run);
const withDenial = {
  policy: { ...empty, assignments: [assigned(ada)] },
};
/** Opens the page on Ada's assignment and denies one action. */
async function denyAda() {
  await tab("역할 지정");
  await press("거부", await effect("세션에 글 보내기"));
}

test("a member following a direct link never requests the directory", async () => {
  const { api } = renderAt(
    page,
    serve({}, { "GET /v1/auth/me": () => json(200, memberMe()) }),
  );
  await screen.findByText("찾을 수 없는 화면입니다");
  expect(screen.queryByRole("link", { name: "역할과 권한" }) === null).toBe(
    true,
  );
  expect(api.calls.some((c) => c.path === endpoint)).toBe(false);
});

test("the page keeps its title while it loads and when it cannot", async () => {
  let answer = (_: Response) => {};
  renderAt(
    page,
    serve(
      {},
      {
        [`GET ${endpoint}`]: () =>
          new Promise<Response>((resolve) => {
            answer = resolve;
          }),
      },
    ),
  );
  await screen.findByRole("heading", { name: "역할과 권한" });
  expect(screen.queryByRole("tab") === null).toBe(true);
  await act(async () =>
    answer(apiError(503, "DEPENDENCY_UNAVAILABLE", "down", true)),
  );
  await screen.findByRole("button", { name: "다시 시도" });
  expect(document.body.textContent).not.toContain("DEPENDENCY_UNAVAILABLE");
  screen.getByRole("heading", { name: "역할과 권한" });
});

test("what a team member may do inside their agent is conditional in the table, not refused", async () => {
  const read = (action: "usage.agent_read" | "usage.people_read") =>
    row({
      action,
      roles: ["admin"],
      agent_inside: action === "usage.agent_read",
    });
  renderAt(
    page,
    serve({ matrix: [read("usage.agent_read"), read("usage.people_read")] }),
  );
  const cells = async (name: RegExp) =>
    within(await screen.findByRole("row", { name }))
      .getAllByRole("cell")
      .slice(1)
      .map((cell) => cell.textContent);
  expect(await cells(/usage\.agent_read/)).toEqual([
    "허용",
    "그때 확인",
    "그때 확인",
    "고정",
  ]);
  expect(await cells(/usage\.people_read/)).toEqual([
    "허용",
    "권한 없음",
    "—",
    "고정",
  ]);
});

test("the matrix says what each role starts with, quietly where it has nothing, and keeps the last column on a phone", async () => {
  const rows = [
    [row({ scope: "sessions:write", check: "scope" }), "공유된 것만", false],
    [row({ action: "session.read", check: "resource" }), "그때 확인", false],
    [row({ action: "workspace.read", check: "resource" }), "허용", false],
    [row({ action: "mcp.use", check: "unavailable" }), "사용 불가", true],
    [row({ action: "member.manage", roles: ["admin"] }), "권한 없음", true],
  ] as const;
  renderAt(page, serve({ matrix: rows.map(([entry]) => entry) }));
  const table = await screen.findByRole("table", { name: "기본 권한" });
  expect(
    within(table)
      .getAllByRole("columnheader")
      .map((head) => head.getAttribute("data-ratio")),
  ).toEqual(["3", "1", "1", "1", "0"]);
  for (const [{ action }, text, quiet] of rows) {
    const cells = within(
      screen.getByRole("row", {
        name: new RegExp(action.replace(".", "\\.")),
      }),
    ).getAllByRole("cell");
    const member = cells[2];
    expect(member?.textContent).toBe(text);
    expect(member?.querySelector(".text-subtle-foreground") === null).toBe(
      !quiet,
    );
    expect(cells.map((cell) => cell.hasAttribute("data-keep"))).toEqual([
      false,
      false,
      false,
      false,
      true,
    ]);
  }
});

test("the matrix groups actions by area, finds them, and says when nothing matches", async () => {
  const user = await setupUser();
  renderAt(page, serve());
  const table = await screen.findByRole("table", { name: "기본 권한" });
  const area = within(table).getByRole("button", { name: /^세션/ });
  expect(area.getAttribute("aria-expanded")).toBe("true");
  await user.click(area);
  expect(
    within(table).queryByRole("row", { name: /session\.submit/ }) === null,
  ).toBe(true);

  // An area or a search opens what it finds, folded or not.
  const areas = screen.getByRole("combobox", { name: "영역" });
  await user.selectOptions(areas, "session");
  screen.getByRole("row", { name: /session\.submit/ });
  expect(screen.queryByRole("row", { name: /member\.manage/ }) === null).toBe(
    true,
  );
  await user.selectOptions(areas, "");
  await user.type(
    screen.getByRole("searchbox", { name: "동작 찾기" }),
    "session.submit",
  );
  screen.getByRole("row", { name: /session\.submit/ });
  expect(screen.queryByRole("row", { name: /member\.manage/ }) === null).toBe(
    true,
  );
  await user.selectOptions(
    screen.getByRole("combobox", { name: "역할 지정" }),
    "locked",
  );
  await screen.findByText("맞는 동작이 없습니다.");
  await press("거르기 지우기");
  screen.getByRole("row", { name: /member\.manage/ });
});

test(
  "an administrator reviews a personal denial before saving only the reviewed document and revision",
  wide(async () => {
    const { api } = renderAt(page, serve());
    await tab("역할 지정");
    await screen.findByText(
      "역할을 지정한 구성원이나 팀이 없습니다. 모두 기본 권한을 따릅니다.",
    );
    const user = await setupUser();
    await press("구성원·팀 추가");
    const dialog = await screen.findByRole("dialog");
    const add = within(dialog).getByRole("button", { name: "추가" });
    expect(add.getAttribute("aria-disabled")).toBe("true");
    await user.type(within(dialog).getByRole("searchbox"), "ada@");
    expect(within(dialog).getAllByRole("radio")).toHaveLength(1);
    await user.click(within(dialog).getByRole("radio", { name: /Ada/ }));
    await user.click(add);
    await press("거부", await effect("세션에 글 보내기"));
    await press("변경 검토");
    const heading = await screen.findByRole("heading", { name: "변경 검토" });
    await waitFor(() => expect(document.activeElement === heading).toBe(true));
    const card = screen.getByRole("table", { name: "Ada, 추가" });
    within(card).getByRole("row", { name: /세션에 글 보내기.*거부/ });
    expect(saves(api)).toHaveLength(0);
    await press("저장");
    // Said once, in the toast.
    await screen.findByText("권한을 저장했습니다.");
    expect(saves(api).map(({ body }) => body)).toEqual([
      {
        revision: 0,
        policy: {
          ...empty,
          assignments: [assigned(ada, { permissions: [...deny] })],
        },
      },
    ]);
    await waitFor(() =>
      expect(
        api.calls.filter((c) => c.path === "/v1/auth/me").length,
      ).toBeGreaterThan(1),
    );
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("role")).toBe("tab"),
    );
  }),
);

test(
  "a team keeps several roles and groups, and deleting a group takes it out of everything that names it",
  wide(async () => {
    const user = await setupUser();
    const groups = ["Readers", "Writers"].map((name) => ({
      id: uuid(),
      name,
      permissions: [],
    }));
    const roles = ["Operations", "Support"].map((name) => ({
      id: uuid(),
      name,
      groups: groups.map(({ id }) => id),
      permissions: [],
    }));
    const team = { kind: "team", id: TEAM_ID } as const;
    const { api } = renderAt(
      page,
      serve({
        policy: { ...empty, roles, groups, assignments: [assigned(team)] },
      }),
    );
    await tab("역할 지정");
    // Each set of checkboxes is a named group.
    const set = (name: string) => screen.findByRole("group", { name });
    for (const { name } of roles)
      await user.click(
        within(await set("역할")).getByRole("checkbox", { name }),
      );
    for (const { name } of groups)
      await user.click(
        within(await set("권한 그룹")).getByRole("checkbox", { name }),
      );
    await tab("역할과 그룹");
    await press(/^권한 그룹/);
    const remove = await screen.findByRole("button", { name: "삭제" });
    expect(remove.className).toContain("text-destructive");
    await user.click(remove);
    await press("변경 검토");
    await screen.findByRole("table", { name: "Reviewers, 수정" });
    expect(
      api.calls.find((c) => c.path.endsWith("/preview"))?.body,
    ).toMatchObject({
      document: {
        groups: groups.slice(1),
        roles: roles.map((role) => ({ ...role, groups: [groups[1]?.id] })),
        assignments: [
          {
            target: team,
            roles: roles.map(({ id }) => id),
            groups: [groups[1]?.id],
          },
        ],
      },
    });
  }),
);

test(
  "a new role without a name is not sent to review; the keyboard goes to its name",
  wide(async () => {
    const { api } = renderAt(page, serve());
    await tab("역할과 그룹");
    await screen.findByText("역할이 없습니다.");
    await press(/^권한 그룹/);
    await screen.findByText("권한 그룹이 없습니다.");
    await press(/^역할 0/);
    await press("새 역할");
    // In the list it is called what it is; its missing name is not an error yet.
    within(within(screen.getByRole("table")).getByRole("button")).getByText(
      "새 역할",
    );
    expect(screen.queryByText("이름을 입력하세요.") === null).toBe(true);
    await tab("권한표");
    await press("변경 검토");
    await screen.findByText("이름을 입력하세요.");
    const name = screen.getByRole("textbox", { name: "이름" });
    expect(document.activeElement === name).toBe(true);
    expect(name.getAttribute("aria-invalid")).toBe("true");
    expect(api.calls.some((c) => c.path.endsWith("/preview"))).toBe(false);
    await (await setupUser()).type(name, "Operators");
    await press("변경 검토");
    await screen.findByText("Operators");
  }),
);

test("where there is no room the picked entry opens over the list and hands the keyboard back", () =>
  atWidth(400, async () => {
    const user = await setupUser();
    renderAt(page, serve(withDenial));
    await tab("역할 지정");
    const table = await screen.findByRole("table");
    await user.click(within(table).getByRole("button", { name: "Ada" }));
    const sheet = await screen.findByRole("dialog");
    await press(
      "거부",
      within(sheet).getByRole("group", { name: "세션에 글 보내기" }),
    );
    await press("닫기", sheet);
    await waitFor(() =>
      expect(screen.queryByRole("dialog") === null).toBe(true),
    );
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("aria-label")).toBe("Ada"),
    );
    screen.getByText("저장하지 않은 변경이 있습니다.");
  }));

test(
  "the primary owner takes a role that denies, but no denial of their own",
  wide(async () => {
    const user = await setupUser();
    const role = {
      id: uuid(),
      name: "Quiet",
      groups: [],
      permissions: [...deny],
    };
    const owner = { kind: "user", id: OWNER_ID } as const;
    const { api } = renderAt(
      page,
      serve({
        policy: { ...empty, roles: [role], assignments: [assigned(owner)] },
      }),
    );
    await tab("역할 지정");
    const submit = within(await effect("세션에 글 보내기"));
    const off = submit.getByRole<HTMLButtonElement>("button", { name: "거부" });
    expect(off.disabled).toBe(true);
    expect(
      document.getElementById(off.getAttribute("aria-describedby") ?? "")
        ?.textContent,
    ).toBe("프라이머리 오너에게는 거부를 직접 정할 수 없습니다.");
    expect(
      submit.getByRole<HTMLButtonElement>("button", { name: "허용" }).disabled,
    ).toBe(false);
    await user.click(screen.getByRole("checkbox", { name: "Quiet" }));
    await press("변경 검토");
    await press("저장");
    await screen.findByText("권한을 저장했습니다.");
    expect(saves(api)[0]?.body).toMatchObject({
      policy: { assignments: [{ target: owner, roles: [role.id] }] },
    });
  }),
);

test(
  "an inactive member keeps their name, is found on their own, and losing their denial asks first",
  wide(async () => {
    const left = { kind: "user", id: LEFT_ID } as const;
    renderAt(
      page,
      serve({
        policy: {
          ...empty,
          assignments: [
            assigned(ada),
            assigned(left, { permissions: [...deny] }),
          ],
        },
        inactive_targets: [
          { target: left, name: "Lee", email: "lee@example.com" },
        ],
      }),
    );
    await tab("역할 지정");
    await press("비활성만 보기");
    const table = screen.getByRole("table");
    expect(within(table).queryByText("Ada") === null).toBe(true);
    within(table).getByRole("row", { name: /Lee.*lee@example\.com.*비활성/ });
    await press("지정한 역할 삭제");
    const dialog = await screen.findByRole("dialog");
    within(dialog).getByText(/Lee에 지정한 역할을 삭제할까요/);
    await press("지정한 역할 삭제", dialog);
    // The filter has nothing left to show, so everyone is back.
    await within(await screen.findByRole("table")).findByText("Ada");
    expect(screen.queryByText("Lee") === null).toBe(true);
  }),
);

test(
  "an older server names no inactive target and no email, and its policy still opens",
  wide(async () => {
    renderAt(
      page,
      serve({
        users: [{ id: USER_ID, name: "Ada", role: "member" }],
        policy: {
          ...empty,
          assignments: [assigned({ kind: "user", id: LEFT_ID })],
        },
      }),
    );
    await tab("역할 지정");
    within(await screen.findByRole("table")).getByText("비활성 구성원이나 팀");
  }),
);

const lines = () =>
  within(screen.getByRole("table"))
    .getAllByRole("row")
    .slice(1)
    .map((line) => {
      const [first, ...cells] = within(line).getAllByRole("cell");
      return {
        name: within(first as HTMLElement)
          .getByRole("button")
          .getAttribute("aria-label"),
        phone: first?.querySelector("[data-slot=table-summary]")?.textContent,
        cells: cells.map((cell) => cell.textContent),
        picked: line.getAttribute("aria-current"),
        selected: line.hasAttribute("data-selected"),
        mark: first?.querySelector("[data-slot=badge]")?.textContent,
      };
    });

test(
  "the list of roles and groups says what each one holds and where it is used, and marks what the draft did",
  wide(async () => {
    const user = await setupUser();
    const allow = { action: "agent.create", effect: "allow" } as const;
    const [readers, writers, others] = ["Readers", "Writers", "Writers"].map(
      (name, index) => ({
        id: uuid(),
        name,
        permissions: index === 1 ? [allow] : [],
      }),
    ) as [Group, Group, Group];
    const quiet = {
      id: uuid(),
      name: "Quiet",
      groups: [readers.id, writers.id],
      permissions: [allow, ...deny],
    };
    const support = {
      id: uuid(),
      name: "Support",
      groups: [],
      permissions: [],
    };
    renderAt(
      page,
      serve({
        policy: {
          ...empty,
          groups: [readers, writers, others],
          roles: [quiet, support],
          assignments: [
            assigned(ada, { roles: [quiet.id], groups: [readers.id] }),
            assigned({ kind: "team", id: TEAM_ID }, { roles: [quiet.id] }),
          ],
        },
      }),
    );
    // Two of one name are told apart by the end of their id.
    const one = `Writers · ${writers.id.slice(-8)}`;
    const two = `Writers · ${others.id.slice(-8)}`;
    const rules = "거부: 세션에 글 보내기 · 허용: 에이전트 만들기";
    await tab("역할과 그룹");
    await screen.findByRole("table");
    expect(lines()).toEqual([
      {
        name: "Quiet",
        phone: `Readers, ${one} · ${rules} · 2`,
        cells: [`Readers, ${one}`, rules, "2"],
        picked: "true",
        selected: true,
        mark: undefined,
      },
      {
        name: "Support",
        phone: "0",
        cells: ["—", "—", "0"],
        picked: null,
        selected: false,
        mark: undefined,
      },
    ]);

    // The editor follows the picked one.
    const readersBox = () => screen.getByRole("checkbox", { name: "Readers" });
    await press("Support");
    screen.getByRole("heading", { name: "Support" });
    expect(lines().map(({ picked }) => picked)).toEqual([null, "true"]);
    expect(readersBox().getAttribute("aria-checked")).toBe("false");
    await press("Quiet");
    expect(readersBox().getAttribute("aria-checked")).toBe("true");
    await user.click(readersBox());
    expect(lines().map(({ cells, mark }) => [cells[0], mark])).toEqual([
      [one, "수정"],
      ["—", undefined],
    ]);
    await press("Support");
    await press("삭제");
    expect(lines().map(({ name }) => name)).toEqual(["Quiet"]);

    await press(/^권한 그룹/);
    expect(lines().map(({ name, cells }) => [name, ...cells])).toEqual([
      ["Readers", "—", "1"],
      [one, "허용: 에이전트 만들기", "1"],
      [two, "—", "0"],
    ]);
    await press(two);
    await press("삭제");
    await press("변경 검토");
    within(await screen.findByRole("table", { name: "Quiet, 수정" })).getByRole(
      "row",
      { name: /^권한 그룹/ },
    );
    const red = (name: string) =>
      screen
        .getAllByRole("region", { name })[0]
        ?.querySelector("[data-slot=badge]")
        ?.className.includes("tone-danger");
    expect(red("Quiet, 수정")).toBe(false);
    expect(red("Support, 삭제")).toBe(true);
    expect(red(`${two}, 삭제`)).toBe(true);
  }),
);

test(
  "the list of assignments says who, what and whether they are active, and narrows to people or teams",
  wide(async () => {
    const user = await setupUser();
    const left = { kind: "user", id: LEFT_ID } as const;
    const role = { id: uuid(), name: "Quiet", groups: [], permissions: [] };
    const group = { id: uuid(), name: "Readers", permissions: [] };
    renderAt(
      page,
      serve({
        policy: {
          ...empty,
          groups: [group],
          roles: [role],
          assignments: [
            assigned(ada, {
              roles: [role.id],
              groups: [group.id],
              permissions: [
                { action: "session.submit", effect: "deny" },
                { action: "agent.create", effect: "deny" },
                { action: "session.read", effect: "allow" },
              ],
            }),
            assigned(
              { kind: "team", id: TEAM_ID },
              {
                roles: [role.id],
                permissions: [{ action: "agent.create", effect: "allow" }],
              },
            ),
            assigned(left),
          ],
        },
        inactive_targets: [
          { target: left, name: "Lee", email: "lee@example.com" },
        ],
      }),
    );
    await tab("역할 지정");
    await screen.findByRole("table");
    expect(lines().map(({ name, cells }) => [name, ...cells])).toEqual([
      ["Ada", "ada@example.com", "Quiet, Readers", "거부 2 · 허용 1", "활성"],
      ["Reviewers", "—", "Quiet", "허용 1", "활성"],
      ["Lee", "lee@example.com", "—", "—", "비활성"],
    ]);
    await press("Lee");
    expect(lines().map(({ picked }) => picked)).toEqual([null, null, "true"]);
    const only = screen.getByRole("combobox", { name: "구성원·팀" });
    await user.selectOptions(only, "team");
    expect(lines().map(({ name }) => name)).toEqual(["Reviewers"]);
    await user.selectOptions(only, "user");
    expect(lines().map(({ name }) => name)).toEqual(["Ada", "Lee"]);
  }),
);

test(
  "someone active loses their denial without a question, and only who has no assignment is offered",
  wide(async () => {
    renderAt(page, serve(withDenial));
    await denyAda();
    expect(screen.queryByText(/비활성 구성원이나 팀이/) === null).toBe(true);
    await press("구성원·팀 추가");
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog)
        .getAllByRole("radio")
        .map((radio) => radio.closest("[data-slot=field]")?.textContent),
    ).toEqual([
      expect.stringMatching(/Olive.*olive@example\.com$/),
      expect.stringMatching(/Reviewers팀$/),
    ]);
    await press("취소", dialog);
    await waitFor(() =>
      expect(screen.queryByRole("dialog") === null).toBe(true),
    );
    await press("지정한 역할 삭제");
    await screen.findByText(/^역할을 지정한 구성원이나 팀이 없습니다/);
    expect(screen.queryByRole("dialog") === null).toBe(true);
    // Nothing to look through.
    expect(screen.queryByRole("searchbox") === null).toBe(true);
  }),
);

const effective = (
  over: Partial<EffectivePermissions>,
): EffectivePermissions => ({
  user_id: USER_ID,
  role: "member",
  revision: 0,
  permissions: [],
  ...over,
});

test("a member's access says each result with a dot and a word, and where it was set", async () => {
  const user = await setupUser();
  const source = { target: ada, role_id: null, group_id: null } as const;
  const results = [
    ["session.submit", "deny", "거부", "failed"],
    ["agent.create", "allow", "허용", "done"],
    ["session.read", "conditional", "그때 확인", "wait"],
    ["member.manage", "unset", "권한 없음", "idle"],
    ["mcp.use", "unavailable", "사용 불가", "idle"],
  ] as const;
  renderAt(
    page,
    serve(
      {},
      {
        [`GET /v1/members/${USER_ID}/permissions`]: () =>
          json(
            200,
            effective({
              permissions: results.map(([action, result]) => ({
                action,
                result,
                sources:
                  result === "deny"
                    ? [
                        { ...source, action, effect: "allow" },
                        { ...source, action, effect: "deny" },
                      ]
                    : [],
              })),
            }),
          ),
      },
    ),
  );
  await tab("구성원별 권한");
  for (const [action, , name, dot] of results) {
    const line = await screen.findByRole("row", {
      name: new RegExp(action.replace(".", "\\.")),
    });
    expect(
      within(line)
        .getByText(name, {
          selector: "[data-slot=status-text] *, [data-slot=status-text]",
        })
        .closest("[data-status]")
        ?.getAttribute("data-status"),
    ).toBe(dot);
  }
  // The denial that decides comes before the allowance it overrides.
  const why = within(
    screen.getByRole("row", { name: /session\.submit/ }),
  ).getAllByRole("cell")[2]?.textContent;
  expect(why).toBe("직접 지정 › 거부 · 직접 지정 › 허용 · 기본 역할 › 구성원");
  await user.selectOptions(
    screen.getByRole("combobox", { name: "결과" }),
    "allow",
  );
  expect(screen.queryByRole("row", { name: /mcp\.use/ }) === null).toBe(true);
});

test("the primary owner's access names the denials that do not apply and why", async () => {
  const user = await setupUser();
  const role = {
    id: uuid(),
    name: "Quiet",
    groups: [],
    permissions: [...deny],
  };
  const group = { id: uuid(), name: "Readers", permissions: [] };
  const kept = {
    action: "session.submit",
    effect: "deny",
    target: { kind: "user", id: OWNER_ID },
    role_id: role.id,
    group_id: group.id,
  } as const;
  renderAt(
    page,
    serve(
      { policy: { ...empty, roles: [role], groups: [group] } },
      {
        [`GET /v1/members/${USER_ID}/permissions`]: () =>
          json(200, effective({})),
        [`GET /v1/members/${OWNER_ID}/permissions`]: () =>
          json(
            200,
            effective({
              user_id: OWNER_ID,
              role: "admin",
              permissions: [
                {
                  action: "session.submit",
                  result: "allow",
                  sources: [],
                  not_applied: [kept],
                },
                // Its own reason is the send permission's row.
                {
                  action: "task.spawn",
                  result: "allow",
                  sources: [],
                  not_applied: [kept],
                },
                { action: "agent.create", result: "allow", sources: [] },
              ],
            }),
          ),
      },
    ),
  );
  await tab("구성원별 권한");
  await user.selectOptions(
    await screen.findByRole("combobox", { name: "구성원" }),
    OWNER_ID,
  );
  await screen.findByText(
    "프라이머리 오너에게는 권한 정책의 거부가 적용되지 않습니다.",
  );
  screen.getByText(
    "지금 적용되지 않는 거부: 세션에 글 보내기 (직접 지정 › Quiet › Readers)",
  );
  const line = screen.getByRole("row", { name: /session\.submit/ });
  expect(within(line).getAllByRole("cell")[2]?.textContent).toBe(
    "직접 지정 › Quiet › Readers › 거부 (적용 안 됨) · 기본 역할 › 어드민",
  );
});

test("access read from another revision is not shown; reading it again shows it", async () => {
  let revision = 1;
  renderAt(
    page,
    serve(
      {},
      {
        [`GET /v1/members/${USER_ID}/permissions`]: () =>
          json(
            200,
            effective({
              revision,
              permissions: [
                { action: "agent.create", result: "allow", sources: [] },
              ],
            }),
          ),
      },
    ),
  );
  await tab("구성원별 권한");
  await screen.findByText(/다른 곳에서 권한이 바뀌었습니다/);
  expect(screen.queryByText("agent.create") === null).toBe(true);
  revision = 0;
  await press("다시 시도");
  await screen.findByText("agent.create");
});

test(
  "a denial of the primary owner is refused in its own words, and the draft stays",
  wide(async () => {
    renderAt(
      page,
      serve(withDenial, {
        [`POST ${endpoint}/preview`]: () =>
          apiError(400, "BAD_REQUEST", "Refused", false, {
            reason_code: "primary_owner_denied",
          }),
      }),
    );
    await denyAda();
    await press("변경 검토");
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(
      /프라이머리 오너에게는 거부를 직접 정할 수 없습니다/,
    );
    expect(alert.getAttribute("data-variant")).toBe("red");
    // The same document would be refused again.
    expect(within(alert).queryByRole("button") === null).toBe(true);
    expect(await denied()).toBe("true");
  }),
);

test(
  "a failed save says so in red and is tried again with the same document",
  wide(async () => {
    let failing = true;
    const routes = serve(withDenial);
    const put = routes[`PUT ${endpoint}`] as (r: Request) => Promise<Response>;
    const { api } = renderAt(page, {
      ...routes,
      [`PUT ${endpoint}`]: (request: Request) =>
        failing
          ? apiError(503, "DEPENDENCY_UNAVAILABLE", "down", true)
          : put(request),
    });
    await denyAda();
    await press("변경 검토");
    await press("저장");
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/저장하지 못했습니다/);
    expect(alert.getAttribute("data-variant")).toBe("red");
    await waitFor(() => expect(document.activeElement === alert).toBe(true));
    failing = false;
    await press("다시 시도", alert);
    await screen.findByText("권한을 저장했습니다.");
    const [first, second] = saves(api);
    expect(second?.body).toEqual(first?.body);
  }),
);

test(
  "a save over a newer policy is refused, and loading the latest drops the edits",
  wide(async () => {
    const { api } = renderAt(
      page,
      serve(withDenial, {
        [`PUT ${endpoint}`]: () =>
          apiError(409, "REVISION_CONFLICT", "Review again"),
      }),
    );
    await denyAda();
    await press("변경 검토");
    await press("저장");
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/다른 곳에서 권한이 바뀌었습니다/);
    expect(
      screen.getByRole("button", { name: "저장" }).closest("fieldset")
        ?.disabled,
    ).toBe(true);
    expect(saves(api)).toHaveLength(1);
    await press("최신 권한 불러오기", alert);
    expect(await denied()).toBe("false");
    expect(screen.queryByText("저장하지 않은 변경이 있습니다.") === null).toBe(
      true,
    );
  }),
);

test(
  "a failed read again leaves the draft on screen under an alert",
  wide(async () => {
    let failing = false;
    renderAt(
      page,
      serve(withDenial, {
        [`GET ${endpoint}`]: () =>
          failing
            ? apiError(503, "DEPENDENCY_UNAVAILABLE", "down", true)
            : json(200, { ...current, ...withDenial }),
      }),
    );
    await denyAda();
    failing = true;
    focusManager.setFocused(false);
    focusManager.setFocused(true);
    await screen.findByText("불러오지 못했습니다");
    focusManager.setFocused(undefined);
    expect(await denied()).toBe("true");
    screen.getByText("저장하지 않은 변경이 있습니다.");
  }),
);

test(
  "discarding asks first and brings the saved policy back",
  wide(async () => {
    renderAt(page, serve(withDenial));
    await denyAda();
    await press("변경 취소");
    await press("계속 고치기", await screen.findByRole("dialog"));
    await waitFor(() =>
      expect(screen.queryByRole("dialog") === null).toBe(true),
    );
    expect(await denied()).toBe("true");
    await press("변경 취소");
    await press("변경 취소", await screen.findByRole("dialog"));
    await waitFor(() =>
      expect(screen.queryByRole("dialog") === null).toBe(true),
    );
    expect(await denied()).toBe("false");
  }),
);

test(
  "leaving asks only while an edit or an import is unsaved, and staying keeps it",
  wide(async () => {
    const user = await setupUser();
    const { history } = renderAt(page, serve(withDenial));
    const leave = () => act(async () => history.push("/settings"));
    const comeBack = () => act(async () => history.push(page));
    const at = () => history.location.pathname;
    const question = () =>
      screen.findByRole("dialog", { name: "저장하지 않고 나갈까요?" });

    await screen.findByRole("tab", { name: "역할 지정" });
    await leave();
    expect(at()).not.toBe(page);

    // An import with nothing in it yet has nothing to lose.
    await comeBack();
    await press("가져오기");
    await leave();
    expect(at()).not.toBe(page);

    await comeBack();
    await press("가져오기");
    await user.type(
      await screen.findByRole("textbox", { name: /JSON/ }),
      "version: 1",
    );
    await leave();
    await press("나가기", await question());
    await waitFor(() => expect(at()).not.toBe(page));

    await comeBack();
    await denyAda();
    await leave();
    await press("계속 쓰기", await question());
    await waitFor(() =>
      expect(screen.queryByRole("dialog") === null).toBe(true),
    );
    expect(at()).toBe(page);
    expect(await denied()).toBe("true");

    await press("변경 검토");
    await press("저장");
    await screen.findByText("권한을 저장했습니다.");
    await leave();
    expect(at()).not.toBe(page);
  }),
);

test(
  "a chosen file only fills in the text; it is reviewed, and can be edited on",
  wide(async () => {
    const user = await setupUser();
    const { api } = renderAt(page, serve());
    await press("가져오기");
    const dialog = await screen.findByRole("dialog", { name: "가져오기" });
    const policy = {
      ...empty,
      assignments: [assigned(ada, { permissions: [...deny] })],
    };
    await user.upload(
      within(dialog).getByLabelText("파일 고르기"),
      new File([JSON.stringify(policy)], "permissions.json", {
        type: "application/json",
      }),
    );
    const text = within(dialog).getByRole<HTMLTextAreaElement>("textbox");
    await waitFor(() => expect(text.value).toBe(JSON.stringify(policy)));
    expect(api.calls.every(({ method }) => method === "GET")).toBe(true);
    await press("변경 검토", dialog);
    await screen.findByRole("table", { name: "Ada, 추가" });
    expect(saves(api)).toHaveLength(0);
    await press("계속 고치기");
    await tab("역할 지정");
    expect(await denied()).toBe("true");
    // An import would replace what is being edited.
    const off = screen.getByRole<HTMLButtonElement>("button", {
      name: "가져오기",
    });
    expect(off.disabled).toBe(true);
    expect(
      document.getElementById(off.getAttribute("aria-describedby") ?? "")
        ?.textContent,
    ).toBe("변경을 저장하거나 취소하면 가져올 수 있습니다.");
  }),
);

test("a file the server cannot read as a policy is refused inside the dialog", async () => {
  const user = await setupUser();
  renderAt(
    page,
    serve(
      {},
      {
        [`POST ${endpoint}/preview`]: () =>
          apiError(400, "BAD_REQUEST", "Refused"),
      },
    ),
  );
  await press("가져오기");
  const dialog = await screen.findByRole("dialog", { name: "가져오기" });
  await user.upload(
    within(dialog).getByLabelText("파일 고르기"),
    new File(["not a policy"], "notes.json", { type: "application/json" }),
  );
  await waitFor(() =>
    expect(within(dialog).getByRole<HTMLTextAreaElement>("textbox").value).toBe(
      "not a policy",
    ),
  );
  await press("변경 검토", dialog);
  expect((await within(dialog).findByRole("alert")).textContent).toMatch(
    /이 내용으로는 저장할 수 없습니다/,
  );
});

test("a stale import never sends a replacement", async () => {
  const user = await setupUser();
  const { api } = renderAt(
    page,
    serve(
      {},
      {
        [`POST ${endpoint}/preview`]: () =>
          apiError(409, "REVISION_CONFLICT", "Review again"),
      },
    ),
  );
  await press("가져오기");
  await user.type(
    await screen.findByRole("textbox", { name: /JSON/ }),
    "version: 1",
  );
  await press("변경 검토", screen.getByRole("dialog"));
  await screen.findByText(/다른 곳에서 권한이 바뀌었습니다/);
  await screen.findByRole("button", { name: "최신 권한 불러오기" });
  expect(saves(api)).toHaveLength(0);
});

test("an export that fails says so in the dialog; the format picked is the one asked for", async () => {
  const user = await setupUser();
  const { api } = renderAt(
    page,
    serve(
      {},
      {
        [`GET ${endpoint}/export`]: () =>
          apiError(503, "DEPENDENCY_UNAVAILABLE", "down", true),
      },
    ),
  );
  await press("내보내기");
  const dialog = await screen.findByRole("dialog", { name: "내보내기" });
  await user.click(within(dialog).getByRole("button", { name: "YAML" }));
  await press("내려받기", dialog);
  const alert = await within(dialog).findByRole("alert");
  expect(alert.getAttribute("data-variant")).toBe("red");
  expect(
    api.calls
      .filter((c) => c.path.startsWith(`${endpoint}/export`))
      .map((c) => c.search),
  ).toEqual(["?format=yaml"]);
});

test(
  "a review with nothing to change cannot be saved",
  wide(async () => {
    renderAt(page, serve(withDenial));
    await denyAda();
    await press("안 정함", await effect("세션에 글 보내기"));
    await press("변경 검토");
    await screen.findByText("변경이 없습니다.");
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "저장" }).disabled,
    ).toBe(true);
  }),
);

test(
  "a slow review and a slow save say what they are doing",
  wide(async () => {
    const answers: (() => void)[] = [];
    type Answer = (request: Request) => Promise<Response>;
    const held = (answer: Answer) => async (request: Request) => {
      await new Promise<void>((resolve) => {
        answers.push(resolve);
      });
      return answer(request);
    };
    const routes = serve(withDenial);
    renderAt(page, {
      ...routes,
      [`POST ${endpoint}/preview`]: held(
        routes[`POST ${endpoint}/preview`] as Answer,
      ),
      [`PUT ${endpoint}`]: held(routes[`PUT ${endpoint}`] as Answer),
    });
    await denyAda();
    await press("변경 검토");
    // Nothing can be edited under either.
    const locked = async (name: string) =>
      (await screen.findByRole("button", { name })).closest("fieldset")
        ?.disabled;
    expect(await locked("확인하는 중")).toBe(true);
    await act(async () => answers.shift()?.());
    await press("저장");
    expect(await locked("저장 중")).toBe(true);
    await act(async () => answers.shift()?.());
    await screen.findByText("권한을 저장했습니다.");
  }),
);
