import { describe, expect, test } from "bun:test";
import { apiError, json, me, memberMe } from "../test-support/fake-api.ts";
import { recorded } from "../test-support/fake-overview.ts";
import {
  appHarness,
  type Routes,
  WAITING_SESSIONS,
} from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const [SESSION] = recorded("/v1/sessions").items;
const down = () => apiError(503, "BACKEND_UNAVAILABLE", "down", true);
const never = () => new Promise<Response>(() => {});

const counts =
  (own: { readonly running?: number; readonly idle?: number } = {}) =>
  () =>
    json(200, {
      counts: {
        queued: 0,
        running: 0,
        needs_input: 0,
        idle: 0,
        failed: 0,
        stopped: 0,
        ...own,
      },
      total: 7,
    });
const COUNTS = "GET /v1/sessions/counts";
const owner: Routes = {
  "GET /v1/auth/me": () => json(200, me()),
  "GET /v1/limits": () => json(200, recorded("/v1/limits")),
  [COUNTS]: counts({ running: 7 }),
};
const member: Routes = {
  "GET /v1/auth/me": () => json(200, memberMe()),
  [COUNTS]: counts({ running: 2, idle: 1001 }),
};

/** What the card of a figure says, less the name its link repeats. */
const card = async (label: string) => {
  const [name] = await within(await screen.findByRole("main")).findAllByText(
    label,
  );
  const drawn = name?.closest('[data-slot="stat-card"]');
  const link = drawn?.querySelector("a");
  const [, ...rest] = drawn?.children ?? [];
  return {
    textContent: [name, ...rest].map((part) => part?.textContent).join(""),
    href: link?.getAttribute("href"),
  };
};

describe("the figures of now", () => {
  test("lead to the sessions they count, with the longest wait beside them", async () => {
    const { api } = renderAt("/operations", {
      ...owner,
      [WAITING_SESSIONS]: () =>
        json(200, {
          items: [5, 125, 50].map((minutes, n) => ({
            ...SESSION,
            id: `1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5${n}`,
            input_wait: {
              state: "waiting",
              since: new Date(Date.now() - minutes * 60_000).toISOString(),
            },
          })),
          next_cursor: null,
        }),
    });
    await waitFor(async () =>
      expect((await card("답변 대기")).textContent).toContain(
        "가장 오래 2시간",
      ),
    );
    const said = await Promise.all(
      ["진행 중", "답변 대기", "쉬는 중"].map(async (label) => {
        const found = await card(label);
        return [found.textContent, found.href];
      }),
    );
    expect(said).toEqual([
      ["진행 중1", "/sessions?status=running"],
      ["답변 대기4가장 오래 2시간", "/sessions?status=needs_input"],
      ["쉬는 중14다음 말을 기다리는 세션", "/sessions?status=idle"],
    ]);
    // However many sessions wait, none is asked about on its own.
    expect(
      api.calls.filter(({ path }) => path.startsWith("/v1/sessions/1a2b3c4d")),
    ).toEqual([]);
  });

  test("name no longest wait while an older server leaves out since when one waits", async () => {
    renderAt("/operations", {
      ...owner,
      [WAITING_SESSIONS]: () =>
        json(200, {
          items: [
            { ...SESSION, input_wait: { state: "waiting" } },
            {
              ...SESSION,
              id: "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c50",
              input_wait: {
                state: "waiting",
                since: new Date(Date.now() - 125 * 60_000).toISOString(),
              },
            },
          ],
          next_cursor: null,
        }),
    });
    await waitFor(async () =>
      expect((await card("답변 대기")).textContent).toBe("답변 대기4"),
    );
    await Bun.sleep(50);
    expect((await card("답변 대기")).textContent).toBe("답변 대기4");
  });

  test("are a member's own, and read no installation's limits", async () => {
    const { api } = renderAt("/operations", member);
    await waitFor(async () =>
      expect((await card("진행 중")).textContent).toBe("진행 중2"),
    );
    expect((await card("쉬는 중")).textContent).toContain("1,000+");
    expect(api.calls.some((call) => call.path === "/v1/limits")).toBe(false);
  });

  test.each([
    ["failed", down],
    ["is still out", never],
  ])(
    "draw none of the reader's own while the limits' read %s",
    async (...row) => {
      renderAt("/operations", { ...owner, "GET /v1/limits": row[1] });
      await Bun.sleep(50);
      expect((await card("진행 중")).textContent).toBe("진행 중—");
      expect(document.body.textContent).not.toContain(
        "볼 수 있는 세션만 센 수입니다.",
      );
    },
  );

  test("drop the installation's own when a later read of the limits fails", async () => {
    let failing = false;
    const { services } = renderAt("/operations", {
      ...owner,
      "GET /v1/limits": () =>
        failing ? down() : json(200, recorded("/v1/limits")),
    });
    await waitFor(async () =>
      expect((await card("진행 중")).textContent).toBe("진행 중1"),
    );
    failing = true;
    await services.queryClient.refetchQueries();
    // The reader's own 7 must not stand in for the installation's count.
    await waitFor(async () =>
      expect((await card("진행 중")).textContent).toBe("진행 중—"),
    );
  });

  test("of an older server are said to be of what the reader may view", async () => {
    renderAt("/operations", {
      ...owner,
      "GET /v1/limits": () => {
        const answer = recorded("/v1/limits");
        delete answer.usage.sessions;
        return json(200, answer);
      },
    });
    await screen.findByText("볼 수 있는 세션만 센 수입니다.");
  });

  test.each([
    ["the counts", COUNTS],
    ["the waiting sessions", WAITING_SESSIONS],
  ])("say when %s could not be read", async (_, key) => {
    renderAt("/operations", { ...member, [key]: down });
    expect((await screen.findByRole("alert")).textContent).toContain(
      "서버가 응답하지 않습니다",
    );
  });
});
