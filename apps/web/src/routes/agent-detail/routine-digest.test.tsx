import { describe, expect, test } from "bun:test";
import type { AgentDetail } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { AGENT_ID, agentServer } from "../../test-support/fake-agents.ts";
import { apiError, json } from "../../test-support/fake-api.ts";
import { appHarness } from "../../test-support/render-app.tsx";
import {
  LIST,
  listed,
  managerRoutes,
  memberRoutes,
  routine,
  TAB,
} from "./routine-fixtures.ts";

const { cleanup, renderAt, screen, waitFor, within } = await appHarness();

const PATH = `/v1/agents/${AGENT_ID}/routine-digest`;
const OFF = {
  enabled: false,
  starts_at: "20:00",
  ends_at: "09:00",
  time_zone: null as string | null,
};

/** The tab over a server that keeps what is saved. */
function stage(
  first: typeof OFF = OFF,
  over: Record<string, () => Response> = {},
  locale?: "en" | "ja",
) {
  let kept = first;
  const saved: unknown[] = [];
  renderAt(
    TAB,
    {
      ...agentServer().routes,
      ...managerRoutes,
      [`GET ${LIST}`]: () =>
        listed([
          routine({ time_zone: "America/New_York" }),
          routine({ time_zone: "Asia/Tokyo" }),
          routine({ time_zone: "Asia/Tokyo" }),
        ]),
      [`GET ${PATH}`]: () => json(200, kept),
      [`PUT ${PATH}`]: async (request: Request) => {
        kept = (await request.json()) as typeof OFF;
        saved.push(kept);
        return json(200, kept);
      },
      ...over,
    },
    locale,
  );
  return saved;
}

const toggle = () => screen.findByRole("switch", { name: "밤사이 루틴 모음" });
const START = "모으기 시작하는 시각";
const END = "끝나고 올리는 시각";

describe("밤사이 루틴 모음 설정", () => {
  test("off at first with no hours to pick; turned on, it keeps the zone most of the routines keep", async () => {
    const saved = stage();
    const user = await setupUser();
    expect((await toggle()).getAttribute("aria-checked")).toBe("false");
    expect(screen.queryByLabelText(START)).toBeNull();
    await user.click(await toggle());
    expect(await screen.findByText(/시간대는 Asia\/Tokyo입니다/)).toBeDefined();
    expect(saved).toEqual([
      {
        enabled: true,
        starts_at: "20:00",
        ends_at: "09:00",
        time_zone: "Asia/Tokyo",
      },
    ]);
    expect(await screen.findByText("모음 설정을 저장했습니다.")).toBeDefined();
  });

  test("an hour saves as it is picked and leaves the rest; the two are never the same, and a time off the hour stays", async () => {
    const on = {
      enabled: true,
      starts_at: "20:00",
      ends_at: "08:30",
      time_zone: "Europe/Paris",
    };
    const saved = stage(on);
    const user = await setupUser();
    const end = (await screen.findByLabelText(END)) as HTMLSelectElement;
    expect(end.value).toBe("08:30");
    expect(within(end).queryByRole("option", { name: "20:00" })).toBeNull();
    await user.selectOptions(await screen.findByLabelText(START), "21:00");
    await waitFor(() => expect(saved).toEqual([{ ...on, starts_at: "21:00" }]));
  });

  test("a refusal says why, and what the server has is shown again", async () => {
    stage(OFF, {
      [`PUT ${PATH}`]: () =>
        apiError(400, "BAD_REQUEST", "refused", false, {
          reason_code: "bad_time_zone",
        }),
    });
    const user = await setupUser();
    await user.click(await toggle());
    expect(
      await screen.findByText("이 서버가 모르는 시간대입니다."),
    ).toBeDefined();
    expect((await toggle()).getAttribute("aria-checked")).toBe("false");
  });

  test("not there for someone outside the agent or a team member of it, nor before the server has it", async () => {
    const asMember = (actions: AgentDetail["actions"]) => ({
      ...agentServer({ actions }).routes,
      ...memberRoutes,
    });
    for (const over of [
      asMember([]),
      asMember(["agent.settings_read", "routine.pause"]),
      { [`GET ${PATH}`]: () => apiError(404, "NOT_FOUND", "no route") },
    ]) {
      stage(OFF, over);
      expect((await screen.findAllByRole("table")).length).toBe(1);
      await new Promise((settle) => setTimeout(settle, 50));
      expect(
        screen.queryByRole("switch", { name: "밤사이 루틴 모음" }),
      ).toBeNull();
      cleanup();
    }
  });

  for (const [locale, title] of [
    ["en", "Overnight digest"],
    ["ja", "夜間ルーティンのまとめ"],
  ] as const) {
    test(`speaks ${locale}`, async () => {
      stage(OFF, {}, locale);
      expect(await screen.findByRole("switch", { name: title })).toBeDefined();
    });
  }
});
