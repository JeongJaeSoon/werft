import { describe, expect, test } from "bun:test";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { AGENT_ID, agentServer } from "../../test-support/fake-agents.ts";
import { apiError, json, me } from "../../test-support/fake-api.ts";
import { appHarness } from "../../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const TAB = `/agents/${AGENT_ID}?tab=memory`;
const ACCESS = `/v1/agents/${AGENT_ID}/memory-access`;

const group = () => screen.findByRole("radiogroup", { name: "메모리 설정" });
const radio = (name: string) =>
  screen.getByRole("radio", { name }) as HTMLButtonElement;
const checked = () =>
  screen
    .getAllByRole("radio")
    .filter((one) => one.getAttribute("aria-checked") === "true")
    .map((one) => one.getAttribute("value"));
const save = async () =>
  within(await screen.findByRole("region", { name: "메모리 설정" })).getByRole(
    "button",
    { name: "저장" },
  );

describe("에이전트 메모리 탭의 메모리 설정", () => {
  test("a setting above the ceiling is withheld with its reason; saving shows the value read back and no notice", async () => {
    let stored = "off";
    const { api } = renderAt(TAB, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${ACCESS}`]: () =>
        json(200, { memory_access: stored, workspace_ceiling: "read_only" }),
      [`PUT ${ACCESS}`]: async (request: Request) => {
        stored = ((await request.json()) as { memory_access: string })
          .memory_access;
        return json(200, {
          memory_access: stored,
          workspace_ceiling: "read_only",
        });
      },
    });
    await group();
    expect(checked()).toEqual(["off"]);
    expect(radio("끄기").disabled).toBe(false);
    expect(radio("읽기 전용").disabled).toBe(false);
    expect(radio("읽고 쓰기").disabled).toBe(true);
    expect(
      screen.getByText(
        "워크스페이스 상한(읽기 전용)보다 높아 고를 수 없습니다.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "끄기는 지우기가 아닙니다. 끄면 세션에 메모리 폴더를 펴지 않을 뿐, 쌓인 메모리는 그대로 남습니다.",
      ),
    ).toBeTruthy();

    const user = await setupUser();
    await user.click(radio("읽기 전용"));
    await user.click(await save());
    await waitFor(() => expect(checked()).toEqual(["read_only"]));
    expect(
      api.calls
        .filter((call) => call.method === "PUT")
        .map((call) => [call.path, call.body]),
    ).toEqual([[ACCESS, { memory_access: "read_only" }]]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("a setting saved before the ceiling came down says what the agent works by now and what raising the ceiling brings back", async () => {
    renderAt(TAB, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${ACCESS}`]: () =>
        json(200, { memory_access: "read_write", workspace_ceiling: "off" }),
    });
    await group();
    expect(checked()).toEqual(["read_write"]);
    const capped = document.querySelector('[data-status="memory-capped"]');
    expect(capped?.textContent).toBe(
      "워크스페이스 상한 때문에 지금은 끄기로 동작합니다. 상한을 다시 높이면 저장한 설정인 읽고 쓰기로 돌아갑니다.",
    );
    expect(radio("읽기 전용").disabled).toBe(true);
    expect(radio("읽고 쓰기").disabled).toBe(true);
  });

  test("a ceiling lowered meanwhile refuses the save, says so, and reads the setting again", async () => {
    const { api } = renderAt(TAB, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${ACCESS}`]: () =>
        json(200, { memory_access: "off", workspace_ceiling: "read_write" }),
      [`PUT ${ACCESS}`]: () =>
        apiError(
          400,
          "MEMORY_ACCESS_ABOVE_CEILING",
          "The workspace allows its agents' memory no more than read_only",
        ),
    });
    await group();
    const user = await setupUser();
    await user.click(radio("읽고 쓰기"));
    await user.click(await save());
    expect((await screen.findByRole("alert")).textContent).toBe(
      "그사이 워크스페이스 상한이 낮아져 저장하지 못했습니다. 다시 읽은 상한 안에서 고르세요.",
    );
    await waitFor(() =>
      expect(
        api.calls.filter(
          (call) => call.method === "GET" && call.path === ACCESS,
        ).length,
      ).toBe(2),
    );
    expect(checked()).toEqual(["off"]);
  });

  test("an api without the route shows no setting, and the refusal list still answers", async () => {
    renderAt(TAB, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
    });
    await screen.findByText("아직 이 기록을 볼 수 없습니다");
    expect(
      screen.queryByRole("radiogroup", { name: "메모리 설정" }),
    ).toBeNull();
  });
});
