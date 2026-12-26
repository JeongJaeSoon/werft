// The console kept open over a rollback, or served beside an api of the
// release before during a rollout: that api answers with the former names
// alone, and the console only warns of the contract, as in production.
import { expect, test } from "bun:test";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { RENAMED_FIELDS } from "../../api/renamed-fields.ts";
import { AGENT_ID, agentServer, CARD } from "../../test-support/fake-agents.ts";
import { json, me } from "../../test-support/fake-api.ts";
import { appHarness, type Routes } from "../../test-support/render-app.tsx";

const { renderAt, screen, waitFor } = await appHarness();
const { published } = await import("../../components/agent-state.tsx");
const SETTINGS = `/agents/${AGENT_ID}?tab=settings`;
const PATCH = `PATCH /v1/agents/${AGENT_ID}`;
const GET = `GET /v1/agents/${AGENT_ID}`;

/** The same answer with each renamed field under its former name alone. */
function former(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(former);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [
      RENAMED_FIELDS[key] ?? key,
      former(child),
    ]),
  );
}

async function agentWith(activate: boolean) {
  const server = agentServer();
  await server.routes[PATCH]?.(
    new Request("https://console.test/", {
      method: "PATCH",
      body: JSON.stringify({
        card: { ...CARD, agents_md: "초안" },
        connection_id: "anthropic-main",
        activate,
      }),
    }),
  );
  return server;
}

/** The agent's routes, answered by the api of the release before while `old`. */
function answeredBy(
  server: ReturnType<typeof agentServer>,
  old: () => boolean,
): Routes {
  const served: Routes = server.routes;
  const as =
    (route: Routes[string] | undefined): Routes[string] =>
    async (request, ...rest) => {
      if (route === undefined) throw new Error("no such route");
      const response = await route(request, ...rest);
      return old()
        ? json(response.status, former(await response.json()))
        : response;
    };
  return {
    "GET /v1/auth/me": () => json(200, me()),
    ...served,
    [GET]: as(served[GET]),
    [PATCH]: as(served[PATCH]),
  };
}

test("답에 지금 설정의 칸이 없으면 게시한 것으로 보지 않는다", () => {
  const silent: { active_settings_id: string | null } = JSON.parse("{}");
  expect(published(silent)).toBe(false);
  expect(published({ active_settings_id: null })).toBe(false);
  expect(published({ active_settings_id: crypto.randomUUID() })).toBe(true);
});

test.each([
  ["게시 전", false, "처음부터", true],
  ["게시 전", false, "화면을 연 뒤에", false],
  ["게시한", true, "처음부터", true],
  ["게시한", true, "화면을 연 뒤에", false],
] as const)(
  "%s 에이전트의 답변 언어를 바꾸면 게시할지(%p)를 적어 보낸다, 앞선 api가 %s 답할 때",
  async (_, publishedNow, _when, fromStart) => {
    const server = await agentWith(publishedNow);
    const active = server.detail().agent.active_settings_id;
    let old = fromStart;
    const { api } = renderAt(
      SETTINGS,
      answeredBy(server, () => old),
      "ko",
      "warn",
    );
    const language = await screen.findByLabelText("답변 언어");
    old = true;
    const user = await setupUser();
    await user.selectOptions(language, "en");
    await waitFor(() =>
      expect(api.calls.filter((c) => c.method === "PATCH")).toHaveLength(1),
    );
    expect(api.calls.find((c) => c.method === "PATCH")?.body).toMatchObject({
      card: { language: "en", agents_md: "초안" },
      activate: publishedNow,
    });
    const now = server.detail().agent.active_settings_id;
    if (publishedNow) expect(now).not.toBe(active);
    else expect(now).toBeNull();
  },
);
