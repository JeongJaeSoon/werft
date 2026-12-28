import { describe, expect, test } from "bun:test";
import type { MemberView, TeamDetail } from "@werft-ai/contracts";
import { refusalNote, setupUser, whyNot } from "@werft-ai/ui/test-support/dom";
import {
  apiError,
  EMPTY_ACCOUNT,
  json,
  me,
  memberPage,
  USER_ID,
  WORKSPACE_ID,
} from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { fireEvent, renderAt, screen, waitFor, within } = await appHarness();

const AT = "2026-12-01T00:00:00.000Z";
const TEAM_ID = crypto.randomUUID();
const MY_PHOTO = `/v1/members/${USER_ID}/photo?v=a1`;

/** The console's API over one signed-in person and one who has no photo. */
function server(photo?: string) {
  const mine = {
    user_id: USER_ID,
    display_name: "Owner",
    ...(photo ? { photo_url: photo } : {}),
  };
  const people = () => [
    { ...mine, email: "owner@example.com" },
    {
      user_id: "2c7e1d4a-5b6f-4a8e-9d0c-1e2f3a4b5c6d",
      display_name: "Mate",
      email: "mate@example.com",
    },
  ];
  const team = (): TeamDetail => ({
    id: TEAM_ID,
    workspace_id: WORKSPACE_ID,
    name: "결제팀",
    member_count: 2,
    created_by: USER_ID,
    created_at: AT,
    revision: 1,
    members: people().map((person) => ({
      ...person,
      role: "member",
      added_by: USER_ID,
      added_at: AT,
      disabled_at: null,
    })),
  });
  return {
    mine,
    routes: {
      ...EMPTY_ACCOUNT,
      "GET /v1/auth/me": () => {
        const base = me();
        const { user_id: _, ...shown } = mine;
        return json(200, { ...base, user: { ...base.user, ...shown } });
      },
      "PATCH /v1/auth/me": async (request: Request) => {
        const { display_name } = (await request.json()) as {
          display_name: string;
        };
        mine.display_name = display_name;
        return new Response(null, { status: 204 });
      },
      "GET /v1/invites": () => json(200, { items: [] }),
      "GET /v1/members": () =>
        json(
          200,
          memberPage({
            items: people().map(
              (person): MemberView => ({
                ...person,
                role: "admin",
                disabled_at: null,
                created_at: AT,
              }),
            ),
            next_cursor: null,
          }),
        ),
      "GET /v1/teams": () => {
        const { members: _, ...item } = team();
        return json(200, { items: [item], next_cursor: null });
      },
      [`GET /v1/teams/${TEAM_ID}`]: () => json(200, team()),
    },
  };
}

const sources = (within: Element = document.body) =>
  [...within.querySelectorAll("[data-slot=avatar] img")].map((image) =>
    image.getAttribute("src"),
  );
const profile = async () => {
  await screen.findByRole("button", { name: "표시 이름 변경" });
  return document.getElementById("profile") as HTMLElement;
};
const row = async (name: string) =>
  (
    await screen.findByText(name, { selector: "[data-slot=table-cell] *" })
  ).closest("tr") as HTMLElement;

type User = Awaited<ReturnType<typeof setupUser>>;
async function openRename(user: User) {
  await user.click(
    await screen.findByRole("button", { name: "표시 이름 변경" }),
  );
  const dialog = await screen.findByRole("dialog", { name: "표시 이름 변경" });
  const input = within(dialog).getByRole("textbox", { name: "표시 이름" });
  return { dialog, input };
}
const save = (user: User, dialog: HTMLElement) =>
  user.click(within(dialog).getByRole("button", { name: "저장" }));

describe("changing one's own name", () => {
  test("the new name shows on the account page, in the sidebar, the member list and a team", async () => {
    const { routes } = server();
    const { api, history } = renderAt("/account", routes);
    const user = await setupUser();
    const { dialog, input } = await openRename(user);
    await user.clear(input);
    await user.type(input, "  김서연 ");
    await save(user, dialog);
    await waitFor(async () =>
      expect(within(await profile()).queryByText("김서연") !== null).toBe(true),
    );
    expect(
      api.calls
        .filter((call) => call.method === "PATCH")
        .map((call) => call.body),
    ).toEqual([{ display_name: "김서연" }]);
    const names = () => document.body.textContent ?? "";
    await waitFor(() => expect(names()).not.toContain("Owner"));
    const menu = screen.getByRole("button", { name: /^김서연/ });
    expect(menu.getAttribute("aria-haspopup")).toBe("menu");

    history.push("/members");
    expect((await row("김서연")).textContent).toContain("owner@example.com");
    history.push(`/members/teams/${TEAM_ID}`);
    await screen.findByRole("heading", { name: "결제팀" });
    expect((await row("김서연")).textContent).toContain("owner@example.com");
  });

  test("an empty name cannot be saved, and a refusal says why beside the button", async () => {
    let answer = () => apiError(400, "BAD_REQUEST", "Request body is invalid");
    const { api } = renderAt("/account", {
      ...server().routes,
      "PATCH /v1/auth/me": () => answer(),
    });
    const user = await setupUser();
    const { dialog, input } = await openRename(user);
    await user.clear(input);
    expect(
      await whyNot(user, within(dialog).getByRole("button", { name: "저장" })),
    ).toBe("이름을 입력하세요.");
    const sent = () => api.calls.filter((call) => call.method === "PATCH");
    expect(sent()).toHaveLength(0);

    await user.type(input, "Eve");
    await save(user, dialog);
    const why = await refusalNote();
    expect(why.textContent).toMatch(/^저장할 수 없는 이름입니다.*64자까지/);
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.getAttribute("aria-describedby")).toContain(why.id);

    answer = () => apiError(503, "BACKEND_UNAVAILABLE", "try later");
    await user.type(input, "!");
    await save(user, dialog);
    expect((await screen.findByRole("alert")).textContent).not.toBe("");
    expect(sent()).toHaveLength(2);
  });

  test("while a name is being saved, the dialog stays and sends nothing more", async () => {
    const answer = Promise.withResolvers<Response>();
    const { api } = renderAt("/account", {
      ...server().routes,
      "PATCH /v1/auth/me": () => answer.promise,
    });
    const user = await setupUser();
    const { dialog, input } = await openRename(user);
    const disabled = () =>
      within(dialog)
        .getAllByRole("button", { name: /^(취소|저장|저장하는 중…)$/ })
        .map((button) => button.getAttribute("aria-disabled"));
    expect(disabled()).toEqual([null, null]);
    await user.type(input, "!");
    await save(user, dialog);
    await waitFor(() => expect(disabled()).toEqual(["true", "true"]));
    fireEvent.submit(dialog.querySelector("form") as HTMLFormElement);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog") === dialog).toBe(true);
    expect(api.calls.filter((call) => call.method === "PATCH")).toHaveLength(1);
    answer.resolve(new Response(null, { status: 204 }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog") === null).toBe(true),
    );
  });

  test("the same name closes the dialog and sends nothing", async () => {
    const { api } = renderAt("/account", server().routes);
    const user = await setupUser();
    const { dialog } = await openRename(user);
    await save(user, dialog);
    await waitFor(() =>
      expect(screen.queryByRole("dialog") === null).toBe(true),
    );
    expect(api.calls.some((call) => call.method === "PATCH")).toBe(false);
  });
});

test.each([
  [true, "프라이머리 오너"],
  [false, "어드민"],
])("one's own role, being the primary owner: %p", async (owner, role) => {
  const { routes } = server();
  const who = me();
  renderAt("/account", {
    ...routes,
    "GET /v1/auth/me": () =>
      json(200, { ...who, user: { ...who.user, primary_owner: owner } }),
  });
  within(await profile()).getByText(role);
  screen.getByRole("button", { name: `Owner · ${role}` });
});

describe("a member's photo", () => {
  test("shows on the account page, in the sidebar, the member list and a team; who has none shows initials", async () => {
    const { history } = renderAt("/account", server(MY_PHOTO).routes);
    expect(sources(await profile())).toEqual([MY_PHOTO]);
    // The account page's and the sidebar's.
    expect(sources()).toEqual([MY_PHOTO, MY_PHOTO]);
    for (const path of ["/members", `/members/teams/${TEAM_ID}`]) {
      history.push(path);
      if (path !== "/members")
        await screen.findByRole("heading", { name: "결제팀" });
      expect(sources(await row("Owner"))).toEqual([MY_PHOTO]);
      const mate = await row("Mate");
      expect(sources(mate)).toEqual([]);
      expect(mate.querySelector("[data-slot=avatar]")?.textContent).toBe("MA");
    }
  });

  test("without one, the initials stand and nothing is asked for", async () => {
    renderAt("/account", server().routes);
    const section = await profile();
    expect(section.querySelector("[data-slot=avatar]")?.textContent).toBe("OW");
    expect(sources()).toEqual([]);
  });

  test("one that cannot be read gives way to the initials", async () => {
    renderAt("/account", server(MY_PHOTO).routes);
    const section = await profile();
    fireEvent.error(section.querySelector("img") as HTMLImageElement);
    expect(sources(section)).toEqual([]);
    expect(section.querySelector("[data-slot=avatar]")?.textContent).toBe("OW");
  });
});

describe("unlinking the account the photo came from", () => {
  const PHOTO_NOTE = "Google에서 읽어 온 사진도 지워집니다.";
  test.each([
    ["says the photo goes too", true, true],
    ["says nothing of a photo another account gave", false, true],
    ["says nothing of a photo to a person without one", false, false],
  ])("the question %s", async (_, photoSource, hasPhoto) => {
    renderAt("/account", {
      ...server(hasPhoto ? MY_PHOTO : undefined).routes,
      "GET /v1/auth/me/login-methods": () =>
        json(200, {
          methods: ["Google", "Keycloak"].map((name) => ({
            id: crypto.randomUUID(),
            kind: "oidc",
            provider: {
              id: crypto.randomUUID(),
              display_name: name,
              enabled: true,
            },
            issuer: `https://${name.toLowerCase()}.test`,
            email_at_link: null,
            created_at: AT,
            last_login_at: null,
            usable: true,
            photo_source: photoSource && name === "Google",
          })),
          linkable: [],
          can_change: true,
        }),
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "Google 로그인 연결 해제" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent?.includes(PHOTO_NOTE)).toBe(photoSource);
  });
});
