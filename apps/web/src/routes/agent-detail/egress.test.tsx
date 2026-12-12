import { describe, expect, test } from "bun:test";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { AGENT_ID, agentServer } from "../../test-support/fake-agents.ts";
import { json, me } from "../../test-support/fake-api.ts";
import { appHarness } from "../../test-support/render-app.tsx";

const { renderAt, screen, within } = await appHarness();

const ACCESS = `/agents/${AGENT_ID}?tab=access`;
const ALLOWED = `/v1/agents/${AGENT_ID}/egress-destinations`;
const REFUSED = `/v1/agents/${AGENT_ID}/egress-denials`;
const AT = "2026-12-08T09:00:00.000Z";

const destination = (
  host: string,
  agentId: string | null,
  network: "public" | "private" = "public",
) => ({
  id: crypto.randomUUID(),
  agent_id: agentId,
  host,
  port: 443,
  network,
  created_by: null,
  created_at: AT,
});

const line = (host: string, port: number, turns: number) => ({
  agent_id: AGENT_ID,
  host,
  port,
  first_denied_at: AT,
  last_denied_at: "2026-12-09T09:00:00.000Z",
  denied_turns: turns,
});

const section = async (name: string) =>
  (await screen.findByRole("heading", { name })).closest(
    "section",
  ) as HTMLElement;

describe("an agent's allowed and refused addresses", () => {
  test("its manager reads both, read only: scope and private marks, turns per refused address, the next page on request", async () => {
    const { api } = renderAt(ACCESS, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${ALLOWED}`]: () =>
        json(200, {
          items: [
            destination("api.example.com", null),
            destination("fd00::15", AGENT_ID, "private"),
          ],
        }),
      [`GET ${REFUSED}`]: (request: Request) =>
        new URL(request.url).searchParams.get("cursor") === "next"
          ? json(200, {
              items: [line("old.example.com", 443, 1)],
              next_cursor: null,
            })
          : json(200, {
              items: [line("api.other.com", 8443, 3)],
              next_cursor: "next",
            }),
    });
    const allowed = await section("허용 주소");
    const rows = await within(allowed).findByRole("list", {
      name: "허용 주소",
    });
    expect(rows.textContent).toContain("api.example.com:443");
    expect(rows.textContent).toContain("워크스페이스 전체");
    expect(rows.textContent).toContain("[fd00::15]:443");
    expect(rows.textContent).toContain("이 에이전트만");
    expect(rows.textContent).toContain("사설 주소");
    expect(within(allowed).queryByRole("button")).toBeNull();

    const refused = await section("막힌 주소");
    const lines = await within(refused).findByRole("list", {
      name: "막힌 주소",
    });
    expect(lines.textContent).toContain("api.other.com:8443");
    expect(lines.textContent).toContain("turn 3개에서 막힘");
    expect(lines.textContent).not.toContain("old.example.com");
    const user = await setupUser();
    await user.click(within(refused).getByRole("button", { name: "더 보기" }));
    expect(await within(lines).findByText("old.example.com:443")).toBeDefined();
    expect(
      api.calls
        .filter((call) => call.path === REFUSED)
        .map((call) => call.search),
    ).toEqual(["", "?cursor=next"]);
  });

  test("nothing allowed or refused says so", async () => {
    renderAt(ACCESS, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${ALLOWED}`]: () => json(200, { items: [] }),
      [`GET ${REFUSED}`]: () => json(200, { items: [], next_cursor: null }),
    });
    expect(
      await screen.findByText("이 에이전트에 허용된 주소가 없습니다."),
    ).toBeDefined();
    expect(await screen.findByText("막힌 주소가 없습니다.")).toBeDefined();
  });

  test("a member who does not manage the agent asks for neither", async () => {
    const { api } = renderAt(ACCESS, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me(undefined, "member")),
      "GET /v1/my-teams": () => json(200, { items: [], next_cursor: null }),
    });
    await screen.findByRole("heading", { name: "워크스페이스 MCP 서버" });
    expect(screen.queryByRole("heading", { name: "막힌 주소" })).toBeNull();
    expect(
      api.calls.filter(
        (call) => call.path === ALLOWED || call.path === REFUSED,
      ),
    ).toEqual([]);
  });
});
