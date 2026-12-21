import { describe, expect, test } from "bun:test";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import {
  apiError,
  json,
  me,
  memberMe,
  WORKSPACE_ID,
} from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const PAGE = "/settings/workspace";
const CEILING = `/v1/workspaces/${WORKSPACE_ID}/memory-ceiling`;
const TITLE = "에이전트 기억 상한";
const KEEP =
  "상한을 낮춰도 에이전트마다 저장한 설정은 지우지 않습니다. 다시 높이면 저장한 설정대로 돌아갑니다.";

// The ceiling's own group: the page holds other choices.
const group = () => screen.getByRole("radiogroup", { name: TITLE });
const radio = (name: string) =>
  within(group()).getByRole("radio", { name }) as HTMLButtonElement;
const checked = () =>
  within(group())
    .getAllByRole("radio")
    .filter((one) => one.getAttribute("aria-checked") === "true")
    .map((one) => one.getAttribute("value"));
const section = () => screen.findByRole("region", { name: TITLE });

describe("워크스페이스 설정의 에이전트 기억 상한", () => {
  test("an admin lowers the ceiling: what saving does is said first, and the screen then shows the value read back with no notice", async () => {
    let ceiling = "read_write";
    const { api } = renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, me(undefined, "admin")),
      [`GET ${CEILING}`]: () => json(200, { access_ceiling: ceiling }),
      [`PUT ${CEILING}`]: async (request: Request) => {
        ceiling = ((await request.json()) as { access_ceiling: string })
          .access_ceiling;
        return json(200, { access_ceiling: ceiling });
      },
    });
    const box = await section();
    await screen.findByRole("radiogroup", { name: TITLE });
    expect(checked()).toEqual(["read_write"]);
    const status = within(box).getByRole("status");
    expect(status.textContent).toBe(KEEP);

    const user = await setupUser();
    await user.click(radio("읽기 전용"));
    expect(status.textContent).toBe(
      `저장하면 다음 턴부터 어느 에이전트도 기억에 쓰지 못하고 읽기만 합니다. ${KEEP}`,
    );
    await user.click(radio("끄기"));
    expect(status.textContent).toBe(
      `저장하면 다음 턴부터 어느 에이전트도 기억 폴더를 펴지 않습니다. ${KEEP}`,
    );
    await user.click(within(box).getByRole("button", { name: "저장" }));
    await waitFor(() => expect(status.textContent).toBe(KEEP));
    expect(checked()).toEqual(["off"]);
    expect(
      api.calls
        .filter((call) => call.method === "PUT")
        .map((call) => [call.path, call.body]),
    ).toEqual([[CEILING, { access_ceiling: "off" }]]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("a refused save says whose permission it takes, not the server's words", async () => {
    renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, me(undefined, "admin")),
      [`GET ${CEILING}`]: () => json(200, { access_ceiling: "read_write" }),
      [`PUT ${CEILING}`]: () => apiError(403, "FORBIDDEN", "refused"),
    });
    const box = await section();
    await screen.findByRole("radiogroup", { name: TITLE });
    const user = await setupUser();
    await user.click(radio("읽기 전용"));
    await user.click(within(box).getByRole("button", { name: "저장" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "워크스페이스 설정 변경 권한이 있어야 할 수 있습니다. 지금 역할: 어드민.",
    );
    expect(checked()).toEqual(["read_only"]);
  });

  test("a member reads the ceiling and has nothing to change", async () => {
    const { api } = renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, memberMe()),
      [`GET ${CEILING}`]: () => json(200, { access_ceiling: "read_only" }),
    });
    const box = await section();
    await within(box).findByText("지금 상한은 읽기 전용입니다.");
    expect(screen.queryByRole("radiogroup", { name: TITLE })).toBeNull();
    expect(api.calls.filter((call) => call.method === "PUT")).toEqual([]);
  });

  test("an api without the ceiling shows no ceiling section", async () => {
    const { api } = renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, me(undefined, "admin")),
    });
    await screen.findByText("WebFetch 전에 Anthropic에 도메인 확인하기");
    await waitFor(() =>
      expect(
        api.calls.some(
          (call) => call.method === "GET" && call.path === CEILING,
        ),
      ).toBe(true),
    );
    await waitFor(() => expect(screen.queryByText(KEEP)).toBeNull());
    expect(screen.queryByText(TITLE)).toBeNull();
  });
});
