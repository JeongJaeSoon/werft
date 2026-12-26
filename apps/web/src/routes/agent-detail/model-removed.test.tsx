import { describe, expect, test } from "bun:test";
import {
  AGENT_ID,
  agentServer,
  seedSettings,
} from "../../test-support/fake-agents.ts";
import { apiError, json, me } from "../../test-support/fake-api.ts";
import { appHarness } from "../../test-support/render-app.tsx";

const { renderAt, screen, waitFor } = await appHarness();

const DETAIL = `/agents/${AGENT_ID}`;
/** Offers claude-sonnet-5 only. */
const CONNECTION = {
  id: "anthropic-main",
  kind: "anthropic",
  billing: "metered",
  models: ["claude-sonnet-5"],
  model_successors: {},
};

/** An agent whose active settings run `model` on the connection above. */
function agentRunning(
  model: string,
  listed: () => Response = () => json(200, { items: [CONNECTION] }),
) {
  const server = agentServer();
  const settings = seedSettings(1, { connection: CONNECTION.id, model });
  const detail = () => {
    const base = server.detail();
    return {
      ...base,
      agent: { ...base.agent, active_settings_id: settings.id },
      settings_history: [settings],
      active_settings: settings,
    };
  };
  return {
    "GET /v1/auth/me": () => json(200, me()),
    ...server.routes,
    [`GET /v1/agents/${AGENT_ID}`]: () => json(200, detail()),
    "GET /v1/connections": listed,
  };
}

const TITLE =
  "claude-opus-5-5이(가) 연결 anthropic-main의 사용할 모델에서 빠졌습니다";

describe("에이전트 상세의 빠진 모델 경고", () => {
  test("지금 설정의 모델이 연결의 모델 목록에서 빠졌으면 어느 모델인지와 할 일을 보인다", async () => {
    renderAt(DETAIL, agentRunning("claude-opus-5-5"));
    const title = await screen.findByText(`모델 ${TITLE}`);
    const text = title.parentElement?.textContent ?? "";
    expect(text).toContain(
      "실행 중인 턴은 끝까지 실행되고, 그 세션의 다음 메시지부터는 멈춘 채 기다립니다",
    );
    expect(text).toContain(
      "어드민이 설정 > 시스템 설정 > AI 모델에서 이 모델을 다시 켠 뒤, 멈춘 세션에 메시지를 한 번 더 보내야 기다리던 메시지부터 이어서 실행됩니다",
    );
    expect(text).toContain(
      "설정 탭에서 모델을 연결이 제공하는 모델로 바꿔 저장하면 새 세션은 그 모델로 시작하고, 멈춘 세션도 메시지를 한 번 더 보내면 그 모델로 이어서 실행됩니다",
    );
  });

  test("연결이 더 새 모델을 제공해도 옮겨 실행된다고 하지 않고 빠졌다고 알린다", async () => {
    const newer = {
      ...CONNECTION,
      models: ["claude-opus-5-6", "claude-sonnet-5"],
    };
    renderAt(
      DETAIL,
      agentRunning("claude-opus-5-5", () => json(200, { items: [newer] })),
    );
    await screen.findByText(`모델 ${TITLE}`);
    expect(screen.queryByText(/옮겨 실행됩니다/)).toBeNull();
    expect(screen.queryByRole("button", { name: /자동 이동/ })).toBeNull();
  });

  test.each([
    [
      "en",
      "Model claude-opus-5-5 was taken off the models in use of connection anthropic-main",
    ],
    [
      "ja",
      "モデル claude-opus-5-5 が接続 anthropic-main の「使用するモデル」から外れました",
    ],
  ] as const)("%s 화면도 같은 모델 이름을 보인다", async (locale, title) => {
    renderAt(DETAIL, agentRunning("claude-opus-5-5"), locale);
    await screen.findByText(title);
  });

  test("연결의 모델 목록에 아직 있는 모델이면 경고가 없다", async () => {
    let answered = 0;
    renderAt(
      DETAIL,
      agentRunning("claude-sonnet-5", () => {
        answered += 1;
        return json(200, { items: [CONNECTION] });
      }),
    );
    await waitFor(() => expect(answered).toBeGreaterThan(0));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByText(/사용할 모델에서 빠졌습니다/)).toBeNull();
  });

  test("연결 목록을 읽지 못하면 경고를 만들어 내지 않는다", async () => {
    let refused = 0;
    renderAt(
      DETAIL,
      agentRunning("claude-opus-5-5", () => {
        refused += 1;
        return apiError(403, "FORBIDDEN", "agent.read is required");
      }),
    );
    await waitFor(() => expect(refused).toBeGreaterThan(0));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByText(/사용할 모델에서 빠졌습니다/)).toBeNull();
  });
});
