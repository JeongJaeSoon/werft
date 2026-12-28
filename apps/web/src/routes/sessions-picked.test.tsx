import { describe, expect, test } from "bun:test";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { AGENT_ID, agentServer } from "../test-support/fake-agents.ts";
import { apiError, json, me } from "../test-support/fake-api.ts";
import { recorded } from "../test-support/fake-overview.ts";
import { appHarness } from "../test-support/render-app.tsx";
import { dayStart } from "./home-overview.ts";

const { renderAt, screen, waitFor, within } = await appHarness();

const [ONE] = recorded("/v1/sessions").items;
const reads = {
  ...agentServer().routes,
  "GET /v1/auth/me": () => json(200, me()),
  "GET /v1/sessions": () => json(200, { items: [ONE], next_cursor: null }),
};
const asked = (
  calls: readonly { path: string; search: string }[],
  path: string,
) =>
  calls
    .filter((call) => call.path === path)
    .map(({ search }) => Object.fromEntries(new URLSearchParams(search)));

// The filters are the figure's own on the server, so the list is what it counts.
describe("the list a figure of the overview opens", () => {
  const since = dayStart(Date.now());

  test.each([
    ["finished", { finished_since: since }, "오늘 끝낸 세션만 보고 있습니다."],
    ["failed", { failed_since: since }, "오늘 실패한 세션만 보고 있습니다."],
    [
      "waiting",
      { long_wait: "true" },
      "답을 30분 넘게 기다리는 세션만 보고 있습니다.",
    ],
  ])("%s asks for those sessions alone", async (pick, filter, said) => {
    const { api } = renderAt(
      `/sessions?pick=${pick}&agent_id=${AGENT_ID}&relation=administered`,
      reads,
    );
    const notice = await screen.findByText(new RegExp(said));
    const { name } = agentServer().detail().agent;
    await waitFor(() => expect(notice.textContent).toBe(`${name} · ${said}`));
    const listed = asked(api.calls, "/v1/sessions").filter(
      (query) => "limit" in query,
    );
    expect(listed.length).toBeGreaterThan(0);
    // Neither closed sessions nor a status is left out by a filter of ours.
    for (const { limit: _limit, ...query } of listed)
      expect(query).toEqual({
        ...filter,
        agent_id: AGENT_ID,
        relation: "administered",
      });
  });

  test("goes back to every session", async () => {
    const user = await setupUser();
    const { history } = renderAt("/sessions?pick=finished", reads);
    await user.click(await screen.findByRole("button", { name: "모두 보기" }));
    await waitFor(() =>
      expect(history.location.pathname + history.location.search).toBe(
        "/sessions",
      ),
    );
    expect(screen.queryByText(/오늘 끝낸 세션만/) === null).toBe(true);
  });

  test("an address with no such figure is the sessions page", async () => {
    const { api } = renderAt("/sessions?pick=other", reads);
    await waitFor(() =>
      expect(asked(api.calls, "/v1/sessions").length).toBeGreaterThan(0),
    );
    expect(screen.queryByRole("button", { name: "모두 보기" }) === null).toBe(
      true,
    );
  });
});

describe("the replies", () => {
  const reply = (n: number, place: "channel" | "dm") => ({
    id: `6b7c8d9e-0f1a-4b2c-9d3e-4f5a6b7c8d0${n}`,
    at: new Date().toISOString(),
    agent: { id: AGENT_ID, name: "배포 지기" },
    place,
    slack_channel:
      place === "channel" ? { name: "deploys", is_private: false } : null,
    requester: { kind: "slack_user" },
  });
  const REPLIES = "GET /v1/conversation-replies";

  test("are read since the reader's midnight, of the one agent named", async () => {
    const { api } = renderAt(`/sessions?pick=replies&agent_id=${AGENT_ID}`, {
      ...reads,
      [REPLIES]: () =>
        json(200, {
          items: [reply(1, "channel"), reply(2, "dm")],
          next_cursor: null,
          people: [],
        }),
    });
    const table = await screen.findByRole("table", {
      name: "오늘 대화에서 답한 메시지",
    });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(2);
    expect(rows[0]?.querySelector("a")?.getAttribute("href")).toBe(
      `/agents/${AGENT_ID}?tab=conversations`,
    );
    const [{ limit: _limit, ...query } = {}] = asked(
      api.calls,
      "/v1/conversation-replies",
    ) as [Record<string, string>];
    expect(query).toEqual({ since: dayStart(Date.now()), agent_id: AGENT_ID });
  });

  test("none is said so, and a failure offers a retry", async () => {
    renderAt("/sessions?pick=replies", {
      ...reads,
      [REPLIES]: () => json(200, { items: [], next_cursor: null, people: [] }),
    });
    await screen.findByText("오늘 대화에서 답한 메시지가 없습니다.");
    document.body.replaceChildren();

    renderAt("/sessions?pick=replies", {
      ...reads,
      [REPLIES]: () => apiError(500, "INTERNAL", "down"),
    });
    await screen.findByRole("button", { name: "다시 시도" });
  });
});
