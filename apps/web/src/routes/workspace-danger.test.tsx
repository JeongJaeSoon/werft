import { describe, expect, test } from "bun:test";
import type { AuthMeResponse } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import {
  apiError,
  json,
  me,
  memberPage,
  USER_ID,
  WORKSPACE_ID,
} from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const PAGE = "/settings/workspace";
const STOP = `POST /v1/workspaces/${WORKSPACE_ID}/emergency-stop`;
const REENABLE = `POST /v1/workspaces/${WORKSPACE_ID}/reenable`;
const TRANSFER = `POST /v1/workspaces/${WORKSPACE_ID}/primary-owner`;

const signedIn = (stopped: boolean, owner = false): AuthMeResponse => {
  const body = me(undefined, "admin");
  return {
    ...body,
    user: body.user && { ...body.user, primary_owner: owner },
    workspace: body.workspace && {
      ...body.workspace,
      settings: { ...body.workspace.settings, kill_switch: stopped },
    },
  } as AuthMeResponse;
};
const zone = () => screen.findByRole("region", { name: "위험 구역" });
const buttons = (region: HTMLElement) =>
  within(region)
    .getAllByRole("button")
    .map((one) => one.getAttribute("aria-label") ?? one.textContent);
const dialog = async () => within(await screen.findByRole("dialog"));
const gone = () =>
  waitFor(() => expect(screen.queryByRole("dialog") === null).toBe(true));

describe("모든 에이전트 긴급 정지", () => {
  test("[보안] 이유를 적어야 멈추고, 멈추면 줄이 [다시 켜기]가 되며 초점은 구역에 남는다", async () => {
    let stopped = false;
    const { api } = renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, signedIn(stopped)),
      [STOP]: () => {
        stopped = true;
        return json(200, {
          workspace_id: WORKSPACE_ID,
          stopped: { sessions: 4, turns: 5, posts: 1 },
          receipt_id: crypto.randomUUID(),
        });
      },
      [REENABLE]: () => {
        stopped = false;
        return json(200, {
          workspace_id: WORKSPACE_ID,
          receipt_id: crypto.randomUUID(),
        });
      },
    });
    const region = await zone();
    const user = await setupUser();
    await user.click(
      within(region).getByRole("button", { name: "모든 에이전트 긴급 정지" }),
    );
    let form = await dialog();
    await user.click(form.getByRole("button", { name: "긴급 정지" }));
    form.getByText("이유를 입력하세요.");
    expect(form.getByRole("textbox").getAttribute("aria-invalid")).toBe("true");
    expect(api.calls.some((call) => call.method === "POST")).toBe(false);

    await user.type(form.getByRole("textbox"), " 키 유출 의심 ");
    await user.click(form.getByRole("button", { name: "긴급 정지" }));
    await gone();
    await screen.findByText(
      "모든 에이전트를 긴급 정지했습니다. 세션 4개와 턴 5개를 멈추고, 보내지 않은 게시물 1개를 취소했습니다.",
    );
    await waitFor(() => expect(buttons(region)).toEqual(["다시 켜기"]));
    expect(document.activeElement === region).toBe(true);

    await user.click(within(region).getByRole("button", { name: "다시 켜기" }));
    form = await dialog();
    await user.type(form.getByRole("textbox"), "원인을 막음");
    await user.click(form.getByRole("button", { name: "다시 켜기" }));
    await gone();
    await waitFor(() =>
      expect(buttons(region)).toEqual(["모든 에이전트 긴급 정지"]),
    );
    expect(
      api.calls.filter((c) => c.method === "POST").map((c) => c.body),
    ).toEqual([{ reason: "키 유출 의심" }, { reason: "원인을 막음" }]);
  });

  test("다른 어드민이 먼저 멈췄으면 그렇다고 말하고, 닫으면 [다시 켜기]와 초점이 구역에 있다", async () => {
    let stopped = false;
    renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, signedIn(stopped)),
      [STOP]: () => {
        stopped = true;
        return apiError(409, "REVISION_CONFLICT", "already stopped");
      },
    });
    const region = await zone();
    const user = await setupUser();
    await user.click(
      within(region).getByRole("button", { name: "모든 에이전트 긴급 정지" }),
    );
    const form = await dialog();
    await user.type(form.getByRole("textbox"), "키 유출 의심");
    await user.click(form.getByRole("button", { name: "긴급 정지" }));
    await form.findByText("이미 긴급 정지되어 있습니다.");
    await waitFor(() => expect(region.textContent).toContain("다시 켜기"));
    await user.click(form.getByRole("button", { name: "취소" }));
    await gone();
    expect(document.activeElement === region).toBe(true);
  });
});

describe("프라이머리 오너 넘기기", () => {
  const person = (
    name: string,
    role: "admin" | "member",
    disabled_at: string | null = null,
  ) => ({
    user_id: crypto.randomUUID(),
    email: `${name.toLowerCase()}@example.com`,
    display_name: name,
    role,
    disabled_at,
    created_at: "2026-10-01T00:00:00.000Z",
  });
  const bora = person("Bora", "admin");
  const members = () =>
    json(
      200,
      memberPage({
        items: [
          { ...person("Me", "admin"), user_id: USER_ID },
          bora,
          person("Chan", "member"),
          person("Dana", "admin", "2026-12-01T00:00:00.000Z"),
        ],
        next_cursor: null,
      }),
    );
  // A value typed only to see where it goes.
  const typed = crypto.randomUUID();

  const openForm = async () => {
    const user = await setupUser();
    await user.click(
      within(await zone()).getByRole("button", {
        name: "프라이머리 오너 넘기기",
      }),
    );
    const form = await dialog();
    await user.click(form.getByRole("combobox", { name: "받는 어드민" }));
    return { user, form };
  };
  const fill = async ({ user, form }: Awaited<ReturnType<typeof openForm>>) => {
    await user.click(await screen.findByRole("option", { name: /Bora/ }));
    const secret = form.getByLabelText(
      "본인 확인: 내 비밀번호",
    ) as HTMLInputElement;
    await user.type(secret, typed);
    const send = form.getByRole("button", { name: "넘기기" });
    const name = form.getByRole("textbox", { name: "받는 사람의 이름 입력" });
    await user.type(name, "bora");
    expect(send.getAttribute("aria-disabled")).toBe("true");
    await user.clear(name);
    await user.type(name, "Bora");
    expect(send.getAttribute("aria-disabled") === null).toBe(true);
    return { secret, send };
  };

  test("[보안] 프라이머리 오너가 아닌 어드민에게는 넘기는 줄이 없다", async () => {
    renderAt(PAGE, { "GET /v1/auth/me": () => json(200, signedIn(false)) });
    expect(buttons(await zone())).toEqual(["모든 에이전트 긴급 정지"]);
  });

  test("[보안] 활성 어드민만 고르고, 이름을 그대로 적어야 보내며, 넘긴 뒤 줄이 사라지고 초점은 구역에 있다", async () => {
    let owner = true;
    const { api } = renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, signedIn(false, owner)),
      "GET /v1/members": members,
      [TRANSFER]: () => {
        owner = false;
        return new Response(null, { status: 204 });
      },
    });
    const region = await zone();
    const opened = await openForm();
    expect(
      (await screen.findAllByRole("option")).map((one) => one.textContent),
    ).toEqual(["Borabora@example.com"]);
    // Everyone is not on the first page, so the server looks for the words.
    await opened.user.type(
      opened.form.getByRole("combobox", { name: "받는 어드민" }),
      "bo",
    );
    await waitFor(() =>
      expect(
        api.calls.some(
          (c) => c.path === "/v1/members" && /[?&]q=bo\b/.test(c.search),
        ),
      ).toBe(true),
    );
    const { send } = await fill(opened);
    await opened.user.click(send);
    await gone();
    await waitFor(() =>
      expect(buttons(region)).toEqual(["모든 에이전트 긴급 정지"]),
    );
    expect(document.activeElement === region).toBe(true);
    expect(
      api.calls.filter((c) => c.method === "POST").map((c) => c.body),
    ).toEqual([{ user_id: bora.user_id, current_password: typed }]);
  });

  test.each([
    [
      () => apiError(403, "FORBIDDEN", "Current password is incorrect"),
      "비밀번호가 맞지 않거나, 이제 프라이머리 오너가 아닙니다. 넘기지 않았습니다.",
    ],
    [
      () =>
        apiError(409, "REVISION_CONFLICT", "not an admin", false, {
          reason_code: "not_eligible",
        }),
      "고른 사람이 이제 활성 어드민이 아닙니다. 넘기지 않았습니다. 다른 어드민을 고르세요.",
    ],
  ])(
    "[보안] 거절되면 까닭을 말하고 비밀번호 칸을 비운다 (%#)",
    async (answer, text) => {
      renderAt(PAGE, {
        "GET /v1/auth/me": () => json(200, signedIn(false, true)),
        "GET /v1/members": members,
        [TRANSFER]: answer,
      });
      const opened = await openForm();
      const { secret, send } = await fill(opened);
      await opened.user.click(send);
      expect((await opened.form.findByRole("alert")).textContent).toBe(text);
      expect(secret.value).toBe("");
    },
  );
});
