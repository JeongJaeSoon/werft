import { describe, expect, test } from "bun:test";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { apiError, json, me, WORKSPACE_ID } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const PAGE = "/settings/workspace";
const CEILING = `/v1/workspaces/${WORKSPACE_ID}/memory-ceiling`;
const TITLE = "에이전트 기억";
const ROW = "기억을 어디까지 쓰나";

const group = () => screen.findByRole("group", { name: ROW });
const pressed = (choices: HTMLElement) =>
  within(choices)
    .getAllByRole("button")
    .filter((one) => one.getAttribute("aria-pressed") === "true")
    .map((one) => one.textContent);
const admin = () => json(200, me(undefined, "admin"));

describe("워크스페이스 설정의 에이전트 기억", () => {
  test("고르면 바로 저장하고, 저장하는 동안 고른 것과 같은 값은 다시 보내지 않는다", async () => {
    const { promise: answered, resolve: answer } =
      Promise.withResolvers<void>();
    const { api } = renderAt(PAGE, {
      "GET /v1/auth/me": admin,
      [`GET ${CEILING}`]: () => json(200, { access_ceiling: "read_write" }),
      [`PUT ${CEILING}`]: async (request: Request) => {
        const body = await request.json();
        await answered;
        return json(200, body);
      },
    });
    const choices = await group();
    const user = await setupUser();
    await user.click(within(choices).getByRole("button", { name: "끄기" }));
    expect(pressed(choices)).toEqual(["끄기"]);
    expect(choices.getAttribute("aria-busy")).toBe("true");
    // A second pick waits its turn: two writes could land in either order.
    await user.click(
      within(choices).getByRole("button", { name: "읽기 전용" }),
    );
    answer();
    await waitFor(() =>
      expect(choices.getAttribute("aria-busy") === null).toBe(true),
    );
    await user.click(within(choices).getByRole("button", { name: "끄기" }));
    expect(pressed(choices)).toEqual(["끄기"]);
    screen.getByText("끄기: 어느 에이전트도 기억을 읽거나 남기지 않습니다.");
    expect(
      api.calls.filter((call) => call.method === "PUT").map((c) => c.body),
    ).toEqual([{ access_ceiling: "off" }]);
  });

  test("서버가 거절하면 그 줄에 까닭을 말하고, 그사이 다른 사람이 바꾼 값을 다시 읽어 보인다", async () => {
    let ceiling = "read_write";
    renderAt(PAGE, {
      "GET /v1/auth/me": admin,
      [`GET ${CEILING}`]: () => json(200, { access_ceiling: ceiling }),
      [`PUT ${CEILING}`]: () => {
        ceiling = "off";
        return apiError(403, "FORBIDDEN", "refused");
      },
    });
    const choices = await group();
    const user = await setupUser();
    await user.click(
      within(choices).getByRole("button", { name: "읽기 전용" }),
    );
    expect((await screen.findByRole("alert")).textContent).toBe(
      "워크스페이스 설정 변경 권한이 있어야 할 수 있습니다. 지금 역할: 어드민.",
    );
    await waitFor(() => expect(pressed(choices)).toEqual(["끄기"]));
  });

  test("기억 상한이 없는 옛 api에서는 구역도, 구역 목록의 줄도 없다", async () => {
    const { api } = renderAt(PAGE, { "GET /v1/auth/me": admin });
    await screen.findByRole("region", { name: "기본 정보" });
    await waitFor(() =>
      expect(api.calls.some((call) => call.path === CEILING)).toBe(true),
    );
    await waitFor(() => expect(screen.queryAllByText(TITLE)).toHaveLength(0));
  });
});
