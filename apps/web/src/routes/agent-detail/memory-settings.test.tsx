import { describe, expect, test } from "bun:test";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { AGENT_ID, agentServer } from "../../test-support/fake-agents.ts";
import { apiError, json, me } from "../../test-support/fake-api.ts";
import { appHarness } from "../../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const TAB = `/agents/${AGENT_ID}?tab=memory`;
const ACCESS = `/v1/agents/${AGENT_ID}/memory-access`;

const group = () =>
  screen.findByRole("group", { name: "기억 설정" }) as Promise<HTMLElement>;
const option = async (name: string) =>
  within(await group()).getByRole("button", { name });
const picked = async () =>
  within(await group())
    .getAllByRole("button")
    .filter((one) => one.getAttribute("aria-pressed") === "true")
    .map((one) => one.textContent);

/** The tab over a server that keeps `stored` under `ceiling`. */
function memoryTab(
  stored: string,
  ceiling: string,
  put?: (sent: string) => Response | Promise<Response>,
) {
  const server = { stored, ceiling };
  const { api, ...rest } = renderAt(TAB, {
    ...agentServer().routes,
    "GET /v1/auth/me": () => json(200, me()),
    [`GET ${ACCESS}`]: () =>
      json(200, {
        memory_access: server.stored,
        workspace_ceiling: server.ceiling,
      }),
    [`PUT ${ACCESS}`]: async (request: Request) => {
      const sent = ((await request.json()) as { memory_access: string })
        .memory_access;
      if (put) return put(sent);
      server.stored = sent;
      return json(200, {
        memory_access: sent,
        workspace_ceiling: server.ceiling,
      });
    },
  });
  const sent = () =>
    api.calls
      .filter((call) => call.method === "PUT" && call.path === ACCESS)
      .map((call) => call.body);
  return { ...rest, server, sent };
}

describe("에이전트 기억 탭의 기억 설정", () => {
  test("a pick is saved at once; one above the workspace's range is not sent, and says why on the button", async () => {
    const { sent } = memoryTab("off", "read_only");
    const user = await setupUser();
    const above = await option("읽고 쓰기");
    expect(
      document.getElementById(above.getAttribute("aria-describedby") ?? "")
        ?.textContent,
    ).toBe("워크스페이스에서 정한 범위(읽기 전용)를 넘어 고를 수 없습니다.");
    expect(above.getAttribute("aria-disabled")).toBe("true");
    expect(screen.queryAllByText(/끄기는 삭제가 아닙니다/)).toHaveLength(1);
    await user.click(above);
    await user.click(await option("읽기 전용"));
    await waitFor(async () => expect(await picked()).toEqual(["읽기 전용"]));
    expect(sent()).toEqual([{ memory_access: "read_only" }]);
    expect(screen.queryAllByText(/끄기는 삭제가 아닙니다/)).toHaveLength(0);
    // At the range's own edge nothing is held back.
    expect(
      document.querySelectorAll('[data-status="memory-capped"]'),
    ).toHaveLength(0);
  });

  test("while a pick is being saved, another is not sent", async () => {
    let answer = (_: Response) => {};
    const { sent } = memoryTab(
      "off",
      "read_write",
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    const user = await setupUser();
    await user.click(await option("읽기 전용"));
    await user.click(await option("읽고 쓰기"));
    expect(sent()).toEqual([{ memory_access: "read_only" }]);
    expect((await group()).getAttribute("aria-busy")).toBe("true");
    answer(
      json(200, {
        memory_access: "read_only",
        workspace_ceiling: "read_write",
      }),
    );
    await waitFor(async () =>
      expect((await group()).getAttribute("aria-busy") === null).toBe(true),
    );
    expect(await picked()).toEqual(["읽기 전용"]);
  });

  test("a setting saved before the range was narrowed says what the agent works by now and what widening it brings back", async () => {
    memoryTab("read_write", "off");
    expect(await picked()).toEqual(["읽고 쓰기"]);
    expect(
      document.querySelector('[data-status="memory-capped"]')?.textContent,
    ).toBe(
      "워크스페이스에서 끄기로 정해 지금은 끄기로 동작합니다. 범위를 다시 넓히면 저장해 둔 설정인 읽고 쓰기로 돌아갑니다.",
    );
  });

  test.each([
    [
      "a range narrowed meanwhile",
      () => apiError(400, "MEMORY_ACCESS_ABOVE_CEILING", "no more than off"),
      "그사이 워크스페이스에서 정한 범위가 좁아져 저장하지 못했습니다. 지금 범위 안에서 고르세요.",
    ],
    [
      "a right taken away",
      () => apiError(403, "FORBIDDEN", "refused"),
      /에이전트 관리자와 오너만/,
    ],
  ])(
    "%s refuses the pick: the reason shows, and the setting is the one the server has now",
    async (_, answer, text) => {
      const { server } = memoryTab("off", "read_write", () => {
        server.stored = "read_only";
        return answer();
      });
      const user = await setupUser();
      await user.click(await option("읽고 쓰기"));
      expect((await screen.findByRole("alert")).textContent).toMatch(text);
      await waitFor(async () => expect(await picked()).toEqual(["읽기 전용"]));
    },
  );

  test("a refused save goes back to the setting that is saved, with the reason, even when it cannot be read again", async () => {
    let refuse = (_: Response) => {};
    let reads = 0;
    const { api } = renderAt(TAB, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${ACCESS}`]: () => {
        reads += 1;
        return reads === 1
          ? json(200, {
              memory_access: "read_only",
              workspace_ceiling: "read_write",
            })
          : apiError(503, "UNAVAILABLE", "not now");
      },
      [`PUT ${ACCESS}`]: () =>
        new Promise<Response>((resolve) => {
          refuse = resolve;
        }),
    });
    const user = await setupUser();
    expect(await picked()).toEqual(["읽기 전용"]);
    await user.click(await option("끄기"));
    await waitFor(async () => expect(await picked()).toEqual(["끄기"]));
    refuse(apiError(500, "INTERNAL", "not saved"));
    await waitFor(async () => expect(await picked()).toEqual(["읽기 전용"]));
    expect(screen.queryAllByRole("alert").length).toBeGreaterThan(0);
    await waitFor(() => expect(reads).toBe(2));
    expect(await picked()).toEqual(["읽기 전용"]);
    expect(api.calls.filter((call) => call.method === "PUT")).toHaveLength(1);
  });

  test("an api without the route shows no setting, and the list of what was not written still answers", async () => {
    renderAt(TAB, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
    });
    await screen.findByText("아직 이 기록을 볼 수 없습니다");
    expect(screen.queryByRole("group", { name: "기억 설정" }) === null).toBe(
      true,
    );
    expect(screen.queryAllByRole("alert")).toHaveLength(0);
  });

  test("a setting that could not be read says so instead of leaving the row out", async () => {
    renderAt(TAB, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${ACCESS}`]: () => apiError(403, "FORBIDDEN", "refused"),
    });
    await screen.findByText("아직 이 기록을 볼 수 없습니다");
    await waitFor(() => expect(screen.queryAllByRole("alert")).toHaveLength(1));
  });
});
