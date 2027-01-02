import { expect, test } from "bun:test";
import { focusManager } from "@tanstack/react-query";
import type {
  CustomRole,
  EffectivePermissions,
  PermissionPolicy,
  PermissionPolicySnapshot,
  PermissionPreview,
  WorkspacePermissions,
} from "@werft-ai/contracts";
import { refusalNote, setupUser } from "@werft-ai/ui/test-support/dom";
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
// The test DOM knows no display for a <wbr>, and would put a space in a row's
// name where one stands. In a browser it is inline.
const inline = document.createElement("style");
inline.textContent = "wbr { display: inline }";
document.head.append(inline);
const page = "/settings/workspace/permissions";
const endpoint = "/v1/workspace/permissions";
const uuid = () => crypto.randomUUID();
const OWNER_ID = uuid();
const LEFT_ID = uuid();
const TEAM_ID = uuid();

type Row = WorkspacePermissions["matrix"][number];
const row = (over: Partial<Row>): Row => ({
  action: "session.submit",
  roles: ["owner", "member"],
  scope: null,
  check: "role",
  assignable: false,
  primary_owner: false,
  outside_share: false,
  agent_manager: false,
  team_member: false,
  ...over,
});
const empty: PermissionPolicy = {
  version: 1,
  workspace_id: WORKSPACE_ID,
  roles: [],
  assignments: [],
};
const current: WorkspacePermissions = {
  revision: 0,
  policy: empty,
  matrix: [
    row({ scope: "sessions:write", check: "scope", assignable: true }),
    row({ action: "agent.create", assignable: true }),
    row({ action: "member.manage", roles: ["owner"] }),
  ],
  users: [
    { id: USER_ID, name: "Ada", email: "ada@example.com", role: "member" },
    {
      id: OWNER_ID,
      name: "Olive",
      email: "olive@example.com",
      role: "owner",
      primary_owner: true,
    },
  ],
  teams: [{ id: TEAM_ID, name: "Reviewers" }],
};

type Assignment = PermissionPolicy["assignments"][number];
const assigned = (
  target: Assignment["target"],
  over: Partial<Assignment> = {},
): Assignment => ({ target, roles: [], permissions: [], ...over });
const ada = { kind: "user", id: USER_ID } as const;
const deny = [{ action: "session.submit", effect: "deny" }] as const;

/** What the server answers a review with: the entries that differ. */
function changes(from: PermissionPolicy, to: PermissionPolicy) {
  return (["roles", "assignments"] as const).flatMap((section) => {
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
/** Opens an entry from the list its tab shows. */
async function openEntry(list: string, name: string) {
  await tab(list);
  await press(name);
}
/** Opens the page on Ada's assignment and denies one action. */
async function denyAda() {
  await openEntry("멤버", "Ada");
  await press("거부", await effect("세션에 글 보내기"));
}
/** Chooses from the menu beside the page's title. */
async function choose(item: "가져오기" | "내보내기") {
  await press("내보내기와 가져오기");
  await (await setupUser()).click(
    await screen.findByRole("menuitem", { name: item }),
  );
}
const openMatrix = () => press("권한 전체 보기");
async function openAccess() {
  await openEntry("멤버", "Ada");
  await press("최종 권한 보기");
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
    answer(apiError(503, "BACKEND_UNAVAILABLE", "down", true)),
  );
  await screen.findByRole("button", { name: "다시 시도" });
  expect(document.body.textContent).not.toContain("BACKEND_UNAVAILABLE");
  screen.getByRole("heading", { name: "역할과 권한" });
});

test("what a team member may do inside their agent is conditional in the table, not refused", async () => {
  const read = (action: "usage.agent_read" | "usage.people_read") =>
    row({
      action,
      roles: ["owner"],
      agent_manager: action === "usage.agent_read",
      team_member: action === "usage.agent_read",
    });
  renderAt(
    page,
    serve({ matrix: [read("usage.agent_read"), read("usage.people_read")] }),
  );
  await openMatrix();
  const cells = async (name: RegExp) =>
    within(await screen.findByRole("row", { name }))
      .getAllByRole("cell")
      .slice(1)
      .map((cell) => cell.textContent);
  expect(await cells(/usage\.agent_read/)).toEqual([
    "허용",
    "권한 없음",
    "조건부",
    "조건부",
    "조건부",
    "고정",
  ]);
  expect(await cells(/usage\.people_read/)).toEqual([
    "허용",
    ...Array(4).fill("권한 없음"),
    "고정",
  ]);
});

test("the matrix says what each role starts with, quietly where it has nothing, and keeps the last column on a phone", async () => {
  const rows = [
    [row({ scope: "sessions:write", check: "scope" }), "공유된 것만", false],
    [row({ action: "session.read", check: "resource" }), "조건부", false],
    [row({ action: "workspace.read", check: "resource" }), "허용", false],
    [row({ action: "member.manage", roles: ["owner"] }), "권한 없음", true],
  ] as const;
  renderAt(page, serve({ matrix: rows.map(([entry]) => entry) }));
  await openMatrix();
  const table = await screen.findByRole("table", { name: "기본 권한" });
  const heads = within(table).getAllByRole("columnheader");
  expect(heads.map((head) => head.getAttribute("data-ratio"))).toEqual([
    "3",
    "1",
    "1",
    "1",
    "1",
    "1",
    "0",
  ]);
  expect(heads.at(-1)?.textContent).toBe("멤버와 팀");
  // A code breaks after its dot or underscore, and reads whole.
  const code = within(table).getByText("member.manage");
  expect(code.querySelectorAll("wbr")).toHaveLength(1);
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
      ...Array(6).fill(false),
      true,
    ]);
  }
});

test("the matrix groups actions by area, finds them, and says when nothing matches", async () => {
  const user = await setupUser();
  renderAt(page, serve());
  await openMatrix();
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
    screen.getByRole("combobox", { name: "역할로 변경" }),
    "locked",
  );
  await screen.findByText("맞는 동작이 없습니다.");
  await press("거르기 지우기");
  screen.getByRole("row", { name: /member\.manage/ });
});

test(
  "the page has a tab for roles, members and teams; the two longer lists open in their tab and lead back to it",
  wide(async () => {
    renderAt(
      page,
      serve(
        {},
        {
          [`GET /v1/members/${USER_ID}/permissions`]: () =>
            json(200, effective({})),
        },
      ),
    );
    await screen.findByRole("tab", { name: "역할", selected: true });
    expect(screen.getAllByRole("tab").map((one) => one.textContent)).toEqual([
      "역할",
      "멤버",
      "팀",
    ]);
    await openMatrix();
    await screen.findByRole("table", { name: "기본 권한" });
    expect(document.activeElement?.textContent).toBe("역할");
    await press("역할");
    await screen.findByRole("table", { name: "기본 역할" });
    expect(document.activeElement?.getAttribute("role")).toBe("tab");
    await openAccess();
    await screen.findByRole("heading", { name: "최종 권한" });
    await press("멤버");
    await screen.findByRole("table", { name: "멤버" });
    // A tab opens on its own list, also from one of the longer ones.
    await press("Ada");
    await press("최종 권한 보기");
    await tab("팀");
    await tab("멤버");
    await screen.findByRole("table", { name: "멤버" });
    // Nothing says what a team can do in the end.
    await tab("팀");
    await screen.findByRole("table", { name: "팀" });
    expect(
      screen.queryByRole("button", { name: "최종 권한 보기" }) === null,
    ).toBe(true);
  }),
);

test(
  "an owner reviews a personal denial before saving only the reviewed document and revision",
  wide(async () => {
    const { api } = renderAt(page, serve());
    await tab("멤버");
    // Nobody is added first: everyone is there, given something or not.
    await screen.findByRole("table", { name: "멤버" });
    expect(lines().map(({ name, mark }) => [name, mark])).toEqual([
      ["Ada", undefined],
      ["Olive", undefined],
    ]);
    const search = screen.getByRole("searchbox");
    await (await setupUser()).type(search, "ada@");
    expect(lines().map(({ name }) => name)).toEqual(["Ada"]);
    await press("Ada");
    await press("거부", await effect("세션에 글 보내기"));
    expect(lines().map(({ mark }) => mark)).toEqual(["추가"]);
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
        shown_teams: [],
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
  "a team keeps several roles, and deleting one takes it from everyone who has it",
  wide(async () => {
    const user = await setupUser();
    const roles = ["Operations", "Support"].map((name) => ({
      id: uuid(),
      name,
      permissions: [...deny],
    }));
    const team = { kind: "team", id: TEAM_ID } as const;
    const { api } = renderAt(
      page,
      serve({ policy: { ...empty, roles, assignments: [assigned(team)] } }),
    );
    await openEntry("팀", "Reviewers");
    for (const { name } of roles)
      await user.click(
        within(
          await screen.findByRole("group", { name: "만든 역할" }),
        ).getByRole("checkbox", { name }),
      );
    await openEntry("역할", "Operations");
    const remove = await screen.findByRole("button", { name: "삭제" });
    expect(remove.className).toContain("text-destructive");
    await user.click(remove);
    const asked = await screen.findByRole("dialog", {
      name: "Operations 역할을 삭제할까요?",
    });
    within(asked).getByText("이 역할을 잃는 팀과 사람: Reviewers");
    within(asked).getByText(
      "막아 둔 일이 다시 될 수 있습니다: 세션에 글 보내기",
    );
    await press("삭제", asked);
    await press("변경 검토");
    await screen.findByRole("table", { name: "Reviewers, 수정" });
    expect(
      api.calls.find((c) => c.path.endsWith("/preview"))?.body,
    ).toMatchObject({
      document: {
        roles: roles.slice(1),
        assignments: [{ target: team, roles: [roles[1]?.id] }],
      },
    });
  }),
);

test(
  "a new role without a name is not sent to review; the keyboard goes to its name",
  wide(async () => {
    const { api } = renderAt(page, serve());
    await tab("역할");
    await screen.findByText(/^만든 역할이 없습니다/);
    await press("새 역할");
    // In the list it is called what it is; its missing name is not an error yet.
    within(
      within(screen.getByRole("table", { name: "만든 역할" })).getByRole(
        "button",
      ),
    ).getByText("새 역할");
    expect(screen.queryByText("이름을 입력하세요.") === null).toBe(true);
    await openMatrix();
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

const BASE = [
  "프라이머리 오너",
  "오너",
  "멤버",
  "팀 관리자",
  "팀 멤버",
  "에이전트 관리자",
  "에이전트 멤버",
];

test.each([1200, 400])(
  "the built-in roles stand apart from the workspace's own, and can only be read, at %d px",
  (width) =>
    atWidth(width, async () => {
      const { api } = renderAt(page, serve());
      await tab("역할");
      await screen.findByRole("heading", { name: "만든 역할" });
      expect(lines("기본 역할").map(({ name }) => name)).toEqual(BASE);
      for (const [name, place, href] of [
        ["프라이머리 오너", "일반 설정", "/settings/workspace"],
        ["멤버", "멤버", "/members"],
        ["팀 관리자", "팀", "/teams"],
        ["에이전트 멤버", "에이전트", "/agents"],
      ] as const) {
        await press(name, screen.getByRole("table", { name: "기본 역할" }));
        const link = await screen.findByRole("link", { name: `${place} 열기` });
        expect(link.getAttribute("href")).toBe(href);
        const panel =
          screen.queryByRole("dialog") ??
          (link.closest("[data-slot=detail-panel-page]") as HTMLElement);
        within(panel).getByText("권한", { selector: "legend" });
        expect(within(panel).queryByRole("textbox") === null).toBe(true);
        // Nothing but the way back to the list.
        const back = width === 1200 ? "역할과 권한" : "닫기";
        expect(
          within(panel)
            .getAllByRole("button")
            .map(
              (button) =>
                button.getAttribute("aria-label") ?? button.textContent,
            ),
        ).toEqual([back]);
        await press(back, panel);
        await waitFor(() =>
          expect(
            screen.queryByRole("link", { name: `${place} 열기` }) === null,
          ).toBe(true),
        );
      }
      expect(
        screen.queryByText("저장하지 않은 변경이 있습니다.") === null,
      ).toBe(true);
      expect(saves(api)).toHaveLength(0);
    }),
);

test(
  "a role is given to a team and taken from a person on its own page, and the save carries the people shown",
  wide(async () => {
    const user = await setupUser();
    const role = { id: uuid(), name: "Quiet", permissions: [...deny] };
    const { api } = renderAt(
      page,
      serve({
        policy: {
          ...empty,
          roles: [role],
          assignments: [assigned(ada, { roles: [role.id] })],
        },
        teams: [
          {
            id: TEAM_ID,
            name: "Reviewers",
            member_ids: [USER_ID, OWNER_ID],
          },
        ],
      }),
    );
    await openEntry("역할", "Quiet");
    const holders = () =>
      within(
        screen.getByRole("list", { name: "이 역할의 멤버와 팀" }),
      ).getAllByRole("listitem");
    await screen.findByRole("list", { name: "이 역할의 멤버와 팀" });
    expect(holders()).toHaveLength(1);
    await press("멤버나 팀 추가");
    const dialog = await screen.findByRole("dialog");
    // Ada has it already.
    expect(within(dialog).queryByRole("radio", { name: /Ada/ }) === null).toBe(
      true,
    );
    await user.click(within(dialog).getByRole("radio", { name: /Reviewers/ }));
    await press("추가", dialog);
    await waitFor(() => expect(holders()).toHaveLength(2));
    await press("Ada 빼기");
    expect(holders()).toHaveLength(1);

    // The team's own entry says whom that reaches and who may change it now.
    await openEntry("팀", "Reviewers");
    expect(lines().map(({ name }) => name)).toEqual(["Reviewers"]);
    const told = async () => {
      await screen.findByText(
        /지금 이 팀에 있는 2명이 이 권한을 받습니다: Ada.+Olive/,
      );
      screen.getByText(/이 팀의 사람은 오너만 넣고 뺄 수 있습니다/);
    };
    await told();
    await press("변경 검토");
    await screen.findByRole("heading", { name: "변경 검토" });
    await told();
    await press("저장");
    await screen.findByText("권한을 저장했습니다.");
    expect(saves(api).map(({ body }) => body)).toEqual([
      {
        revision: 0,
        policy: {
          ...empty,
          roles: [role],
          assignments: [
            assigned({ kind: "team", id: TEAM_ID }, { roles: [role.id] }),
          ],
        },
        shown_teams: [{ team_id: TEAM_ID, member_ids: [USER_ID, OWNER_ID] }],
      },
    ]);
  }),
);

test.each([
  [[USER_ID], "The 1 person in this team now gets these permissions: "],
  [
    [USER_ID, OWNER_ID],
    "The 2 people in this team now get these permissions: ",
  ],
])("in English a team's own entry counts %j as one would say it", (ids, said) =>
  atWidth(1200, async () => {
    const role = { id: uuid(), name: "Quiet", permissions: [...deny] };
    renderAt(
      page,
      serve({
        policy: {
          ...empty,
          roles: [role],
          assignments: [
            assigned({ kind: "team", id: TEAM_ID }, { roles: [role.id] }),
          ],
        },
        teams: [{ id: TEAM_ID, name: "Reviewers", member_ids: ids }],
      }),
      "en",
    );
    await openEntry("Teams", "Reviewers");
    const note = await screen.findByText(/in this team now get/);
    expect(note.textContent).toStartWith(said);
  }),
);

test(
  "a role's change says how many teams and people it reaches, and what it no longer stops",
  wide(async () => {
    const role = { id: uuid(), name: "Quiet", permissions: [...deny] };
    renderAt(
      page,
      serve({
        policy: {
          ...empty,
          roles: [role],
          assignments: [
            assigned(ada, { roles: [role.id] }),
            assigned({ kind: "team", id: TEAM_ID }, { roles: [role.id] }),
          ],
        },
        teams: [
          {
            id: TEAM_ID,
            name: "Reviewers",
            member_ids: [USER_ID, OWNER_ID],
          },
        ],
      }),
    );
    await openEntry("역할", "Quiet");
    await press("미지정", await effect("세션에 글 보내기"));
    await press("변경 검토");
    const card = within(
      (
        await screen.findAllByRole("region", { name: "Quiet, 수정" })
      )[0] as HTMLElement,
    );
    // Ada is counted once, though she has it twice.
    card.getByText("바로 적용되는 곳: 팀 1개, 사람 2명");
    card.getByText("막아 둔 일이 다시 될 수 있습니다: 세션에 글 보내기");
  }),
);

test("where there is no room the picked entry opens over the list and hands the keyboard back", () =>
  atWidth(400, async () => {
    const user = await setupUser();
    renderAt(page, serve(withDenial));
    await tab("멤버");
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
      permissions: [...deny],
    };
    const owner = { kind: "user", id: OWNER_ID } as const;
    const { api } = renderAt(
      page,
      serve({
        policy: { ...empty, roles: [role], assignments: [assigned(owner)] },
      }),
    );
    await openEntry("멤버", "Olive");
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
    await tab("멤버");
    await screen.findByText(/^비활성 멤버가 1명 있습니다/);
    await press("비활성만 보기");
    const table = screen.getByRole("table");
    expect(within(table).queryByText("Ada") === null).toBe(true);
    within(table).getByRole("row", { name: /Lee.*비활성/ });
    await press("Lee");
    screen.getByText("lee@example.com");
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
    await tab("멤버");
    within(await screen.findByRole("table")).getByText("비활성 멤버나 팀");
  }),
);

const lines = (table?: string) =>
  within(screen.getByRole("table", table ? { name: table } : {}))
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
        mark: first?.querySelector("[data-slot=badge]")?.textContent,
      };
    });

test(
  "the list of roles says what each one holds and how many have it, and marks what the draft did",
  wide(async () => {
    const allow = { action: "agent.create", effect: "allow" } as const;
    const role = (name: string, permissions: CustomRole["permissions"]) => ({
      id: uuid(),
      name,
      permissions,
    });
    const quiet = role("Quiet", [allow, ...deny]);
    const writers = role("Writers", [allow]);
    const others = role("Writers", []);
    renderAt(
      page,
      serve({
        policy: {
          ...empty,
          roles: [quiet, writers, others],
          assignments: [
            assigned(ada, { roles: [quiet.id, writers.id] }),
            assigned({ kind: "team", id: TEAM_ID }, { roles: [quiet.id] }),
          ],
        },
      }),
    );
    // Two of one name are told apart by the end of their id.
    const one = `Writers · ${writers.id.slice(-8)}`;
    const two = `Writers · ${others.id.slice(-8)}`;
    const rules = "거부: 세션에 글 보내기 · 허용: 에이전트 만들기";
    await tab("역할");
    await screen.findByRole("table", { name: "만든 역할" });
    expect(lines("만든 역할")).toEqual([
      {
        name: "Quiet",
        phone: `${rules} · Ada, Reviewers`,
        cells: [rules, "Ada, Reviewers"],
        mark: undefined,
      },
      {
        name: one,
        phone: "허용: 에이전트 만들기 · Ada",
        cells: ["허용: 에이전트 만들기", "Ada"],
        mark: undefined,
      },
      {
        name: two,
        phone: "",
        cells: ["—", "—"],
        mark: undefined,
      },
    ]);

    // The editor follows the picked one.
    await press(one);
    screen.getByRole("heading", { name: one });
    await press("거부", await effect("에이전트 만들기"));
    expect(
      lines("만든 역할").map(({ cells, mark }) => [cells[0], mark]),
    ).toEqual([
      [rules, undefined],
      ["거부: 에이전트 만들기", "수정"],
      ["—", undefined],
    ]);
    await press(two);
    await press("삭제");
    expect(lines("만든 역할").map(({ name }) => name)).toEqual([
      "Quiet",
      "Writers",
    ]);
    await press("변경 검토");
    within(
      await screen.findByRole("table", { name: "Writers, 수정" }),
    ).getByRole("row", { name: /^에이전트 만들기/ });
    const red = (name: string) =>
      screen
        .getAllByRole("region", { name })[0]
        ?.querySelector("[data-slot=badge]")
        ?.className.includes("tone-danger");
    expect(red("Writers, 수정")).toBe(false);
    expect(red(`${two}, 삭제`)).toBe(true);
  }),
);

test(
  "each list says who, every role they have and whether they are active, the ones given something first",
  wide(async () => {
    const user = await setupUser();
    const left = { kind: "user", id: LEFT_ID } as const;
    const role = { id: uuid(), name: "Quiet", permissions: [] };
    const other = { id: uuid(), name: "Readers", permissions: [] };
    renderAt(
      page,
      serve({
        policy: {
          ...empty,
          roles: [role, other],
          assignments: [
            assigned(ada, {
              roles: [role.id, other.id],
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
    await tab("팀");
    await screen.findByRole("table");
    expect(lines().map(({ name, cells }) => [name, ...cells])).toEqual([
      ["Reviewers", "Quiet", "허용 1"],
    ]);
    // Nothing inactive among the teams, so nothing to narrow to.
    expect(screen.queryByRole("combobox") === null).toBe(true);
    await tab("멤버");
    expect(lines().map(({ name, cells }) => [name, ...cells])).toEqual([
      ["Ada", "멤버, Quiet, Readers", "거부 2 · 허용 1"],
      ["Lee", "—", "—"],
      ["Olive", "프라이머리 오너", "—"],
    ]);
    const table = screen.getByRole("table");
    expect(within(table).getAllByText("비활성")).toHaveLength(1);
    await user.selectOptions(
      screen.getByRole("combobox", { name: "상태" }),
      "비활성만",
    );
    expect(lines().map(({ name }) => name)).toEqual(["Lee"]);
  }),
);

test(
  "someone active who is left with nothing leaves the policy without a question, and stays in the list",
  wide(async () => {
    const role = { id: uuid(), name: "Quiet", permissions: [...deny] };
    const { api } = renderAt(
      page,
      serve({
        policy: {
          ...empty,
          roles: [role],
          assignments: [assigned(ada, { roles: [role.id] })],
        },
      }),
    );
    await openEntry("멤버", "Ada");
    const quiet = await screen.findByRole("checkbox", { name: "Quiet" });
    expect(
      screen.queryByRole("button", { name: "지정한 역할 삭제" }) === null,
    ).toBe(true);
    await (await setupUser()).click(quiet);
    expect(screen.queryByRole("dialog") === null).toBe(true);
    expect(lines().map(({ name, mark }) => [name, mark])).toEqual([
      ["Ada", "수정"],
      ["Olive", undefined],
    ]);
    await press("변경 검토");
    await screen.findByRole("table", { name: "Ada, 삭제" });
    expect(
      api.calls.find((c) => c.path.endsWith("/preview"))?.body,
    ).toMatchObject({ document: { roles: [role], assignments: [] } });
  }),
);

test(
  "someone inactive keeps their row while the last of their roles is taken, and one without a denial is removed at once",
  wide(async () => {
    const left = { kind: "user", id: LEFT_ID } as const;
    const role = { id: uuid(), name: "Quiet", permissions: [] };
    renderAt(
      page,
      serve({
        policy: {
          ...empty,
          roles: [role],
          assignments: [assigned(left, { roles: [role.id] })],
        },
        inactive_targets: [{ target: left, name: "Lee" }],
      }),
    );
    await openEntry("멤버", "Lee");
    await (await setupUser()).click(
      await screen.findByRole("checkbox", { name: "Quiet" }),
    );
    expect(lines().map(({ name }) => name)).toEqual(["Lee", "Ada", "Olive"]);
    expect(
      screen.queryByRole("button", { name: "최종 권한 보기" }) === null,
    ).toBe(true);
    await press("지정한 역할 삭제");
    expect(screen.queryByRole("dialog") === null).toBe(true);
    expect(lines().map(({ name }) => name)).toEqual(["Ada", "Olive"]);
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
  const source = { target: ada, role_id: null } as const;
  const results = [
    ["session.submit", "deny", "거부", "failed"],
    ["agent.create", "allow", "허용", "done"],
    ["session.read", "conditional", "조건부", "wait"],
    ["member.manage", "unset", "권한 없음", "idle"],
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
  await openMatrix();
  expect(
    (
      await screen.findByText(
        /세션 공유 범위와 에이전트 관리자인지는 할 때마다 확인하고, 게스트는 멤버의 작업을 승인할 수 없습니다/,
      )
    ).closest("details"),
  ).toBeNull();
  await openAccess();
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
  expect(why).toBe("직접 지정 › 거부 · 직접 지정 › 허용 · 기본 역할 › 멤버");
  await user.selectOptions(
    screen.getByRole("combobox", { name: "결과" }),
    "allow",
  );
  expect(screen.queryByRole("row", { name: /mcp\.use/ }) === null).toBe(true);
});

test(
  "a member's access says it leaves out what is not saved, only while something is not",
  wide(async () => {
    const access = {
      [`GET /v1/members/${USER_ID}/permissions`]: () =>
        json(200, effective({})),
    };
    const told = () =>
      screen.queryAllByText(
        "저장된 권한입니다. 저장하지 않은 변경은 들어 있지 않습니다.",
      ).length;
    renderAt(page, serve(withDenial, access));
    await openAccess();
    await screen.findByText(/모두 합친 결과입니다/);
    expect(told()).toBe(0);

    await press("멤버");
    await press("Ada");
    await press("거부", await effect("세션에 글 보내기"));
    await press("최종 권한 보기");
    await screen.findByText(/모두 합친 결과입니다/);
    expect(told()).toBe(1);
    await press("변경 취소");
    await press("변경 취소", await screen.findByRole("dialog"));
    await waitFor(() => expect(told()).toBe(0));

    await press("멤버");
    await press("Ada");
    await press("거부", await effect("세션에 글 보내기"));
    await press("최종 권한 보기");
    await waitFor(() => expect(told()).toBe(1));
    await press("변경 검토");
    await press("저장");
    await screen.findByText("권한을 저장했습니다.");
    expect(told()).toBe(0);
  }),
);

test("the primary owner's access names the denials that do not apply and why", async () => {
  const user = await setupUser();
  const role = {
    id: uuid(),
    name: "Quiet",
    permissions: [...deny],
  };
  const kept = {
    action: "session.submit",
    effect: "deny",
    target: { kind: "user", id: OWNER_ID },
    role_id: role.id,
  } as const;
  renderAt(
    page,
    serve(
      { policy: { ...empty, roles: [role] } },
      {
        [`GET /v1/members/${USER_ID}/permissions`]: () =>
          json(200, effective({})),
        [`GET /v1/members/${OWNER_ID}/permissions`]: () =>
          json(
            200,
            effective({
              user_id: OWNER_ID,
              role: "owner",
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
  await openAccess();
  await user.selectOptions(
    await screen.findByRole("combobox", { name: "멤버" }),
    OWNER_ID,
  );
  await screen.findByText(
    "프라이머리 오너에게는 권한 정책의 거부가 적용되지 않습니다.",
  );
  screen.getByText(
    "지금 적용되지 않는 거부: 세션에 글 보내기 (직접 지정 › Quiet)",
  );
  const line = screen.getByRole("row", { name: /session\.submit/ });
  expect(within(line).getAllByRole("cell")[2]?.textContent).toBe(
    "직접 지정 › Quiet › 거부 (적용 안 됨) · 기본 역할 › 오너",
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
  await openAccess();
  await screen.findByText(/다른 곳에서 권한이나 팀의 사람이 바뀌었습니다/);
  expect(screen.queryByText("agent.create") === null).toBe(true);
  revision = 0;
  await press("다시 시도");
  await screen.findByText("agent.create");
});

const owner = { kind: "user", id: OWNER_ID } as const;
const team = { kind: "team", id: TEAM_ID } as const;
const quiet = { id: uuid(), name: "Quiet", permissions: [...deny] };
const given = { roles: [quiet.id] };
const others = [
  assigned(owner, given),
  assigned(team, { permissions: [...deny] }),
];

test.each<[string, Assignment[], Assignment[]]>([
  ["a first role", others, [...others, assigned(ada, given)]],
  [
    "one role more",
    [assigned(ada, { permissions: [...deny] }), ...others],
    [assigned(ada, { ...given, permissions: [...deny] }), ...others],
  ],
  ["the last role taken", [assigned(ada, given), ...others], others],
])(
  "%s for one member sends every other assignment as it was",
  (_, assignments, sent) =>
    atWidth(1200, async () => {
      const { api } = renderAt(
        page,
        serve({ policy: { ...empty, roles: [quiet], assignments } }),
      );
      await tab("멤버");
      await press(/^Ada/, await screen.findByRole("table", { name: "멤버" }));
      await (await setupUser()).click(
        await screen.findByRole("checkbox", { name: "Quiet" }),
      );
      await press("변경 검토");
      await press("저장");
      await screen.findByText("권한을 저장했습니다.");
      expect(
        saves(api).map(
          ({ body }) => (body as PermissionPolicySnapshot).policy.assignments,
        ),
      ).toEqual([sent]);
    }),
);

test.each([
  ["멤버", "Ada", ada, [assigned(ada), ...others]],
  ["팀", "Reviewers", team, [assigned(owner, given), assigned(team)]],
] as const)(
  "an active one of the %s list saved with nothing can be taken out alone",
  (list, name, target, assignments) =>
    atWidth(1200, async () => {
      const { api } = renderAt(
        page,
        serve({
          policy: { ...empty, roles: [quiet], assignments: [...assignments] },
        }),
      );
      await tab(list);
      await press(
        new RegExp(`^${name}`),
        await screen.findByRole("table", { name: list }),
      );
      await press("지정한 역할 삭제");
      expect(
        screen.queryAllByRole("button", { name: "지정한 역할 삭제" }),
      ).toHaveLength(0);
      await press("변경 검토");
      await press("저장");
      await screen.findByText("권한을 저장했습니다.");
      expect(
        saves(api).map(
          ({ body }) => (body as PermissionPolicySnapshot).policy.assignments,
        ),
      ).toEqual([assignments.filter((entry) => entry.target !== target)]);
    }),
);

test(
  "an active one saved with a role or an exception is not offered to be taken out",
  wide(async () => {
    renderAt(
      page,
      serve({ policy: { ...empty, roles: [quiet], assignments: others } }),
    );
    for (const [list, name] of [
      ["멤버", "Olive"],
      ["팀", "Reviewers"],
    ] as const) {
      await openEntry(list, name);
      await screen.findByRole("checkbox", { name: "Quiet" });
      expect(
        screen.queryAllByRole("button", { name: "지정한 역할 삭제" }),
      ).toHaveLength(0);
    }
  }),
);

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
    // Beside its button, and nothing over the page that would move it.
    expect(alert.hasAttribute("data-refusal-note")).toBe(true);
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe("변경 검토"),
    );
    // The same document would be refused again.
    expect(within(alert).queryByRole("button") === null).toBe(true);
    expect(await denied()).toBe("true");
  }),
);

test(
  "a failed save says so beside its button, which sends the same document again",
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
    expect(alert.hasAttribute("data-refusal-note")).toBe(true);
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe("저장"),
    );
    failing = false;
    await press("저장");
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
    expect(alert.textContent).toMatch(
      /다른 곳에서 권한이나 팀의 사람이 바뀌었습니다/,
    );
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

    await screen.findByRole("tab", { name: "멤버" });
    await leave();
    expect(at()).not.toBe(page);

    // An import with nothing in it yet has nothing to lose.
    await comeBack();
    await choose("가져오기");
    await leave();
    expect(at()).not.toBe(page);

    await comeBack();
    await choose("가져오기");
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
    await choose("가져오기");
    const dialog = await screen.findByRole("dialog", { name: "가져오기" });
    const policy = {
      ...empty,
      assignments: [assigned(ada, { permissions: [...deny] })],
    };
    await user.upload(
      within(dialog).getByLabelText("파일 선택"),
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
    await openEntry("멤버", "Ada");
    expect(await denied()).toBe("true");
    // An import would replace what is being edited.
    await press("내보내기와 가져오기");
    const off = await screen.findByRole("menuitem", { name: "가져오기" });
    expect(off.getAttribute("aria-disabled")).toBe("true");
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
  await choose("가져오기");
  const dialog = await screen.findByRole("dialog", { name: "가져오기" });
  await user.upload(
    within(dialog).getByLabelText("파일 선택"),
    new File(["not a policy"], "notes.json", { type: "application/json" }),
  );
  await waitFor(() =>
    expect(within(dialog).getByRole<HTMLTextAreaElement>("textbox").value).toBe(
      "not a policy",
    ),
  );
  await press("변경 검토", dialog);
  expect((await screen.findByRole("alert")).textContent).toMatch(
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
  await choose("가져오기");
  await user.type(
    await screen.findByRole("textbox", { name: /JSON/ }),
    "version: 1",
  );
  await press("변경 검토", screen.getByRole("dialog"));
  await screen.findByText(/다른 곳에서 권한이나 팀의 사람이 바뀌었습니다/);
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
  await choose("내보내기");
  const dialog = await screen.findByRole("dialog", { name: "내보내기" });
  await user.click(within(dialog).getByRole("button", { name: "YAML" }));
  await press("내려받기", dialog);
  await refusalNote();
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
    await press("미지정", await effect("세션에 글 보내기"));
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
