import { afterEach, describe, expect, test } from "bun:test";
import type { BuiltinToolPermissions } from "@werft-ai/contracts";
import {
  resizeViewport,
  setupUser,
  setViewport,
} from "@werft-ai/ui/test-support/dom";
import { AGENT_ID, agentServer } from "../../test-support/fake-agents.ts";
import { apiError, json, me, memberMe } from "../../test-support/fake-api.ts";
import { appHarness } from "../../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();
afterEach(() => setViewport({ width: 1024, height: 768 }));

const PAGE = `/agents/${AGENT_ID}?tab=runtime`;
const PATH = `/v1/agents/${AGENT_ID}/builtin-tools`;
const ALL: BuiltinToolPermissions = {
  shell: "allow",
  file_edit: "allow",
  web: "allow",
};

/** The API with the values each save leaves. */
function kept(first: Partial<BuiltinToolPermissions> = {}) {
  let permissions = { ...ALL, ...first };
  return {
    ...agentServer().routes,
    "GET /v1/auth/me": () => json(200, me()),
    [`GET ${PATH}`]: () => json(200, { permissions }),
    [`PUT ${PATH}`]: async (request: Request) => {
      const body = (await request.json()) as {
        permissions: Partial<BuiltinToolPermissions>;
      };
      permissions = { ...permissions, ...body.permissions };
      return json(200, { permissions });
    },
  };
}

async function opened() {
  const title = await screen.findByRole("heading", { name: "도구 권한" });
  const section = title.closest("section") as HTMLElement;
  await within(section).findByText("셸");
  return { section, user: await setupUser() };
}
const choice = (section: HTMLElement, name: string) =>
  within(section).getByRole("group", { name });
const pressed = (section: HTMLElement, name: string) =>
  within(choice(section, name))
    .queryAllByRole("button", { pressed: true })
    .map((button) => button.textContent);
const press = (section: HTMLElement, name: string, label: string) =>
  within(choice(section, name)).getByRole("button", { name: label });
const rowOf = (section: HTMLElement, name: string) =>
  choice(section, name).closest("li")?.textContent ?? "";

describe("에이전트의 기본 도구 권한", () => {
  const IN_AUTO = "허용은 자동 모드가 판단하고";
  const NOT_IN_AUTO = "자동 모드로 움직이지 않습니다";
  const mode = (in_auto_mode: boolean | null) => () =>
    json(200, {
      rules: [],
      workspace_rules: [],
      people: [],
      in_auto_mode,
    });
  test.each([
    ["moves in auto mode", mode(true), [IN_AUTO]],
    ["does not", mode(false), [NOT_IN_AUTO]],
    ["can't be told of", mode(null), []],
    ["can't be read", () => apiError(403, "FORBIDDEN", "no"), []],
  ])(
    "what allowing comes to is said for the agent's model alone: one that %s",
    async (_which, answer, said) => {
      renderAt(PAGE, {
        ...kept(),
        [`GET /v1/agents/${AGENT_ID}/auto-mode-allow-rules`]: answer,
      });
      const { section } = await opened();
      const text = section.textContent ?? "";
      expect(
        [IN_AUTO, NOT_IN_AUTO].filter((one) => text.includes(one)),
      ).toEqual(said);
    },
  );

  test("a pick is saved at once with the value it was read as, says from when, and can be taken back", async () => {
    const { api } = renderAt(PAGE, kept());
    const { section, user } = await opened();
    for (const name of ["셸", "파일 수정", "웹"])
      expect(pressed(section, name)).toEqual(["허용"]);
    await user.click(press(section, "셸", "차단"));
    await screen.findByText("셸: 차단. 다음 턴부터 적용됩니다.");
    expect(pressed(section, "셸")).toEqual(["차단"]);
    await user.click(screen.getByRole("button", { name: "되돌리기" }));
    await waitFor(() => expect(pressed(section, "셸")).toEqual(["허용"]));
    expect(
      api.calls.filter((c) => c.method === "PUT").map((c) => c.body),
    ).toEqual([
      {
        permissions: { shell: "block" },
        expected_permissions: { shell: "allow" },
      },
      {
        permissions: { shell: "allow" },
        expected_permissions: { shell: "block" },
      },
    ]);
  });

  test.each([
    [
      { file_edit: "block", web: "ask" },
      "셸로는 파일을 고칠 수 있습니다.",
      "셸은 묻지 않고 웹에 접속합니다.",
      true,
    ],
    [
      { shell: "ask", file_edit: "block", web: "block" },
      "승인한 셸 명령은 고칩니다.",
      "승인한 셸 명령은 접속합니다.",
      true,
    ],
    [
      { shell: "ask", file_edit: "ask", web: "ask" },
      "고칠 때마다 승인합니다.",
      "검색, 접속마다 승인합니다.",
      false,
    ],
    [
      { shell: "block", file_edit: "block", web: "block" },
      "파일을 읽기만 합니다.",
      "웹을 쓰지 않습니다.",
      false,
    ],
  ] as const)(
    "a row says what the shell still does in the place of what is not allowed: %p",
    async (values, edits, web, besides) => {
      renderAt(PAGE, kept(values));
      const { section } = await opened();
      for (const [name, says] of [
        ["파일 수정", edits],
        ["웹", web],
      ] as const) {
        expect(rowOf(section, name)).toContain(says);
        // The description beside the buttons already says it.
        expect(rowOf(section, name)).not.toContain("셸 제외");
      }
      // A phone's row has no description, so the value says it.
      await resizeViewport(390);
      const warned = () =>
        ["셸", "파일 수정", "웹"].map((name) =>
          within(section)
            .getByRole("button", { name: new RegExp(`^${name} `) })
            .closest("li")
            ?.textContent?.includes("셸 제외"),
        );
      await waitFor(() => expect(warned()).toEqual([false, besides, besides]));
    },
  );

  test("someone who does not manage the agent sees the values and can pick none", async () => {
    renderAt(PAGE, {
      ...kept({ web: "block" }),
      ...agentServer({ actions: [] }).routes,
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/assigned-agents": () => json(200, { items: [] }),
      "GET /v1/my-teams": () => json(200, { items: [], next_cursor: null }),
    });
    const { section } = await opened();
    expect(pressed(section, "웹")).toEqual(["차단"]);
    for (const button of within(choice(section, "웹")).getAllByRole("button"))
      expect(button.hasAttribute("disabled")).toBe(true);
  });

  test("a pick over what someone else saved says so and shows what is saved now", async () => {
    let reads = 0;
    renderAt(PAGE, {
      ...kept(),
      [`GET ${PATH}`]: () => {
        reads += 1;
        return json(200, {
          permissions: reads === 1 ? ALL : { ...ALL, shell: "ask" },
        });
      },
      [`PUT ${PATH}`]: () => apiError(412, "VERSION_MISMATCH", "changed"),
    });
    const { section, user } = await opened();
    await user.click(press(section, "셸", "차단"));
    await screen.findByText(/그사이 다른 사람이 이 설정을 바꿔서/);
    await waitFor(() => expect(pressed(section, "셸")).toEqual(["항상 묻기"]));
  });
});
